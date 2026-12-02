import '../lib/isolate.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../lib/scheduler.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const tmp = mkdtempSync(join(tmpdir(), 'agentd-mcp-srv-'));
const dataDir = join(tmp, 'data');
const workDir = join(tmp, 'bench-repo');
mkdirSync(workDir, { recursive: true });

const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\agentd-mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` : join(tmp, 'agentd.sock');
const env = {
  ...process.env,
  AGENTD_DATA_DIR: dataDir,
  AGENTD_PROVIDERS_FILE: join(dataDir, 'global', 'providers.json'),
  AGENTD_PRESETS_FILE: join(dataDir, 'global', 'presets.json'),
  AGENTD_PIPE: pipe,
};

console.log('\n=== MCP orchestration server ===\n');

process.env.AGENTD_DATA_DIR = dataDir;
process.env.AGENTD_PIPE = pipe;
process.env.AGENTD_PROVIDERS_FILE = env.AGENTD_PROVIDERS_FILE;
const { installGlobalMcp, statusGlobalMcp, uninstallGlobalMcp } = await import('../../mcp/index.mjs');
const { saveProvider } = await import('../../core/providers/index.mjs');
const { scopeArgs } = await import('../../daemon/guard.mjs');
const SECRET_KEY = 'sk-test-benchmark-key-998877';
saveProvider({
  id: 'bench-gw',
  name: 'Benchmark Gateway',
  apiKey: SECRET_KEY,
  endpoints: { openai: 'https://api.bench.test/v1', anthropic: 'https://api.bench.test/anthropic' },
  models: ['model-alpha', 'model-beta'],
});

let listAllowed = true;
try {
  scopeArgs('provider.list', { caller: 'dispatcher', project: 'p1' });
} catch {
  listAllowed = false;
}
check('built-in dispatcher may read desensitized provider.list', listAllowed);

let saveBlocked = false;
try {
  scopeArgs('provider.save', { caller: 'dispatcher', project: 'p1' });
} catch {
  saveBlocked = true;
}
check('built-in dispatcher is still denied provider.save', saveBlocked);

let provisionBlocked = false;
try {
  scopeArgs('project.provisionSeat', { caller: 'dispatcher', project: 'p1', cli: 'codex', cwd: workDir });
} catch {
  provisionBlocked = true;
}
check('built-in dispatcher is denied project.provisionSeat', provisionBlocked);

function startMcp(extraArgs = [], extraEnv = {}) {
  const child = spawn(process.execPath, [join(ROOT, 'mcp', 'server.mjs'), ...extraArgs], {
    env: { ...env, ...extraEnv },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let buf = Buffer.alloc(0);
  const waiters = new Map();
  let nextId = 1;

  child.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length > 0) {
      let s = 0;
      while (s < buf.length && (buf[s] === 0x0d || buf[s] === 0x0a || buf[s] === 0x20)) s += 1;
      if (s > 0) buf = buf.subarray(s);
      if (!buf.length) break;

      if (buf.subarray(0, 15).toString('ascii').toLowerCase() === 'content-length:') {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) break;
        const m = /content-length:\s*(\d+)/i.exec(buf.subarray(0, idx).toString('ascii'));
        const len = Number(m[1]);
        if (buf.length < idx + 4 + len) break;
        const msg = JSON.parse(buf.subarray(idx + 4, idx + 4 + len).toString('utf8'));
        buf = buf.subarray(idx + 4 + len);
        waiters.get(msg.id)?.({ msg, framing: 'header' });
        waiters.delete(msg.id);
        continue;
      }
      const nl = buf.indexOf(0x0a);
      if (nl < 0) break;
      const line = buf.subarray(0, nl).toString('utf8').trim();
      buf = buf.subarray(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      waiters.get(msg.id)?.({ msg, framing: 'line' });
      waiters.delete(msg.id);
    }
  });

  const rpc = (method, params = {}, framing = 'line') => {
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const p = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`MCP ${method} timed out`)), 20_000);
      waiters.set(id, (res) => {
        clearTimeout(t);
        resolve(res);
      });
    });
    if (framing === 'header') {
      child.stdin.write(`Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`);
    } else {
      child.stdin.write(`${payload}\n`);
    }
    return p;
  };

  return { child, rpc };
}

const mcp = startMcp();
try {
  const initRes = await mcp.rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } }, 'line');
  check('initialize answers in matching line framing', initRes.framing === 'line' && initRes.msg.result?.serverInfo?.name === 'harness-bus');

  const listHeader = await mcp.rpc('tools/list', {}, 'header');
  const toolNames = (listHeader.msg.result?.tools ?? []).map((t) => t.name);
  check(
    'Content-Length framing works and tools/list exposes all 20 orchestration tools (including agent_delegate & agent_fanout)',
    listHeader.framing === 'header' &&
      toolNames.length === 20 &&
      toolNames.includes('agent_delegate') &&
      toolNames.includes('agent_fanout') &&
      toolNames.includes('agent_overview') &&
      toolNames.includes('agent_wait_any') &&
      toolNames.includes('agent_run'),
    toolNames.join(','),
  );

  const cat = await mcp.rpc('tools/call', { name: 'agent_catalog', arguments: {} });
  const catText = cat.msg.result?.content?.[0]?.text ?? '';
  check('agent_catalog lists provider models, benchmark-evolution preset and templates without leaking API key', catText.includes('bench-gw') && catText.includes('model-alpha') && catText.includes('benchmark-evolution') && catText.includes('benchmark-contestant') && !catText.includes(SECRET_KEY), catText.slice(0, 200));

  const projCreated = await mcp.rpc('tools/call', {
    name: 'agent_project_create',
    arguments: { id: 'xiaonuo-bench', name: 'Xiaonuo Benchmark', root: workDir, preset: 'benchmark-evolution' },
  });
  check('agent_project_create creates benchmark-evolution project', /Created project "xiaonuo-bench"/.test(projCreated.msg.result?.content?.[0]?.text ?? ''), JSON.stringify(projCreated.msg));

  const [c1, c2, c3] = await Promise.all([
    mcp.rpc('tools/call', {
      name: 'agent_instance_create',
      arguments: { id: 'runner-codex', type: 'codex', template: 'benchmark-contestant', provider: 'bench-gw', model: 'model-alpha' },
    }),
    mcp.rpc('tools/call', {
      name: 'agent_instance_create',
      arguments: { id: 'runner-mcode', type: 'mcode', template: 'benchmark-contestant', provider: 'bench-gw', model: 'model-beta' },
    }),
    mcp.rpc('tools/call', {
      name: 'agent_instance_create',
      arguments: { id: 'judge-1', type: 'claude', template: 'benchmark-judge', provider: 'bench-gw', model: 'model-alpha' },
    }),
  ]);
  check('parallel agent_instance_create binds global provider, model and template (mcode included)', [c1, c2, c3].every((r) => !r.msg.result?.isError && /bench-gw\/model-/.test(r.msg.result?.content?.[0]?.text ?? '')), JSON.stringify([c1.msg.result, c2.msg.result, c3.msg.result]));

  const escaped = await mcp.rpc('tools/call', {
    name: 'agent_instance_create',
    arguments: { id: 'bad', type: 'dsh', dir: '../outside' },
  });
  check('agent_instance_create refuses directory traversal outside project root', escaped.msg.result?.isError === true && /outside/.test(escaped.msg.result?.content?.[0]?.text ?? ''));

  const upd = await mcp.rpc('tools/call', {
    name: 'agent_instance_update',
    arguments: { agent: 'runner-codex', type: 'dsh', provider: 'bench-gw', model: 'model-beta' },
  });
  check('agent_instance_update switches CLI type in-place (codex -> dsh) and bound provider model', !upd.msg.result?.isError && /\[dsh\].*bench-gw\/model-beta/.test(upd.msg.result?.content?.[0]?.text ?? ''), upd.msg.result?.content?.[0]?.text);

  const badRetype = await mcp.rpc('tools/call', {
    name: 'agent_instance_update',
    arguments: { agent: 'runner-codex', type: 'agy' },
  });
  check('agent_instance_update refuses switching to a CLI incompatible with the bound custom provider', badRetype.msg.result?.isError === true && /cannot use another provider/.test(badRetype.msg.result?.content?.[0]?.text ?? ''));

  const overview = await mcp.rpc('tools/call', { name: 'agent_overview', arguments: {} });
  const ovText = overview.msg.result?.content?.[0]?.text ?? '';
  check('agent_overview summarizes all project seats in one view', !overview.msg.result?.isError && ovText.includes('runner-codex [dsh · bench-gw/model-beta]') && ovText.includes('judge-1 [claude · bench-gw/model-alpha]'), ovText);

  const idleWait = await mcp.rpc('tools/call', { name: 'agent_wait_any', arguments: { timeout: '1s' } });
  check('agent_wait_any returns immediately when no jobs are active', /No active or queued jobs/.test(idleWait.msg.result?.content?.[0]?.text ?? ''));

  const instList = await mcp.rpc('tools/call', { name: 'agent_instances', arguments: {} });
  const instText = instList.msg.result?.content?.[0]?.text ?? '';
  check('agent_instances auto-selects sole project and shows all 3 configured seats', instText.includes('runner-codex') && instText.includes('runner-mcode') && instText.includes('judge-1'));

  const qClear = await mcp.rpc('tools/call', { name: 'agent_queue', arguments: { agent: 'runner-codex', action: 'clear' } });
  check('agent_queue clear succeeds cleanly', !qClear.msg.result?.isError && /Cleared 0/.test(qClear.msg.result?.content?.[0]?.text ?? ''));

  const stopped = await mcp.rpc('tools/call', { name: 'agent_project_stop', arguments: {} });
  check('agent_project_stop stops project processes cleanly', !stopped.msg.result?.isError && /Stopped project/.test(stopped.msg.result?.content?.[0]?.text ?? ''));

  const removed = await mcp.rpc('tools/call', { name: 'agent_instance_remove', arguments: { agent: 'runner-mcode' } });
  check('agent_instance_remove removes executor cleanly', !removed.msg.result?.isError && /Removed executor/.test(removed.msg.result?.content?.[0]?.text ?? ''));

  const locked = startMcp(['--project', 'xiaonuo-bench', '--lock-project']);
  try {
    const cross = await locked.rpc('tools/call', { name: 'agent_instances', arguments: { project: 'other-proj' } });
    check('--lock-project refuses cross-project access', cross.msg.result?.isError === true && /locked to project/.test(cross.msg.result?.content?.[0]?.text ?? ''));
  } finally {
    locked.child.stdin.end();
  }

  const lite = startMcp(['--mode', 'lite']);
  try {
    const liteList = await lite.rpc('tools/list', {});
    const liteTools = (liteList.msg.result?.tools ?? []).map((t) => t.name);
    check(
      '--mode lite exposes the exact 7 compact cross-CLI tools',
      liteTools.length === 7 && liteTools.includes('agent_delegate') && liteTools.includes('agent_fanout') && !liteTools.includes('agent_project_create'),
      liteTools.join(','),
    );
    const unexposed = await lite.rpc('tools/call', { name: 'agent_project_create', arguments: { id: 'x', root: workDir } });
    check('--mode lite rejects calling unexposed low-level admin tools', Boolean(unexposed.msg.error));

    const adhocDir = join(tmp, 'adhoc-app');
    mkdirSync(adhocDir, { recursive: true });
    const delAsync = await lite.rpc('tools/call', {
      name: 'agent_delegate',
      arguments: { cli: 'codex', cwd: adhocDir, model: 'model-alpha', prompt: 'quick check', wait: false },
    });
    const delText = delAsync.msg.result?.content?.[0]?.text ?? '';
    check(
      'agent_delegate auto-creates ws-* project for arbitrary cwd, auto-binds global provider for model, and provisions auto seat',
      !delAsync.msg.result?.isError && /ws-adhoc-app-[a-f0-9]+~auto-codex/.test(delText),
      delText,
    );

    const fanAsync = await lite.rpc('tools/call', {
      name: 'agent_fanout',
      arguments: {
        cwd: adhocDir,
        prompt: 'parallel review',
        wait: false,
        targets: [
          { label: 'Codex Reviewer', cli: 'codex', model: 'model-alpha' },
          { label: 'DSH Reviewer', cli: 'dsh', model: 'model-beta' },
        ],
      },
    });
    const fanText = fanAsync.msg.result?.content?.[0]?.text ?? '';
    check(
      'agent_fanout reuses the auto-created workspace and provisions distinct parallel seats across CLIs',
      !fanAsync.msg.result?.isError && /Dispatched 2\/2 parallel CLI task/.test(fanText) && fanText.includes('Codex Reviewer') && fanText.includes('DSH Reviewer'),
      fanText,
    );

    const raceDir = join(tmp, 'race-workspace');
    mkdirSync(raceDir, { recursive: true });
    const { connect } = await import('../../client/index.mjs');
    const [clientA, clientB] = await Promise.all([
      connect({ spawnOnDemand: false, endpoint: { path: pipe } }),
      connect({ spawnOnDemand: false, endpoint: { path: pipe } }),
    ]);
    try {
      const [seatA, seatB] = await Promise.all([
        clientA.call('project.provisionSeat', { cli: 'codex', cwd: raceDir, model: 'model-alpha' }),
        clientB.call('project.provisionSeat', { cli: 'codex', cwd: raceDir, model: 'model-alpha' }),
      ]);
      check(
        'two independent clients concurrently calling project.provisionSeat share one ws-* project and receive distinct reserved seats',
        Boolean(seatA?.agentKey) &&
          Boolean(seatB?.agentKey) &&
          /^ws-race-workspace-[a-f0-9]+$/.test(seatA.projectId) &&
          seatA.projectId === seatB.projectId &&
          seatA.agentKey !== seatB.agentKey,
        `A=${seatA?.agentKey} | B=${seatB?.agentKey}`,
      );
      if (seatA?.projectId) {
        await clientA.call('project.remove', { project: seatA.projectId, force: true }).catch(() => {});
      }
    } finally {
      clientA.close();
      clientB.close();
    }

    const raceDir2 = join(tmp, 'race-mcp');
    mkdirSync(raceDir2, { recursive: true });
    const peerLite = startMcp(['--mode', 'lite']);
    try {
      await peerLite.rpc('tools/list', {});
      await peerLite.rpc('tools/call', { name: 'agent_projects', arguments: {} });
      const [rA, rB] = await Promise.all([
        lite.rpc('tools/call', {
          name: 'agent_delegate',
          arguments: { cli: 'codex', cwd: raceDir2, model: 'model-alpha', prompt: 'race A', wait: false },
        }),
        peerLite.rpc('tools/call', {
          name: 'agent_delegate',
          arguments: { cli: 'codex', cwd: raceDir2, model: 'model-alpha', prompt: 'race B', wait: false },
        }),
      ]);
      const tA = rA.msg.result?.content?.[0]?.text ?? '';
      const tB = rB.msg.result?.content?.[0]?.text ?? '';
      const keyA = /\((ws-race-mcp-[a-f0-9]+~[^)]+)\)/.exec(tA)?.[1] ?? null;
      const keyB = /\((ws-race-mcp-[a-f0-9]+~[^)]+)\)/.exec(tB)?.[1] ?? null;
      check(
        'two warmed MCP processes concurrently delegating to the same cwd share one ws-* project cleanly without workspace collision',
        !rA.msg.result?.isError && !rB.msg.result?.isError && Boolean(keyA) && Boolean(keyB) && keyA.split('~')[0] === keyB.split('~')[0],
        `A=${keyA || tA} | B=${keyB || tB}`,
      );
      if (keyA) {
        await mcp.rpc('tools/call', { name: 'agent_project_stop', arguments: { project: keyA.split('~')[0], force: true } });
        const cleanup = await connect({ spawnOnDemand: false, endpoint: { path: pipe } }).catch(() => null);
        if (cleanup) {
          await cleanup.call('project.remove', { project: keyA.split('~')[0], force: true }).catch(() => {});
          cleanup.close();
        }
      }
    } finally {
      peerLite.child.stdin.end();
    }

    const projsAfter = await mcp.rpc('tools/call', { name: 'agent_projects', arguments: {} });
    const wsMatch = /\b(ws-adhoc-app-[a-f0-9]+)\b/.exec(projsAfter.msg.result?.content?.[0]?.text ?? '');
    if (wsMatch) {
      await mcp.rpc('tools/call', { name: 'agent_project_stop', arguments: { project: wsMatch[1], force: true } });
    }
  } finally {
    lite.child.stdin.end();
  }

  const childBlocked = startMcp([], { HARNESS_BUS_MANAGED_AGENT: 'xiaonuo-bench~runner-codex' });
  try {
    const childList = await childBlocked.rpc('tools/list', {});
    check(
      'child executor with default maxDepth=1 sees 0 MCP tools (zero token overhead, zero recursion)',
      (childList.msg.result?.tools ?? []).length === 0,
    );
    const childCall = await childBlocked.rpc('tools/call', {
      name: 'agent_delegate',
      arguments: { cli: 'dsh', prompt: 'recurse' },
    });
    check(
      'child executor with default maxDepth=1 is refused if it attempts tools/call directly',
      childCall.msg.result?.isError === true && /Nested cross-CLI delegation is disabled/.test(childCall.msg.result?.content?.[0]?.text ?? ''),
    );
  } finally {
    childBlocked.child.stdin.end();
  }

  const childDepth2 = startMcp(['--max-depth', '2'], { HARNESS_BUS_MANAGED_AGENT: 'xiaonuo-bench~runner-codex' });
  try {
    const d2List = await childDepth2.rpc('tools/list', {});
    check('child executor with --max-depth 2 defaults to lite toolset (7 tools)', (d2List.msg.result?.tools ?? []).length === 7);
    const selfLoop = await childDepth2.rpc('tools/call', {
      name: 'agent_delegate',
      arguments: { agent: 'xiaonuo-bench~runner-codex', prompt: 'call myself', wait: false },
    });
    check(
      'daemon refuses circular self/ancestor delegation even when --max-depth 2 is enabled',
      selfLoop.msg.result?.isError === true && /circular cross-CLI delegation refused/.test(selfLoop.msg.result?.content?.[0]?.text ?? ''),
      selfLoop.msg.result?.content?.[0]?.text,
    );
  } finally {
    childDepth2.child.stdin.end();
  }

  const fakeHome = join(tmp, 'fake-home');
  mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
  mkdirSync(join(fakeHome, '.claude'), { recursive: true });
  mkdirSync(join(fakeHome, '.codex'), { recursive: true });
  mkdirSync(join(fakeHome, '.kimi-code'), { recursive: true });
  mkdirSync(join(fakeHome, '.config', 'opencode'), { recursive: true });
  mkdirSync(join(fakeHome, '.pi', 'agent'), { recursive: true });
  writeFileSync(
    join(fakeHome, '.claude.json'),
    JSON.stringify({ theme: 'dark', mcpServers: { existing: { command: 'echo' }, 'speclock-agentd': { command: 'old' } } }),
    'utf8',
  );
  writeFileSync(
    join(fakeHome, '.codex', 'config.toml'),
    'model = "gpt-5"\n\n[mcp_servers.node_repl]\ncommand = "node"\n\n[mcp_servers.speclock-agentd]\ncommand = "old"\n',
    'utf8',
  );

  const installedRows = installGlobalMcp({ homeDir: fakeHome, nodePath: '/usr/bin/node', serverPath: '/srv/mcp.mjs', mode: 'lite', maxDepth: 1 });
  check('installGlobalMcp mounts harness-bus into all 6 detected CLIs', installedRows.length === 6 && installedRows.every((r) => r.installed), JSON.stringify(installedRows));
  const claudeAfter = JSON.parse(readFileSync(join(fakeHome, '.claude.json'), 'utf8'));
  const codexAfter = readFileSync(join(fakeHome, '.codex', 'config.toml'), 'utf8');
  const opencodeAfter = JSON.parse(readFileSync(join(fakeHome, '.config', 'opencode', 'opencode.json'), 'utf8'));
  const kimiAfter = JSON.parse(readFileSync(join(fakeHome, '.kimi-code', 'mcp.json'), 'utf8'));
  const piAfter = JSON.parse(readFileSync(join(fakeHome, '.pi', 'agent', 'mcp.json'), 'utf8'));
  check(
    'installGlobalMcp preserves existing user settings & other MCP servers while migrating legacy speclock-agentd to harness-bus',
    claudeAfter.theme === 'dark' &&
      Boolean(claudeAfter.mcpServers.existing) &&
      !claudeAfter.mcpServers['speclock-agentd'] &&
      claudeAfter.mcpServers['harness-bus']?.type === 'stdio' &&
      codexAfter.includes('[mcp_servers.node_repl]') &&
      !codexAfter.includes('speclock-agentd') &&
      codexAfter.includes('[mcp_servers.harness-bus]') &&
      opencodeAfter.mcp?.['harness-bus']?.type === 'local' &&
      kimiAfter.mcpServers?.['harness-bus']?.transport === 'stdio' &&
      piAfter.mcpServers?.['harness-bus']?.exposure === 'direct',
  );
  const statusRows = statusGlobalMcp({ homeDir: fakeHome });
  check('statusGlobalMcp reports all 6 CLIs mounted', statusRows.every((r) => r.installed));
  uninstallGlobalMcp({ homeDir: fakeHome });
  const codexUninstalled = readFileSync(join(fakeHome, '.codex', 'config.toml'), 'utf8');
  check(
    'uninstallGlobalMcp cleanly removes harness-bus while keeping user TOML & JSON entries intact',
    statusGlobalMcp({ homeDir: fakeHome }).every((r) => !r.installed) && codexUninstalled.includes('[mcp_servers.node_repl]') && !codexUninstalled.includes('harness-bus'),
  );
} finally {
  mcp.child.stdin.end();
  const { connect } = await import('../../client/index.mjs');
  const c = await connect({ spawnOnDemand: false }).catch(() => null);
  if (c) {
    await c.call('daemon.shutdown', { force: true }).catch(() => {});
    c.close();
  }
  await new Promise((r) => setTimeout(r, 250));
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

console.log(process.exitCode ? '\n=> ✗ MCP SERVER BROKEN' : '\n=> ✓ MCP SERVER OK');
process.exit(process.exitCode ?? 0);
