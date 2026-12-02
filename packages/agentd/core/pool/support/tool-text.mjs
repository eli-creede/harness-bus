const clip = (s, n) => (s.length > n ? `${s.slice(0, n)} …` : s);

export function inputText(raw, max = 1500) {
  if (raw == null) return null;
  if (typeof raw === 'string') return raw.trim() ? clip(raw, max) : null;
  if (typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === 0) return null;
  try {
    return clip(JSON.stringify(raw, null, 2), max);
  } catch {
    return null;
  }
}

export function outputText(update, max = 3000) {
  const parts = [];
  for (const c of Array.isArray(update?.content) ? update.content : []) {
    if (c?.type === 'diff') parts.push(`edit ${c.path ?? ''}${typeof c.newText === 'string' ? `\n${clip(c.newText, 600)}` : ''}`.trim());
    else if (c?.content?.text ?? c?.text) parts.push(c?.content?.text ?? c?.text);
  }
  if (parts.length) return clip(parts.join('\n'), max);
  const raw = update?.rawOutput;
  if (raw && typeof raw === 'object' && typeof raw.output === 'string' && raw.output.trim()) return clip(raw.output, max);
  const text = inputText(raw, max);
  if (text) return text;
  const exit = update?._meta?.terminal_exit;
  if (exit) return `exit code ${exit.exit_code ?? '?'}${exit.signal ? `, signal ${exit.signal}` : ''}`;
  return null;
}
