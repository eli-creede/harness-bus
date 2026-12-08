import { callerMeta, runPreflightAsync, withDaemon } from './common.mjs';

const MARK = { authenticated: '✓', unauthenticated: '✗', unknown: '?', 'not-installed': '·' };
const WORD = { authenticated: '已登录', unauthenticated: '未登录', unknown: '无法判断', 'not-installed': '未安装' };

/**
 * Puts what preflight saw on this machine together with what the daemon would actually dispatch with:
 * the channels bound to each CLI, and whether the daemon's own environment carries the credential
 * or config-dir variables this terminal has. The daemon inherits its environment when it starts, so
 * a variable exported after it came up is invisible to every dispatch until it is restarted.
 */
export function mergeAuthReport({ preflight, daemon = null, providers = [] }) {
  const channelsByType = {};
  for (const p of providers ?? []) {
    for (const t of p.types ?? []) (channelsByType[t] ??= []).push(p.id);
  }
  const daemonEnv = Object.fromEntries((daemon?.clis ?? []).map((c) => [c.type, c.envKeys ?? []]));
  const daemonDirEnv = Object.fromEntries((daemon?.clis ?? []).map((c) => [c.type, c.dirEnvKeys ?? []]));
  const results = (preflight?.results ?? []).map((r) => {
    const channels = channelsByType[r.type] ?? [];
    const shellKeys = (r.checks ?? []).filter((c) => c.id === 'env' && c.ok).flatMap((c) => c.keys ?? []);
    const shellDirKeys = r.dirEnvKeys ?? (r.checks ?? []).filter((c) => c.id === 'env').flatMap((c) => c.dirKeys ?? []);
    const daemonKeys = daemon ? (daemonEnv[r.type] ?? []) : null;
    const daemonDirKeys = daemon ? (daemonDirEnv[r.type] ?? []) : null;
    const gap = daemonKeys ? shellKeys.filter((k) => !daemonKeys.includes(k)) : [];
    const dirGap = daemonDirKeys ? shellDirKeys.filter((k) => !daemonDirKeys.includes(k)) : [];
    return {
      ...r,
      channels,
      ...(daemonKeys ? { daemonEnvKeys: daemonKeys } : {}),
      ...(gap.length ? { daemonEnvGap: gap } : {}),
      ...(dirGap.length ? { daemonDirEnvGap: dirGap } : {}),
      usable: Boolean(r.installed) && (r.state === 'authenticated' || channels.length > 0),
    };
  });
  return {
    node: preflight?.node ?? null,
    daemon: daemon ? { pid: daemon.pid ?? null, startedAt: daemon.startedAt ?? null } : null,
    results,
  };
}

function guidanceFor(r) {
  return (r.guidance ?? []).map((g) =>
    r.channels?.length && g.includes('hbus 渠道')
      ? `或直接用已配置的渠道: ${r.channels.join(', ')}（例: hbus run --provider ${r.channels[0]} --cli ${r.type} "<任务>"）`
      : g,
  );
}

export function formatAuthReport(report) {
  const lines = ['=== Harness Bus 登录状态 ==='];
  for (const r of report.results) {
    lines.push(`  ${MARK[r.state] ?? '?'} ${String(r.type).padEnd(10)} ${(WORD[r.state] ?? r.state).padEnd(6)} ${r.detail ?? ''}`.trimEnd());
    for (const g of guidanceFor(r)) lines.push(`      ${g}`);
  }

  lines.push('');
  if (report.daemon) {
    lines.push(`守护进程: pid ${report.daemon.pid ?? '?'}${report.daemon.startedAt ? `（启动于 ${report.daemon.startedAt}）` : ''}`);
    const gaps = report.results.filter((r) => r.daemonEnvGap?.length || r.daemonDirEnvGap?.length);
    for (const r of gaps) {
      const missing = [...(r.daemonEnvGap ?? []), ...(r.daemonDirEnvGap ?? [])];
      lines.push(`  ⚠ ${r.type}: 当前终端有 ${missing.join(', ')}，但守护进程的环境里没有；现在派活可能找不到凭证或配置目录。`);
      lines.push('     先运行 "hbus stop"，下次调用会按当前终端环境重新拉起守护进程。');
    }
    if (!gaps.length) lines.push('  守护进程与当前终端的凭证/目录环境变量一致。');
  } else {
    lines.push('守护进程: 未运行，或版本较旧读不到它的环境（下次调用会按当前终端环境拉起，凭证环境变量会被继承）。');
  }

  lines.push('');
  lines.push('提示: hbus 不会替你登录任何 CLI；登录命令需要你在交互终端里自己完成。');
  return lines.join('\n');
}

/** One line per installed CLI, for the doctor report. */
export function formatAuthBrief(report) {
  const rows = (report?.results ?? []).filter((r) => r.installed);
  if (!rows.length) return ['  · (没有已安装的原生 CLI)'];
  const lines = rows.map((r) => {
    const head = `  ${MARK[r.state] ?? '?'} ${String(r.type).padEnd(10)} ${WORD[r.state] ?? r.state}`;
    if (r.state === 'authenticated') return `${head}  ${r.detail ?? ''}`.trimEnd();
    const next = r.login ? `在终端运行 "${r.login}" 登录` : '在终端完成该 CLI 的登录';
    const channel = r.channels?.length ? `；或用渠道 ${r.channels.join(', ')}` : '';
    return `${head}  ${next}${channel}`;
  });
  for (const r of rows) {
    const missing = [...(r.daemonEnvGap ?? []), ...(r.daemonDirEnvGap ?? [])];
    if (missing.length) {
      lines.push(`  ⚠ ${r.type}: 当前终端有 ${missing.join(', ')}，但运行中守护进程没有；请先运行 "hbus stop" 重拉。`);
    }
  }
  return lines;
}

export async function collectAuthReport({ types = [], allowDaemon = true } = {}) {
  const prePromise = runPreflightAsync(['auth', '--json', ...(types.length ? ['--type', types.join(',')] : [])]);
  const daemonPromise = allowDaemon
    ? (async () => {
        let daemon = null;
        let providers = [];
        try {
          await withDaemon(
            async (c) => {
              const meta = callerMeta();
              const [view, list] = await Promise.allSettled([c.call('cli.auth', meta), c.call('provider.list', meta)]);
              if (view.status === 'fulfilled') daemon = view.value;
              if (list.status === 'fulfilled') providers = list.value?.providers ?? [];
            },
            { start: false },
          );
        } catch {
        }
        return { daemon, providers };
      })()
    : Promise.resolve({ daemon: null, providers: [] });

  const [pre, { daemon, providers }] = await Promise.all([prePromise, daemonPromise]);
  let data = null;
  try {
    data = JSON.parse(pre.stdout);
  } catch {
  }
  if (!data?.results) {
    return { ok: false, error: String(pre.stderr || pre.stdout || `preflight exited with code ${pre.status}`).trim(), report: null };
  }
  return { ok: true, error: null, report: mergeAuthReport({ preflight: data, daemon, providers }) };
}

export async function runAuthCli({ cmd, rest, flags, io, print }) {
  if (cmd !== 'auth') return null;

  const types = rest.map((t) => String(t).trim()).filter(Boolean);
  const { ok, error, report } = await collectAuthReport({ types, allowDaemon: true });
  if (!ok || !report) {
    io.err(`登录探测失败: ${error}`);
    return 2;
  }

  print(report, formatAuthReport(report));
  if (flags.strict && report.results.some((r) => r.installed && r.state === 'unauthenticated')) return 1;
  return 0;
}
