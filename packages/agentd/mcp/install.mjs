/**
 * Idempotent global MCP registration across local coding CLIs (`agy`, `claude`, `codex`, `kimi`, `opencode`, `pi`).
 *
 * Writes atomic temp files, preserves all existing user settings and other MCP servers, and configures `speclock-agentd`
 * so any installed CLI can invoke any other CLI out-of-the-box while `SPECLOCK_MANAGED_AGENT` + `--max-depth` prevent
 * runaway recursion in spawned child executors.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_NAME = 'harness-bus';
const LEGACY_SERVER_NAMES = ['speclock-agentd'];

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SERVER_PATH = resolve(HERE, 'server.mjs');

function atomicWrite(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.speclock-tmp-${process.pid}`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, file);
}

function readJsonObject(file) {
  if (!existsSync(file)) return {};
  const raw = readFileSync(file, 'utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file} does not contain a JSON object`);
  }
  return parsed;
}

function buildServerArgs({ serverPath, mode = 'lite', maxDepth = 1 }) {
  const args = [serverPath];
  if (mode === 'lite' || mode === 'full') args.push('--mode', mode);
  if (Number.isFinite(Number(maxDepth)) && Number(maxDepth) !== 1) {
    args.push('--max-depth', String(Math.floor(Number(maxDepth))));
  }
  return args;
}

// Surgical `[mcp_servers.<name>]` block upsert/remove for Codex `config.toml`
function patchCodexToml(existingText, entryOrNull) {
  const namesPattern = [SERVER_NAME, ...LEGACY_SERVER_NAMES]
    .map((n) => `(?:"${n}"|'${n}'|${n})`)
    .join('|');
  const headerRe = new RegExp(`^\\[mcp_servers\\.(?:${namesPattern})(?:\\.[^\\]]+)?\\]\\s*$`, 'm');
  const lines = existingText ? existingText.replace(/\r\n/g, '\n').split('\n') : [];
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[.+\]$/.test(trimmed)) {
      if (headerRe.test(trimmed)) {
        skipping = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) kept.push(line);
  }
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
  if (!entryOrNull) {
    return kept.length ? `${kept.join('\n')}\n` : '';
  }
  const block = [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${JSON.stringify(entryOrNull.command)}`,
    `args = [${entryOrNull.args.map((a) => JSON.stringify(a)).join(', ')}]`,
  ];
  const prefix = kept.length ? `${kept.join('\n')}\n\n` : '';
  return `${prefix}${block.join('\n')}\n`;
}

/**
 * Target definitions for every CLI that supports user-global MCP configuration.
 */
export function cliTargets(home = homedir()) {
  return [
    {
      id: 'agy',
      label: 'Antigravity',
      configFile: join(home, '.gemini', 'config', 'mcp_config.json'),
      detectDir: join(home, '.gemini'),
      kind: 'json-mcpServers',
      shape: ({ command, args }) => ({ command, args }),
    },
    {
      id: 'claude',
      label: 'Claude Code',
      configFile: join(home, '.claude.json'),
      detectDir: join(home, '.claude'),
      detectFile: join(home, '.claude.json'),
      kind: 'json-mcpServers',
      shape: ({ command, args }) => ({ type: 'stdio', command, args }),
    },
    {
      id: 'codex',
      label: 'OpenAI Codex',
      configFile: join(home, '.codex', 'config.toml'),
      detectDir: join(home, '.codex'),
      kind: 'toml-codex',
    },
    {
      id: 'kimi',
      label: 'Kimi Code',
      configFile: join(home, '.kimi-code', 'mcp.json'),
      detectDir: join(home, '.kimi-code'),
      kind: 'json-mcpServers',
      shape: ({ command, args }) => ({ transport: 'stdio', command, args }),
    },
    {
      id: 'opencode',
      label: 'OpenCode',
      configFile: join(home, '.config', 'opencode', 'opencode.json'),
      detectDir: join(home, '.config', 'opencode'),
      fallbackDetectDir: join(home, '.local', 'share', 'opencode'),
      kind: 'json-opencode',
      shape: ({ command, args }) => ({ type: 'local', command: [command, ...args], enabled: true }),
    },
    {
      id: 'pi',
      label: 'Pi Coding Agent',
      configFile: join(home, '.pi', 'agent', 'mcp.json'),
      detectDir: join(home, '.pi'),
      kind: 'json-mcpServers',
      shape: ({ command, args }) => ({ command, args, exposure: 'direct' }),
    },
  ];
}

function isCliPresent(target) {
  return Boolean(
    (target.detectFile && existsSync(target.detectFile)) ||
      (target.detectDir && existsSync(target.detectDir)) ||
      (target.fallbackDetectDir && existsSync(target.fallbackDetectDir)) ||
      existsSync(target.configFile),
  );
}

function inspectTarget(target) {
  const present = isCliPresent(target);
  if (!existsSync(target.configFile)) {
    return { id: target.id, label: target.label, configFile: target.configFile, present, installed: false, current: null };
  }
  try {
    if (target.kind === 'toml-codex') {
      const txt = readFileSync(target.configFile, 'utf8');
      const installed = /^\[mcp_servers\.(?:"harness-bus"|'harness-bus'|harness-bus)\]\s*$/m.test(txt);
      return { id: target.id, label: target.label, configFile: target.configFile, present: true, installed, current: installed ? 'toml' : null };
    }
    const obj = readJsonObject(target.configFile);
    const map = target.kind === 'json-opencode' ? obj.mcp : obj.mcpServers;
    const entry = map && typeof map === 'object' ? map[SERVER_NAME] ?? null : null;
    return { id: target.id, label: target.label, configFile: target.configFile, present: true, installed: Boolean(entry), current: entry };
  } catch (err) {
    return { id: target.id, label: target.label, configFile: target.configFile, present, installed: false, error: err.message };
  }
}

export function statusGlobalMcp({ homeDir = homedir(), onlyTargets = null } = {}) {
  const allow = onlyTargets?.length ? new Set(onlyTargets) : null;
  return cliTargets(homeDir)
    .filter((t) => !allow || allow.has(t.id))
    .map(inspectTarget);
}

export function installGlobalMcp({
  homeDir = homedir(),
  nodePath = process.execPath,
  serverPath = DEFAULT_SERVER_PATH,
  mode = 'lite',
  maxDepth = 1,
  onlyTargets = null,
  forceAll = false,
  preserveExistingEntry = false,
} = {}) {
  const allow = onlyTargets?.length ? new Set(onlyTargets) : null;
  const results = [];

  for (const target of cliTargets(homeDir)) {
    if (allow && !allow.has(target.id)) continue;
    const status = inspectTarget(target);
    if (!status.present && !forceAll && !allow?.has(target.id)) {
      results.push({ ...status, action: 'skipped (CLI not detected)' });
      continue;
    }
    if (status.installed && preserveExistingEntry) {
      results.push({ ...status, action: 'kept existing' });
      continue;
    }

    const args = buildServerArgs({ serverPath, mode, maxDepth });
    if (target.kind === 'toml-codex') {
      const prev = existsSync(target.configFile) ? readFileSync(target.configFile, 'utf8') : '';
      const next = patchCodexToml(prev, { command: nodePath, args });
      atomicWrite(target.configFile, next);
      results.push({ ...inspectTarget(target), action: status.installed ? 'updated' : 'installed' });
      continue;
    }

    const root = readJsonObject(target.configFile);
    const bucketKey = target.kind === 'json-opencode' ? 'mcp' : 'mcpServers';
    const bucket = root[bucketKey] && typeof root[bucketKey] === 'object' && !Array.isArray(root[bucketKey]) ? { ...root[bucketKey] } : {};
    // Preserve existing args when migrating from a legacy server name with preserveExistingEntry
    let finalArgs = args;
    for (const legacy of LEGACY_SERVER_NAMES) {
      if (preserveExistingEntry && !bucket[SERVER_NAME] && bucket[legacy]) {
        if (Array.isArray(bucket[legacy].args)) finalArgs = bucket[legacy].args;
        else if (Array.isArray(bucket[legacy].command) && bucket[legacy].command.length > 1) finalArgs = bucket[legacy].command.slice(1);
      }
      delete bucket[legacy];
    }
    bucket[SERVER_NAME] = target.shape({ command: nodePath, args: finalArgs });
    const nextRoot = { ...root, [bucketKey]: bucket };
    atomicWrite(target.configFile, `${JSON.stringify(nextRoot, null, 2)}\n`);
    results.push({ ...inspectTarget(target), action: status.installed ? 'updated' : 'installed' });
  }
  return results;
}

export function uninstallGlobalMcp({ homeDir = homedir(), onlyTargets = null } = {}) {
  const allow = onlyTargets?.length ? new Set(onlyTargets) : null;
  const results = [];

  for (const target of cliTargets(homeDir)) {
    if (allow && !allow.has(target.id)) continue;
    const status = inspectTarget(target);
    if (!existsSync(target.configFile) || !status.installed) {
      results.push({ ...status, action: 'not installed' });
      continue;
    }
    if (target.kind === 'toml-codex') {
      const prev = readFileSync(target.configFile, 'utf8');
      atomicWrite(target.configFile, patchCodexToml(prev, null));
      results.push({ ...inspectTarget(target), action: 'removed' });
      continue;
    }
    const root = readJsonObject(target.configFile);
    const bucketKey = target.kind === 'json-opencode' ? 'mcp' : 'mcpServers';
    if (root[bucketKey] && typeof root[bucketKey] === 'object') {
      const copy = { ...root[bucketKey] };
      delete copy[SERVER_NAME];
      for (const legacy of LEGACY_SERVER_NAMES) delete copy[legacy];
      atomicWrite(target.configFile, `${JSON.stringify({ ...root, [bucketKey]: copy }, null, 2)}\n`);
    }
    results.push({ ...inspectTarget(target), action: 'removed' });
  }
  return results;
}
