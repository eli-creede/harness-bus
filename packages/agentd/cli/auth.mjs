import { callerMeta, runPreflight, withDaemon } from './common.mjs';

const MARK = { authenticated: '✓', unauthenticated: '✗', unknown: '?', 'not-installed': '·' };
const WORD = { authenticated: '已登录', unauthenticated: '未登录', unknown: '无法判断', 'not-installed': '未安装' };

/**
 * Puts what preflight saw on this machine together with what the daemon would actually dispatch with:
 * the channels bound to each CLI, and whether the daemon's own environment carries the credential
 * variables this terminal has. The daemon inherits its environment when it starts, so a key exported
 * after it came up is invisible to every dispatch until it is restarted.
 */
export function mergeAuthReport({ preflight, daemon = null, providers = [] }) {
  const channelsByType = {};
  for (const p of providers ?? []) {
    for (const t of p.types ?? []) (channelsByType[t] ??= []).push(p.id);
  }
  const daemonEnv = Object.fromEntries((daemon?.clis ?? []).map((c) => [c.type, c.envKeys ?? []]));
  const results = (preflight?.results ?? []).map((r) => {
    const channels = channelsByType[r.type] ?? [];
    const shellKeys = (r.checks ?? []).filter((c) => c.id === 'env' && c.ok).flatMap((c) => c.keys ?? []);
    const daemonKeys = daemon ? (daemonEnv[r.type] ?? []) : null;
    const gap = daemonKeys ? shellKeys.filter((k) => !daemonKeys.includes(k)) : [];
    return {
      ...r,
      channels,
      ...(daemonKeys ? { daemonEnvKeys: daemonKeys } : {}),
      ...(gap.length ? { daemonEnvGap: gap } : {}),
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
    const gaps = report.results.filter((r) => r.daemonEnvGap?.length);
    for (const r of gaps) {
      lines.push(`  ⚠ ${r.type}: 当前终端有 ${r.daemonEnvGap.join(', ')}，但守护进程的环境里没有；现在派活会失败。`);
      lines.push('     先运行 "hbus stop"，下次调用会按当前终端环境重新拉起守护进程。');
    }
    if (!gaps.length) lines.push('  守护进程与当前终端的凭证环境变量一致。');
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
  return rows.map((r) => {
    const head = `  ${MARK[r.state] ?? '?'} ${String(r.type).padEnd(10)} ${WORD[r.state] ?? r.state}`;
    if (r.state === 'authenticated') return `${head}  ${r.detail ?? ''}`.trimEnd();
    const next = r.login ? `在终端运行 "${r.login}" 登录` : '在终端完成该 CLI 的登录';
    const channel = r.channels?.length ? `；或用渠道 ${r.channels.join(', ')}` : '';
    return `${head}  ${next}${channel}`;
  });
}

export async function runAuthCli({ cmd, rest, flags, io, print }) {
  if (cmd !== 'auth') return null;

  const types = rest.map((t) => String(t).trim()).filter(Boolean);
  const pre = runPreflight(['auth', '--json', ...(types.length ? ['--type', types.join(',')] : [])]);
  let data = null;
  try {
    data = JSON.parse(pre.stdout);
  } catch {
  }
  if (!data?.results) {
    const why = String(pre.stderr || pre.stdout || `preflight exited with code ${pre.status}`).trim();
    io.err(`登录探测失败: ${why}`);
    return 2;
  }

  // Ask a running daemon what it would dispatch with. Never starts one: a probe should not leave a
  // daemon behind, and an older daemon that does not know the operation simply answers nothing.
  let daemon = null;
  let providers = [];
  try {
    await withDaemon(
      async (c) => {
        const meta = callerMeta();
        // An older daemon does not know cli.auth; the channels it does know are still worth showing.
        const [view, list] = await Promise.allSettled([c.call('cli.auth', meta), c.call('provider.list', meta)]);
        if (view.status === 'fulfilled') daemon = view.value;
        if (list.status === 'fulfilled') providers = list.value?.providers ?? [];
      },
      { start: false },
    );
  } catch {
  }

  const report = mergeAuthReport({ preflight: data, daemon, providers });
  print(report, formatAuthReport(report));
  if (flags.strict && report.results.some((r) => r.installed && r.state === 'unauthenticated')) return 1;
  return 0;
}
