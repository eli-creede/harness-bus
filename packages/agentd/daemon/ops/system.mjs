import { AGENTS } from '../../core/env/index.mjs';
import { getAgent, pool } from '../../core/pool/index.mjs';
import { computeMetrics, readAudits, readReceipts } from '../../core/records/index.mjs';
import { dispatchers } from '../dispatchers.mjs';
import { EPOCH, RING_MAX, eventsSince, subscribe, unsubscribe } from '../events.mjs';

export function systemOps(ctx) {
  return {
    hello: () => ({
      protocol: ctx.protocol,
      epoch: EPOCH,
      pid: process.pid,
      startedAt: ctx.startedAt,
      agents: [...pool.keys()],
      types: Object.keys(AGENTS),
    }),

    'events.since': ({ afterId, limit } = {}) => eventsSince(afterId, Math.min(Number(limit) || 500, RING_MAX)),

    receipts: ({ limit, project } = {}) => ({ receipts: readReceipts(Math.min(Number(limit) || 50, 500), project ?? null) }),

    audits: ({ limit, project } = {}) => ({ audits: readAudits(Math.min(Number(limit) || 50, 500), project ?? null) }),

    metrics: ({ windowSec } = {}) =>
      computeMetrics({
        windowSec,
        queues: [...pool.values()].map((a) => ({ agent: a.name, inflight: a.inflight ?? 0, waiting: a.waitingJobs?.().length ?? 0 })),
      }),

    health: () => ({
      agents: [...pool.keys()].map((name) => getAgent(name).status()),
    }),

    subscribe: ({ jobId }, sock) => {
      if (jobId) subscribe(sock, jobId);
      return { subscribed: jobId ?? null };
    },

    unsubscribe: ({ jobId }, sock) => {
      if (jobId) unsubscribe(sock, jobId);
      return { subscribed: null };
    },

    'daemon.shutdown': () => {
      const busy = [
        ...[...pool.values()].filter((a) => a.busy || a.inflight > 0).map((a) => a.name),
        ...[...dispatchers].filter(([, d]) => d.busy || d.queue.length).map(([key]) => `${key} dispatcher`),
      ];
      if (busy.length) throw new Error(`not stopping: still working on ${busy.join(', ')}`);
      setTimeout(() => void ctx.shutdown(0), 200);
      return { stopping: true, pid: process.pid };
    },
  };
}
