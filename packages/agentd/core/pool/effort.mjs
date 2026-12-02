import { flattenOptions } from './config.mjs';

export const isEffortOption = (o) => Boolean(o) && o.id !== 'model' && (o.category === 'thought_level' || /^(thinking|thought|effort|reasoning)/i.test(String(o.id ?? '')));

export function effortOf(configOptions) {
  const o = (configOptions ?? []).find(isEffortOption);
  if (!o) return null;
  return { id: o.id, current: o.currentValue ?? null, options: flattenOptions(o.options).map((x) => ({ value: x.value, name: x.name ?? x.value })) };
}
