import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '../client/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const AGENTD_ROOT = dirname(HERE);
export const MONO_ROOT = dirname(dirname(AGENTD_ROOT));

export const BOOL_FLAGS = new Set([
  'all',
  'api-key-stdin',
  'async',
  'check',
  'clear-anthropic',
  'clear-effort',
  'clear-model',
  'clear-openai',
  'clear-provider',
  'clear-role',
  'discover',
  'force',
  'full',
  'help',
  'json',
  'native',
  'no-open',
  'probe',
  'refresh',
  'remove',
  'reset',
  'reset-custom',
  'reset-routing',
  'stdin',
  'strict',
  'tail',
  'test',
  'version',
  'watch',
]);

// Flags that take a value. Together with BOOL_FLAGS this is the full set the CLI
// understands; cli-arg-guard-test.mjs scans the sources and fails when a flag is
// read without being declared here, so unknown flags can be rejected instead of
// being silently ignored (or misreported as "missing value").
export const VALUE_FLAGS = new Set([
  'add-models',
  'add-types',
  'after',
  'anthropic',
  'api-key',
  'api-key-env',
  'base-url',
  'cli',
  'context',
  'contexts',
  'cwd',
  'dir',
  'effort',
  'file',
  'id',
  'interval',
  'job',
  'jobId',
  'limit',
  'lines',
  'mode',
  'model',
  'models',
  'n',
  'name',
  'openai',
  'port',
  'prompt',
  'protocol',
  'provider',
  'remove-models',
  'remove-types',
  'role',
  'spec-file',
  'stall-warn',
  'sync-wait',
  'tag',
  'targets',
  'thread',
  'timeout',
  'to',
  'topic',
  'types',
  'url',
  'wait',
]);

export const KNOWN_FLAGS = new Set([...BOOL_FLAGS, ...VALUE_FLAGS]);

// Maximum positional arguments per command. Commands absent here either take no positional at
// all (see NO_POSITIONAL_COMMANDS in commands.mjs), treat positionals as prompt text (run,
// fanout, `role add`) or as a list (`wait`), so they must not be capped.
export const POSITIONAL_LIMITS = { models: 1, tail: 1, cancel: 1, help: 1 };

// Per-subcommand maxima. A subcommand missing here either takes prompt text (role add/save/edit)
// or is unknown, in which case the handler reports it and the guard must stay out of the way.
export const SUBCOMMAND_LIMITS = {
  provider: {
    help: 1,
    '--help': 1,
    '-h': 1,
    list: 1,
    ls: 1,
    show: 2,
    get: 2,
    discover: 2,
    probe: 2,
    add: 2,
    save: 2,
    update: 2,
    set: 2,
    edit: 2,
    remove: 2,
    rm: 2,
    test: 2,
  },
  role: { list: 1, show: 2, get: 2, remove: 2, rm: 2 },
  thread: {
    show: 2,
    get: 2,
    update: 2,
    edit: 2,
    set: 2,
    reset: 2,
    new: 2,
    probe: 2,
    recover: 2,
    transcript: 2,
    queue: 2,
  },
};

// `hbus thread queue [list|show|clear|promote] <topic|key> [jobId]`
export const QUEUE_SUBCOMMAND_LIMITS = { list: 3, show: 3, clear: 3, promote: 4 };

export function maxPositionals(cmd, rest = []) {
  if (cmd === 'thread' && rest[0] === 'queue') {
    const qSub = rest[1];
    return qSub in QUEUE_SUBCOMMAND_LIMITS ? QUEUE_SUBCOMMAND_LIMITS[qSub] : SUBCOMMAND_LIMITS.thread.queue;
  }
  const table = SUBCOMMAND_LIMITS[cmd];
  if (table) return table[rest[0]];
  return POSITIONAL_LIMITS[cmd];
}

export const MANAGED_BLOCKED_COMMANDS = new Set([
  'ui',
  'init',
  'upgrade',
  'update',
  'uninstall',
  'restart',
  'stop',
  'logs',
  'doctor',
  '__bg-update-check',
]);

export function isManagedCliEnv(env = process.env) {
  return Boolean(env.HARNESS_BUS_MANAGED_AGENT || env.HARNESS_BUS_MANAGED_TOKEN);
}

export function managedBlockedLabel(cmd, rest = []) {
  if (MANAGED_BLOCKED_COMMANDS.has(cmd)) return `hbus ${cmd}`;
  if (cmd === 'thread' && rest[0] === 'recover') return 'hbus thread recover';
  return null;
}

export function locateScript(relFromMono, fallbackFromAgentd = null) {
  const p1 = join(MONO_ROOT, relFromMono);
  if (existsSync(p1)) return p1;
  if (fallbackFromAgentd) {
    const p2 = join(AGENTD_ROOT, fallbackFromAgentd);
    if (existsSync(p2)) return p2;
  }
  return p1;
}

const FLAG_TOKEN_RE = /^-(?:-|[hvCn](?:$|=))/;

export function findMissingValueFlag(flags) {
  for (const [k, v] of Object.entries(flags ?? {})) {
    if (v === true && !BOOL_FLAGS.has(k)) return k;
  }
  return null;
}

export function parseArgv(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 2) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (!BOOL_FLAGS.has(key) && next !== undefined && !FLAG_TOKEN_RE.test(next)) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    if (a === '-h') flags.help = true;
    else if (a === '-v') flags.version = true;
    else if (a === '-C') {
      const next = argv[i + 1];
      if (next !== undefined && !FLAG_TOKEN_RE.test(next)) {
        flags.cwd = next;
        i += 1;
      } else {
        flags.cwd = true;
      }
    } else if (a.startsWith('-C=')) {
      flags.cwd = a.slice(3);
    } else if (a === '-n') {
      const next = argv[i + 1];
      if (next !== undefined && !FLAG_TOKEN_RE.test(next)) {
        flags.n = next;
        i += 1;
      } else {
        flags.n = true;
      }
    } else positionals.push(a);
  }
  return { positionals, flags };
}

export function resolveCwd(flags, { fallbackNull = false } = {}) {
  const raw = flags.cwd || process.env.HBUS_CWD;
  if (raw) return resolve(String(raw));
  return fallbackNull ? null : process.cwd();
}

export async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export async function resolvePromptText(positionals, flags) {
  if (flags.file) {
    return readFileSync(resolve(String(flags.file)), 'utf8');
  }
  if (flags.stdin) {
    return readStdinText();
  }
  const inline = positionals.join(' ').trim();
  if (inline) return inline;
  if (!process.stdin.isTTY) {
    const piped = (await readStdinText()).trim();
    if (piped) return piped;
  }
  return '';
}

export function callerMeta() {
  const callerAgent = process.env.HARNESS_BUS_MANAGED_AGENT || undefined;
  const callerToken = process.env.HARNESS_BUS_MANAGED_TOKEN || undefined;
  const maxDepth = process.env.HARNESS_BUS_MAX_DEPTH ? Number(process.env.HARNESS_BUS_MAX_DEPTH) : undefined;
  return {
    ...(callerAgent ? { callerAgent } : {}),
    ...(callerToken ? { callerToken } : {}),
    ...(Number.isFinite(maxDepth) ? { maxDepth } : {}),
  };
}

export async function withDaemon(fn, { start = true } = {}) {
  const client = await connect({ spawnOnDemand: start });
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}

export function runPreflight(subArgs) {
  const bin = locateScript(join('packages', 'preflight', 'bin', 'preflight.mjs'), join('..', 'preflight', 'bin', 'preflight.mjs'));
  const r = spawnSync(process.execPath, [bin, ...subArgs], { encoding: 'utf8', env: process.env });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
  }
}

export function targetSpecOf(raw, flags) {
  const s = String(raw ?? '').trim();
  const explicitTopic = flags?.topic && flags.topic !== true ? String(flags.topic).trim() : null;
  if (explicitTopic && explicitTopic === s && !(flags?.thread && flags.thread !== true)) {
    return { cwd: resolveCwd(flags), topic: s };
  }
  if (s.includes('~')) return { thread: s };
  return { cwd: resolveCwd(flags), topic: s };
}

function escapeWinCmdExe(cmd) {
  const s = String(cmd ?? '');
  if (/[\r\n\0]/.test(s)) throw new Error('command path must not contain newlines or NUL bytes');
  if (!s) return '""';
  if (!/[\s"&|<>^()%!]/.test(s)) return s;
  if (!/["%!]/.test(s)) return `"${s.replace(/(\\+)$/, '$1$1')}"`;
  return s.replace(/([()%!^"<>&| ])/g, '^$1');
}

function quoteWinCmdArg(arg) {
  let s = String(arg ?? '');
  if (/[\r\n\0]/.test(s)) throw new Error('command argument must not contain newlines or NUL bytes');
  if (!s) return '""';
  if (!/[\s"&|<>^()%!;,=]/.test(s)) return s;
  if (!/["&|<>^()%!]/.test(s)) return `"${s.replace(/(\\+)$/, '$1$1')}"`;
  s = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  s = `"${s}"`;
  s = s.replace(/([()%!^"<>&|])/g, '^$1');
  s = s.replace(/([()%!^"<>&|])/g, '^$1');
  return s;
}

export function winCmdSpec(cmd, args = [], platform = process.platform) {
  const list = Array.isArray(args) ? args.map((a) => String(a)) : [];
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(String(cmd ?? ''))) {
    const cmdExe = process.env.ComSpec || 'cmd.exe';
    const cmdLine = [escapeWinCmdExe(cmd), ...list.map(quoteWinCmdArg)].join(' ');
    return { cmd: cmdExe, args: ['/d', '/s', '/c', `"${cmdLine}"`], windowsVerbatimArguments: true };
  }
  return { cmd, args: list, windowsVerbatimArguments: false };
}
