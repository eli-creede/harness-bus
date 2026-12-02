import { CONFIG } from '../env/index.mjs';

export const pool = new Map();

export const maxProcesses = () => Number(process.env.AGENTD_MAX_PROCESSES) || Number(CONFIG?.limits?.maxProcesses) || 12;

const startChains = new Map();

export function withStartLock(key, fn) {
  const prev = startChains.get(key) ?? Promise.resolve();
  const next = prev.then(fn);
  startChains.set(key, next.catch(() => {}));
  return next;
}

export function aliveCount(filter = () => true) {
  let n = 0;
  for (const a of pool.values()) if (a.child && filter(a)) n += 1;
  return n;
}

export function assertProcessLimit() {
  const limit = maxProcesses();
  if (aliveCount() >= limit) {
    throw new Error(
      `process limit reached (${limit} agent processes are running); stop an idle instance or raise limits.maxProcesses`,
    );
  }
}

export function getAgent(name) {
  if (!name) throw new Error('an executor is required (<project>~<id>); there is no default one');
  const agent = pool.get(name);
  if (!agent) throw new Error(`unknown agent "${name}"; available: ${[...pool.keys()].join(', ') || '(no executors yet: create a project and an executor first)'}`);
  return agent;
}
