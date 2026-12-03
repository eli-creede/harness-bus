import { providerOps } from './providers.mjs';
import { runOps } from './run.mjs';
import { systemOps } from './system.mjs';
import { threadOps } from './threads.mjs';

export function buildOps(ctx) {
  const ops = {};
  for (const part of [threadOps(ctx), runOps(ctx), providerOps(ctx), systemOps(ctx)]) {
    for (const [name, fn] of Object.entries(part)) {
      if (name in ops) throw new Error(`operation "${name}" is defined twice`);
      ops[name] = fn;
    }
  }
  return ops;
}
