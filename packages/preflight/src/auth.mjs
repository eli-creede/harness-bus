import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnCommandSpec } from '@harness-bus/drivers';

// What "logged in" means here: some credential exists that a dispatch from hbus could use.
// hbus only looks; it never logs a CLI in for you, because every one of these logins needs a terminal.

// A JSON credentials file counts only when some key, at any depth, is named after a credential and holds
// something. Several CLIs write `{}` before anyone logs in, and a bare file is not a login; a config
// file that merely happens to contain "accessibility" or "sessionId" is not one either.
const CREDENTIAL_WORDS = new Set(['key', 'token', 'secret', 'credential', 'credentials', 'password', 'oauth', 'auth', 'access', 'refresh', 'bearer', 'cookie', 'account']);

function keyLooksLikeCredential(key) {
  return String(key)
    .split(/[^A-Za-z0-9]+|(?=[A-Z])/)
    .map((w) => w.toLowerCase())
    .filter(Boolean)
    .some((w) => CREDENTIAL_WORDS.has(w));
}

const nodeFs = {
  stat: (p) => statSync(p),
  read: (p) => readFileSync(p, 'utf8'),
  readdir: (p) => readdirSync(p),
};

export function authDirOf(spec, env = process.env, home = homedir()) {
  const dir = spec?.dir;
  if (!dir) return null;
  for (const key of dir.env ?? []) {
    const raw = String(env?.[key] ?? '').trim();
    if (!raw) continue;
    const abs = resolve(raw);
    if (dir.fromEnv === 'parent') {
      const parent = dirname(abs);
      return parent === abs ? abs : parent;
    }
    return abs;
  }
  return dir.home ? join(home, dir.home) : null;
}

function entryPath(dir, entry, home) {
  if (entry.startsWith('~/')) return join(home, entry.slice(2));
  return dir ? join(dir, entry) : null;
}

export function hasCredentialish(value, depth = 0) {
  if (value == null || depth > 5) return false;
  if (Array.isArray(value)) return value.some((v) => hasCredentialish(v, depth + 1));
  if (typeof value !== 'object') return false;
  return Object.entries(value).some(([k, v]) => {
    if (v == null) return false;
    if (!keyLooksLikeCredential(k)) return hasCredentialish(v, depth + 1);
    if (typeof v === 'string') return v.trim().length > 0;
    if (typeof v === 'object') return Object.keys(v).length > 0;
    return false;
  });
}

// 'credentials' | 'empty' | 'missing' | 'unreadable'
export function evidenceOf(file, fs = nodeFs) {
  let st;
  try {
    st = fs.stat(file);
  } catch {
    return { state: 'missing' };
  }
  if (st.isDirectory()) {
    let n = 0;
    try {
      n = fs.readdir(file).length;
    } catch {
      return { state: 'unreadable' };
    }
    return n > 0 ? { state: 'credentials', detail: `${n} 个条目` } : { state: 'empty' };
  }
  let text;
  try {
    text = fs.read(file);
  } catch {
    return { state: 'unreadable' };
  }
  if (!String(text).trim()) return { state: 'empty' };
  if (file.endsWith('.json')) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { state: 'unreadable', detail: 'JSON 解析失败' };
    }
    return hasCredentialish(data) ? { state: 'credentials' } : { state: 'empty', detail: '里面没有凭证字段' };
  }
  return { state: 'credentials' };
}

export function resolveStatusCommand(driver, status, install) {
  if (!status || !install) return null;
  if (status.bin) {
    const bin = install.bin?.(status.bin) ?? null;
    return bin ? { cmd: bin, args: [...(status.args ?? [])] } : null;
  }
  if (status.cli) {
    const cli = driver?.paths?.(install)?.cli ?? null;
    return cli ? { cmd: install.node, args: [cli, ...(status.args ?? [])] } : null;
  }
  return null;
}

function lastJsonObject(text) {
  const raw = String(text ?? '');
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith('{')) continue;
    try {
      const data = JSON.parse(lines[i]);
      if (data && typeof data === 'object') return data;
    } catch {
    }
  }
  try {
    const data = JSON.parse(raw.trim());
    if (data && typeof data === 'object') return data;
  } catch {
  }
  return null;
}

const isPathLine = (l) => /^[/\\]/.test(l) || /^[A-Za-z]:[\\/]/.test(l);

function parseModels(stdout, stderr) {
  const text = `${stdout}\n${stderr}`;
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^warning\b/i.test(l) && !/^no models available/i.test(l) && !isPathLine(l) && !/^provider\s+model\b/i.test(l))
    .filter((l) => l.split(/\s+/).length >= 3);
  if (rows.length) return { state: 'authenticated', detail: `该 CLI 列出了 ${rows.length} 个可用模型` };
  if (/no models available/i.test(text)) return { state: 'unauthenticated', detail: '该 CLI 报告没有可用模型（未登录）' };
  return { state: 'unknown', detail: '该 CLI 没有给出可判读的模型列表' };
}

function parseJsonStatus(stdout, stderr) {
  const data = lastJsonObject(stdout) ?? lastJsonObject(stderr);
  if (!data) return { state: 'unknown', detail: '该 CLI 的状态输出不是可判读的 JSON' };
  if (typeof data.loggedIn === 'boolean') {
    const validity = String(data.validity ?? '').toLowerCase();
    const how = data.loginMethod ? `（${data.loginMethod}）` : '';
    if (!data.loggedIn) return { state: 'unauthenticated', detail: '该 CLI 自报未登录' };
    if (validity === 'invalid') return { state: 'unauthenticated', detail: `该 CLI 自报已登录${how}，但凭证无效（validity=invalid）` };
    // "unavailable" is step's own word for "there is a credential, I could not check whether it still works".
    if (validity === 'unavailable') return { state: 'authenticated', detail: `该 CLI 自报已登录${how}，但没能验证凭证是否仍然有效（validity=unavailable）` };
    return { state: 'authenticated', detail: `该 CLI 自报已登录${how}${validity ? `，validity=${validity}` : ''}` };
  }
  const status = String(data.status ?? '').toLowerCase();
  if (status === 'ready') return { state: 'authenticated', detail: '该 CLI 自报凭证就绪' };
  if (status === 'not_ready' || status === 'invalid') return { state: 'unauthenticated', detail: `该 CLI 自报凭证不可用（${status}）` };
  return { state: 'unknown', detail: '该 CLI 的状态输出里没有可判读的登录字段' };
}

export function runStatusCommand(driver, spec, { install = null, env = process.env, run = spawnSync } = {}) {
  const cmd = resolveStatusCommand(driver, spec.status, install);
  if (!cmd) return { state: 'unknown', detail: '找不到该 CLI 的可执行文件', command: null };
  let r;
  try {
    const s = spawnCommandSpec(cmd.cmd, cmd.args);
    r = run(s.cmd, s.args, {
      encoding: 'utf8',
      timeout: spec.status.timeoutMs ?? 10_000,
      windowsHide: true,
      windowsVerbatimArguments: s.windowsVerbatimArguments,
      env,
    });
  } catch (err) {
    return { state: 'unknown', detail: `无法执行 ${cmd.cmd}: ${err?.message ?? String(err)}`, command: cmd };
  }
  if (r?.error) return { state: 'unknown', detail: `${cmd.cmd} 执行失败: ${r.error.message}`, command: cmd };
  const parsed = spec.status.parse === 'models' ? parseModels(String(r?.stdout ?? ''), String(r?.stderr ?? '')) : parseJsonStatus(String(r?.stdout ?? ''), String(r?.stderr ?? ''));
  return { ...parsed, command: cmd };
}

/**
 * Looks for a credential this CLI could be dispatched with, and says how sure it is.
 * state: 'authenticated' | 'unauthenticated' | 'unknown' | 'not-installed'
 */
export function probeAuth(driver, { env = process.env, home = homedir(), install = null, installed = true, fs = nodeFs, run = spawnSync } = {}) {
  const spec = driver?.auth ?? null;
  const base = { type: driver?.type ?? null, label: driver?.label ?? null, installed, state: 'unknown', source: null, detail: '', checks: [] };
  if (!installed) return { ...base, state: 'not-installed', detail: '未安装' };
  if (!spec) return { ...base, detail: '该 CLI 没有声明登录探测方式' };

  const checks = [];

  let status = null;
  if (spec.status) {
    status = runStatusCommand(driver, spec, { install, env, run });
    checks.push({
      id: 'cli',
      ok: status.state === 'authenticated',
      detail: status.detail,
      ...(status.command ? { command: [status.command.cmd, ...status.command.args].join(' ') } : {}),
    });
  }

  const envKeys = (spec.envKeys ?? []).filter((k) => String(env?.[k] ?? '').trim().length > 0);
  checks.push({
    id: 'env',
    ok: envKeys.length > 0,
    keys: envKeys,
    detail: envKeys.length
      ? `已设置 ${envKeys.join(', ')}`
      : spec.envKeys?.length
        ? `未设置 ${spec.envKeys.join(', ')}`
        : '该 CLI 没有已知的凭证环境变量',
  });

  const dir = authDirOf(spec, env, home);
  const credHits = [];
  const credNotes = [];
  for (const entry of spec.credentials ?? []) {
    const file = entryPath(dir, entry, home);
    if (!file) continue;
    const ev = evidenceOf(file, fs);
    if (ev.state === 'credentials') credHits.push(entry);
    else if (ev.state === 'empty' || ev.state === 'unreadable') credNotes.push(`${entry}: ${ev.detail ?? '没有凭证'}`);
  }
  checks.push({
    id: 'file',
    ok: credHits.length > 0,
    files: credHits,
    ...(dir ? { dir } : {}),
    detail: credHits.length
      ? `${credHits.join(', ')} 里有凭证`
      : spec.credentials?.length
        ? `${spec.credentials.join(', ')} 里没有凭证${credNotes.length ? `（${credNotes.join('；')}）` : ''}`
        : '该 CLI 没有已知的凭证文件',
  });

  const configHits = [];
  for (const entry of spec.config ?? []) {
    const file = entryPath(dir, entry, home);
    if (!file) continue;
    const ev = evidenceOf(file, fs);
    if (ev.state === 'credentials') configHits.push(entry);
  }

  // The CLI's own answer wins when it has one: it also sees the environment keys it understands.
  let state = 'unknown';
  let source = null;
  let detail = '';
  if (status?.state === 'authenticated' || status?.state === 'unauthenticated') {
    state = status.state;
    source = 'cli';
    detail = status.detail;
  } else if (envKeys.length) {
    state = 'authenticated';
    source = 'env';
    detail = `环境变量 ${envKeys.join(', ')} 已设置`;
  } else if (credHits.length) {
    state = 'authenticated';
    source = 'file';
    detail = `凭证文件 ${credHits.join(', ')} 里有凭证`;
  } else if (status) {
    detail = status.detail;
  } else {
    detail = '没有找到凭证线索，且该 CLI 没有可问的状态命令';
  }

  return {
    ...base,
    state,
    source,
    detail,
    checks,
    ...(configHits.length ? { config: configHits } : {}),
    login: spec.login ?? null,
    envKeys: spec.envKeys ?? [],
    ...(dir ? { dir } : {}),
  };
}

/** What a person should do about it. Empty when nothing is wrong. */
export function authGuidance(driver, probe) {
  if (!probe || probe.state === 'authenticated' || probe.state === 'not-installed') return [];
  const spec = driver?.auth ?? {};
  const lines = [];
  if (spec.login) lines.push(`在交互终端里运行 "${spec.login}" 完成官方登录（hbus 不会替你登录）`);
  if (spec.envKeys?.length) lines.push(`或设置环境变量 ${spec.envKeys.join(' / ')}，再运行 "hbus stop" 让守护进程按新环境重拉`);
  if (driver?.provider) lines.push('或改用 hbus 渠道：运行 "hbus ui" 或 "hbus provider add" 录入后，用 "hbus run --provider <id> --cli <cli>" 派活');
  else lines.push('该 CLI 暂不支持第三方渠道，只能用官方登录');
  return lines;
}

const MARK = { authenticated: '✓', unauthenticated: '✗', unknown: '?', 'not-installed': '·' };
const WORD = { authenticated: '已登录', unauthenticated: '未登录', unknown: '无法判断', 'not-installed': '未安装' };

export function formatAuthReport({ results = [] }) {
  const lines = ['=== 登录状态 ==='];
  for (const r of results) {
    lines.push(`  ${MARK[r.state] ?? '?'} ${String(r.type).padEnd(10)} ${WORD[r.state] ?? r.state}${r.detail ? `  ${r.detail}` : ''}`);
    for (const g of r.guidance ?? []) lines.push(`      ${g}`);
  }
  return lines.join('\n');
}
