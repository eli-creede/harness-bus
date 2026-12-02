import { attentionLines, flattenOptions, formatMetrics, parseDuration } from "../client/index.mjs";

export { attentionLines, parseDuration };
export const fullMetrics = formatMetrics;
export const flatten = flattenOptions;

export function metricsLine(m: any): string {
	if (!m) return "";
	const bits: string[] = [];
	if (m.modelName || m.model) bits.push(`${m.modelName ?? m.model}`);
	bits.push(`${(m.durationMs / 1000).toFixed(1)}s`);
	if (m.timeToFirstTokenMs != null) bits.push(`ttft ${(m.timeToFirstTokenMs / 1000).toFixed(1)}s`);
	if (m.tokens) bits.push(`out ${m.tokens.output ?? "?"} tok`);
	if (m.tokensPerSecond != null) bits.push(`${m.tokensPerSecond} tok/s`);
	if (m.chars) bits.push(`${m.chars} chars`);
	if (m.context?.percent != null) bits.push(`ctx ${m.context.percent}%`);
	if (m.cost?.amount) bits.push(`$${Number(m.cost.amount).toFixed(4)}`);
	return bits.join(" · ");
}
