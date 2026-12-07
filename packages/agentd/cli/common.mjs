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
  'tail',
  'test',
  'version',
  'watch',
]);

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
  const [cmd, args] = process.platform === 'win32'
    ? ['cmd', ['/c', 'start', '', url]]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  try {
    // A missing opener (no xdg-open on a headless Linux box) is reported as an async 'error' event, not a throw.
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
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
