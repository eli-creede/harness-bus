import { readOfflineProviders } from '../client/index.mjs';
import { callerMeta, runPreflightAsync, withDaemon } from './common.mjs';

const READY_MARK = { authenticated: '✓', 'channel-ready': '✓', unconfigured: '✗', unknown: '?', 'not-installed': '·' };
const READY_WORD = { authenticated: '已登录', 'channel-ready': '渠道可用', unconfigured: '未就绪', unknown: '无法判断', 'not-installed': '未安装' };

function readinessOf(r, channels) {
  if (!r.installed || r.state === 'not-installed') return 'not-installed';
  if (r.state === 'authenticated') return 'authenticated';
  if (channels.length > 0) return 'channel-ready';
  if (r.state === 'unauthenticated') return 'unconfigured';
  return 'unknown';
}

function inferSupportsProvider(r) {
  if (typeof r.supportsProvider === 'boolean') return r.supportsProvider;
  return !String((r.guidance ?? []).join('\n')).includes('暂不支持第三方渠道');
}

/**
 * Puts what preflight saw on this machine together with what the daemon would actually dispatch with:
 * the channels bound to each CLI, and whether the daemon's own environment carries the credential
 * or config-dir variables this terminal has. The daemon inherits its environment when it starts, so
 * a variable exported after it came up is invisible to every dispatch until it is restarted.
 */
function providerMatchesCli(p, r, supportsProvider) {
  if (!p?.id || !r?.type) return false;
  if (Array.isArray(p.types)) return p.types.includes(r.type);
  if (!supportsProvider) return false;
  const cliProtos = Array.isArray(r.providerProtocols) ? r.providerProtocols : [];
  const provProtos = Array.isArray(p.protocols) ? p.protocols : [];
  if (!provProtos.length) return true;
  return cliProtos.length ? provProtos.some((proto) => cliProtos.includes(proto)) : true;
}

export function mergeAuthReport({ preflight, daemon = null, providers = [] }) {
  const daemonEnv = Object.fromEntries((daemon?.clis ?? []).map((c) => [c.type, c.envKeys ?? []]));
  const daemonDirEnv = Object.fromEntries((daemon?.clis ?? []).map((c) => [c.type, c.dirEnvKeys ?? []]));
  const results = (preflight?.results ?? []).map((r) => {
    const supportsProvider = inferSupportsProvider(r);
    const channels = (providers ?? []).filter((p) => providerMatchesCli(p, r, supportsProvider)).map((p) => p.id);
    const shellKeys = (r.checks ?? []).filter((c) => c.id === 'env' && c.ok).flatMap((c) => c.keys ?? []);
    const shellDirKeys = r.dirEnvKeys ?? (r.checks ?? []).filter((c) => c.id === 'env').flatMap((c) => c.dirKeys ?? []);
    const daemonKeys = daemon ? (daemonEnv[r.type] ?? []) : null;
    const daemonDirKeys = daemon ? (daemonDirEnv[r.type] ?? []) : null;
    const gap = daemonKeys ? shellKeys.filter((k) => !daemonKeys.includes(k)) : [];
    const dirGap = daemonDirKeys ? shellDirKeys.filter((k) => !daemonDirKeys.includes(k)) : [];
    const readiness = readinessOf(r, channels);
    return {
      ...r,
      supportsProvider,
      readiness,
      channels,
      ...(daemonKeys ? { daemonEnvKeys: daemonKeys } : {}),
      ...(gap.length ? { daemonEnvGap: gap } : {}),
      ...(dirGap.length ? { daemonDirEnvGap: dirGap } : {}),
      usable: readiness === 'authenticated' || readiness === 'channel-ready',
    };
  });
  return {
    node: preflight?.node ?? null,
    daemon: daemon ? { pid: daemon.pid ?? null, startedAt: daemon.startedAt ?? null } : null,
    results,
  };
}

function effectiveReadiness(r) {
  return r.readiness ?? readinessOf(r, r.channels ?? []);
}

function guidanceFor(r) {
  const ready = effectiveReadiness(r);
  if (ready === 'authenticated' || ready === 'not-installed') return [];
  if (ready === 'channel-ready') {
    const lines = [
      `直接使用已配置渠道: hbus run --provider ${r.channels[0]} --cli ${r.type} "<任务>"`,
    ];
    if (r.login) {
      lines.push(`如需改用原生自带登录，可在交互终端运行 "${r.login}"（hbus 不会替你登录）`);
    }
    return lines;
  }
  return (r.guidance ?? []).map((g) =>
    r.channels?.length && g.includes('hbus 渠道')
      ? `或直接用已配置的渠道: ${r.channels.join(', ')}（例: hbus run --provider ${r.channels[0]} --cli ${r.type} "<任务>"）`
      : g,
  );
}

export function formatAuthReport(report) {
  const lines = ['=== Harness Bus 可用与登录状态 ==='];
  for (const r of report.results ?? []) {
    const ready = effectiveReadiness(r);
    const mark = READY_MARK[ready] ?? '?';
    const word = READY_WORD[ready] ?? ready;
    let detail = r.detail ?? '';
    if (ready === 'authenticated' && r.channels?.length) {
      detail = `${detail}${detail ? '；' : ''}另配渠道: ${r.channels.join(', ')}`;
    } else if (ready === 'channel-ready') {
      const nativeNote = r.state === 'unauthenticated' ? '原生未登录' : '原生登录态未确认';
      detail = `已绑定渠道: ${r.channels.join(', ')}（${nativeNote}）`;
    }
    lines.push(`  ${mark} ${String(r.type).padEnd(10)} ${word.padEnd(6)} ${detail}`.trimEnd());
    for (const g of guidanceFor(r)) lines.push(`      ${g}`);
  }

  lines.push('');
  if (report.daemon) {
    lines.push(`守护进程: pid ${report.daemon.pid ?? '?'}${report.daemon.startedAt ? `（启动于 ${report.daemon.startedAt}）` : ''}`);
    const gaps = (report.results ?? []).filter((r) => r.daemonEnvGap?.length || r.daemonDirEnvGap?.length);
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
  lines.push('提示: 已绑定第三方渠道的 CLI 可直接通过 "--provider" 派活，无需登录官方账号；hbus 不会替你登录任何 CLI。');
  return lines.join('\n');
}

/** One line per installed CLI, for the doctor report. */
export function formatAuthBrief(report) {
  const rows = (report?.results ?? []).filter((r) => r.installed);
  if (!rows.length) return ['  · (没有已安装的原生 CLI)'];
  const lines = rows.map((r) => {
    const ready = effectiveReadiness(r);
    const mark = READY_MARK[ready] ?? '?';
    const word = READY_WORD[ready] ?? ready;
    const head = `  ${mark} ${String(r.type).padEnd(10)} ${word.padEnd(6)}`;
    if (ready === 'authenticated') {
      const ch = r.channels?.length ? `（另配渠道: ${r.channels.join(', ')}）` : '';
      return `${head} ${r.detail ?? ''}${ch}`.trimEnd();
    }
    if (ready === 'channel-ready') {
      const nativeNote = r.state === 'unauthenticated' ? '原生未登录' : '原生登录态未确认';
      return `${head} 已配渠道 ${r.channels.join(', ')}（${nativeNote}）`;
    }
    const supportsProvider = inferSupportsProvider(r);
    if (ready === 'unconfigured') {
      if (supportsProvider) {
        const loginPart = r.login ? `可运行 "${r.login}" 登录官方` : '可完成官方登录';
        return `${head} ${loginPart}，或通过 "hbus ui" / "hbus provider add" 配置第三方渠道`;
      }
      const loginPart = r.login ? `在终端运行 "${r.login}" 完成官方登录` : '在终端完成官方登录';
      return `${head} ${loginPart}（不支持第三方渠道）`;
    }
    if (supportsProvider) {
      const loginPart = r.login ? `可运行 "${r.login}" 登录官方，或配置第三方渠道` : '原生登录态未确认，也可配置第三方渠道';
      return `${head} ${loginPart}`;
    }
    const fallback = r.detail || (r.login ? `在终端运行 "${r.login}" 登录` : '原生登录态未确认');
    return `${head} ${fallback}`;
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
        let providers = null;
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
        return { daemon, providers: providers ?? readOfflineProviders() };
      })()
    : Promise.resolve({ daemon: null, providers: readOfflineProviders() });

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
  if (flags.strict && report.results.some((r) => r.installed && effectiveReadiness(r) === 'unconfigured')) return 1;
  return 0;
}
