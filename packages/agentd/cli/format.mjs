const AUTH_HINT_RE = /\b(401|unauthorized|unauthenticated|not logged in|login required|auth(?:entication)? (?:failed|required)|invalid api key|missing api key|credential)\b|未登录|认证失败|登录失效/i;

function isWideCodePoint(cp) {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  );
}

export function displayWidth(str) {
  let w = 0;
  for (const ch of String(str ?? '')) {
    w += isWideCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
  }
  return w;
}

export function padDisplay(str, targetWidth) {
  const s = String(str ?? '');
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = isWideCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
    if (w + cw > targetWidth) {
      if (targetWidth >= 1 && w < targetWidth) {
        out += '…';
        w += 1;
      } else if (out.length > 0) {
        const last = [...out].pop();
        const lw = isWideCodePoint(last.codePointAt(0) ?? 0) ? 2 : 1;
        out = out.slice(0, -last.length) + '…';
        w = w - lw + 1;
      }
      break;
    }
    out += ch;
    w += cw;
  }
  return out + ' '.repeat(Math.max(0, targetWidth - w));
}

export function formatDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '-';
  if (n < 1000) return `${Math.round(n)}ms`;
  const s = n / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${m}m${rem}s`;
}

export function authFixHint(cli, errMessage) {
  if (!AUTH_HINT_RE.test(String(errMessage ?? ''))) return null;
  const target = cli || '该工具';
  return `提示：${target} 可能尚未登录或凭证已失效。请在终端运行对应官方登录命令完成授权，或运行 "hbus ui" / "hbus provider add" 配置第三方兼容渠道。`;
}

export function formatList({ clis = [], roles = [], workspaces = [], providers = [] }) {
  const lines = [];
  lines.push('=== Harness Bus 可用能力 ===');
  lines.push(`原生工具: ${clis.length ? clis.join(', ') : '(无)'}`);
  if (providers.length) {
    lines.push(`第三方渠道: ${providers.map((p) => `${p.id}(${(p.types ?? []).join('/')})`).join(', ')}`);
  }
  lines.push('');
  lines.push('推荐角色 (--role):');
  for (const r of roles) {
    const cliTag = r.type ? ` [默认 ${r.type}]` : '';
    const srcTag = r.source && r.source !== 'builtin' ? ` (${r.source})` : '';
    lines.push(`  - ${r.id.padEnd(12)} ${r.name}${cliTag}${srcTag}: ${r.role || ''}`.trimEnd());
  }
  lines.push('');
  const threads = workspaces.flatMap((w) => w.threads ?? []);
  if (!threads.length) {
    lines.push('当前目录活跃工作线: (暂无，派活时传 --topic <主题名> 自动创建)');
  } else {
    lines.push(`工作线 (${threads.length}):`);
    for (const t of threads) {
      const state = t.busy ? `running(${t.activity?.phase ?? 'busy'})` : t.waiting ? `queued(${t.waiting})` : t.alive ? 'idle' : 'saved';
      const label = t.topic ? `${t.topic}` : `(临时 ${t.id})`;
      const roleStr = t.role ? ` role=${t.role}` : '';
      const modelStr = t.model ? ` model=${t.model}` : '';
      lines.push(`  - [${state}] ${label} | ${t.type}${modelStr}${roleStr} | key=${t.key}`);
    }
  }
  return lines.join('\n');
}

export function formatPs({ workspaces = [] }) {
  const all = workspaces.flatMap((w) =>
    (w.threads ?? []).map((t) => ({
      ws: w.label || w.id,
      thread: t,
    })),
  );
  const running = all.filter((x) => x.thread.busy || x.thread.waiting > 0);
  const lines = [];
  lines.push(`Harness Bus 状态: ${running.length} 个运行/排队中 / 共 ${all.length} 条工作线`);
  if (!all.length) {
    lines.push('  (当前无活跃或已登记工作线)');
    return lines.join('\n');
  }
  lines.push('');
  lines.push('STATE        WORKSPACE          TOPIC/ID             CLI       PHASE      ELAPSED  IDLE     LAST TOOL');
  for (const { ws, thread: t } of all) {
    const state = t.busy ? 'RUNNING' : t.waiting > 0 ? `QUEUED(${t.waiting})` : t.alive ? 'IDLE' : 'SAVED';
    const name = t.topic || t.id;
    const phase = t.busy ? (t.activity?.phase ?? 'running') : t.unstable ? 'unstable' : '-';
    const elapsed = t.busy ? formatDuration(t.activity?.elapsedMs) : '-';
    const idle = t.busy ? formatDuration(t.activity?.idleMs) : '-';
    const tool = t.busy ? (t.activity?.openToolSummary || t.activity?.tool || '-') : (t.lastError ? `ERR: ${t.lastError.slice(0, 32)}` : '-');
    lines.push(
      `${padDisplay(state, 12)} ${padDisplay(ws, 18)} ${padDisplay(name, 20)} ${padDisplay(t.type, 9)} ${padDisplay(phase, 10)} ${padDisplay(elapsed, 8)} ${padDisplay(idle, 8)} ${String(tool).slice(0, 48)}`,
    );
  }
  return lines.join('\n');
}

export function formatRunResult(res) {
  const lines = [];
  const head = `[${res.cli ?? 'agent'}${res.topic ? ` / ${res.topic}` : ''}] job=${res.jobId} thread=${res.thread}`;
  if (res.async || res.timedOut) {
    const why = res.timedOut ? '已超出同步等待时限，任务仍在后台继续运行' : '任务已在后台异步启动';
    lines.push(`${head} — ${why}`);
    if (res.tail) {
      lines.push(`当前阶段: ${res.tail.phase ?? 'starting'} | 已用时 ${formatDuration(res.tail.elapsedMs)} | 工具调用 ${res.tail.toolCalls ?? 0} 次`);
      if (res.tail.openToolSummary) lines.push(`进行中工具: ${res.tail.openToolSummary}`);
    }
    lines.push(`后续收结果: hbus wait ${res.jobId}  或查看轨迹: hbus tail ${res.jobId} --mode tools`);
    return lines.join('\n');
  }
  const dur = formatDuration(res.metrics?.durationMs ?? res.metrics?.totalMs);
  const tools = res.metrics?.toolCalls ?? 0;
  lines.push(`${head} — 完成 (${dur}, ${tools} 次工具调用)`);
  const body = res.reply?.text ?? res.text ?? '';
  if (body) {
    lines.push('');
    lines.push(body);
  }
  if ((res.reply?.omitted ?? 0) > 0 && res.reply?.file) {
    lines.push(`\n(回复已自动头尾裁剪，完整内容保存在: ${res.reply.file})`);
  }
  return lines.join('\n');
}

export function formatFanoutResult(res) {
  const lines = [];
  lines.push(
    `=== 并行扇出汇总 (${formatDuration(res.totalMs)}) — 完成 ${res.succeeded} · 运行中 ${res.running} · 失败 ${res.failed} ===`,
  );
  for (const r of res.results ?? []) {
    const tag = `${r.cli ?? r.target?.cli ?? 'auto'}${r.role ? `/${r.role}` : ''}${r.topic ? `/${r.topic}` : ''}`;
    lines.push('');
    if (!r.ok) {
      lines.push(`--- [${tag}] 失败 ---`);
      lines.push(r.error || 'unknown error');
      const hint = authFixHint(r.cli ?? r.target?.cli, r.error);
      if (hint) lines.push(hint);
      continue;
    }
    if (r.timedOut || r.async) {
      lines.push(`--- [${tag}] 仍在后台运行 (job=${r.jobId}) ---`);
      lines.push(`查看进度: hbus tail ${r.jobId} --mode tools | 等待完成: hbus wait ${r.jobId}`);
      continue;
    }
    const dur = formatDuration(r.metrics?.durationMs);
    lines.push(`--- [${tag}] 完成 (${dur}, ${r.metrics?.toolCalls ?? 0} 次工具, job=${r.jobId}) ---`);
    lines.push(r.reply?.text ?? r.text ?? '(无输出)');
  }
  return lines.join('\n');
}

export function formatTail(snap, mode = 'summary') {
  if (!snap) return '未找到对应任务或工作线运行记录。';
  const lines = [];
  const state = snap.running ? `运行中(${snap.phase ?? 'busy'})` : `已结束(${snap.outcome ?? snap.metrics?.outcome ?? 'done'})`;
  lines.push(`job=${snap.jobId} thread=${snap.thread} 状态=${state} 用时=${formatDuration(snap.elapsedMs)} 静默=${formatDuration(snap.idleMs)} 工具=${snap.toolCalls ?? 0}次`);
  if (snap.openToolSummary) lines.push(`进行中工具: ${snap.openToolSummary} (已持续 ${formatDuration(snap.openToolMs)})`);
  if (snap.recentTools?.length) {
    lines.push('最近工具轨迹:');
    for (const t of snap.recentTools.slice(-12)) {
      const st = t.status ?? 'ok';
      const title = t.title || t.kind || t.id;
      lines.push(`  - [${st}] ${title}`);
    }
  }
  if (snap.error) lines.push(`错误: ${snap.error}`);
  if (mode !== 'tools') {
    const body = snap.preview ?? snap.reply?.text ?? snap.text ?? '';
    if (body) {
      lines.push('');
      lines.push(body);
    }
  }
  return lines.join('\n');
}

export function formatModels({ cli, catalog, effort = null, providers = [] }) {
  const lines = [];
  lines.push(`=== ${cli} 可用模型 ===`);
  if (catalog?.default) lines.push(`默认模型: ${catalog.default}`);
  const list = catalog?.models ?? [];
  if (!list.length) {
    lines.push('原生模型: (未探测到，可加 --refresh 重新探测，或确认该 CLI 已登录)');
  } else {
    lines.push(`原生模型 (${list.length}):`);
    for (const m of list) {
      const def = m.value === catalog.default ? ' [默认]' : '';
      const label = m.name && m.name !== m.value ? ` (${m.name})` : '';
      lines.push(`  - ${m.value}${label}${def}`);
    }
  }
  const eff = effort ?? catalog?.effort ?? null;
  if (eff?.options?.length) {
    const opts = eff.options.map((o) => (o.value === eff.current ? `${o.value}[当前]` : o.value)).join(', ');
    lines.push(`推理强度 (--effort): ${opts}`);
  }
  const matching = (providers ?? []).filter((p) => Array.isArray(p.types) && p.types.includes(cli));
  if (matching.length) {
    lines.push('');
    lines.push(`适配 ${cli} 的第三方渠道 (${matching.length}):`);
    for (const p of matching) {
      lines.push(`  - --provider ${p.id} (${p.name || p.id}): ${(p.models ?? []).join(', ') || '(未配置模型)'}`);
    }
  }
  return lines.join('\n');
}
