export function parseDuration(s, fallback = 300_000) {
  if (s == null || s === '') return fallback;
  if (typeof s === 'number' && Number.isFinite(s) && s > 0) return s;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/i.exec(String(s).trim());
  if (!m) return fallback;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'ms').toLowerCase();
  return Math.round(n * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit] ?? 1));
}

export function attentionLines(m) {
  const list = m?.attention ?? [];
  if (!list.length) return '';
  const icon = (s) => (s === 'error' ? '✗' : s === 'warn' ? '!' : 'i');
  return list.map((a) => `  ${icon(a.severity)} [${a.code}] ${a.text}`).join('\n');
}

export function formatMetrics(m) {
  if (!m) return '';
  const lines = [];
  if (m.outcome != null || m.stopReason != null || m.toolCalls != null) {
    lines.push(`outcome:    ${m.outcome ?? 'done'} (stopReason: ${m.stopReason ?? 'end_turn'}, toolCalls: ${m.toolCalls ?? 0})`);
  }
  lines.push(
    `model:      ${m.modelName ?? m.model ?? '(unknown)'}`,
    `duration:   ${m.durationMs ?? 0}ms${m.timeToFirstTokenMs != null ? `   first token: ${m.timeToFirstTokenMs}ms` : ''}`,
  );
  if (m.tokens) {
    const t = m.tokens;
    lines.push(
      `tokens:     in ${t.input ?? '?'} / out ${t.output ?? '?'}` +
        (t.cacheRead != null ? ` / cache-read ${t.cacheRead}` : '') +
        (t.total != null ? ` / total ${t.total}` : ''),
    );
    if (m.tokensPerSecond != null) lines.push(`tps:        ${m.tokensPerSecond} tok/s (output)`);
  } else if (m.chunks != null) {
    lines.push('tokens:     not exposed by this agent over ACP');
  }
  if (m.chunks != null) {
    lines.push(`throughput: ${m.charsPerSecond ?? 'n/a'} chars/s, ${m.chars ?? 0} chars in ${m.chunks} chunks`);
  }
  if (m.thinkingChars) lines.push(`thinking:   ${m.thinkingChars} chars of reasoning`);
  if (m.context && (m.context.used != null || m.context.size != null)) {
    lines.push(
      `context:    ${m.context.used ?? '?'} / ${m.context.size ?? '?'}` +
        (m.context.percent != null ? ` (${m.context.percent}%)` : ''),
    );
  }
  if (m.cost) lines.push(`cost:       ${m.cost.amount} ${m.cost.currency ?? ''}`.trimEnd());
  if (m.logFile) lines.push(`log:        ${m.logFile}`);
  const att = attentionLines(m);
  if (att) lines.push(`health:     ${m.health ?? 'warn'}\n${att}`);
  return lines.join('\n');
}

export function flattenOptions(opts = []) {
  return opts.flatMap((o) =>
    Array.isArray(o.options) ? flattenOptions(o.options) : [{ value: o.value, name: o.name }],
  );
}
