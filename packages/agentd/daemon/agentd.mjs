import { CONFIG, ENDPOINT_FILE, PIPE_NAME, PORT, PROTOCOL, isMainModule, loadConfig } from '../core/base/index.mjs';
import { pool, seedContexts } from '../core/pool/index.mjs';
import * as projects from '../core/projects/index.mjs';
import { initRecords, pruneAllRunLogs, readReceipts, recordInterruptedJobs } from '../core/records/index.mjs';
import * as specs from '../core/specs/index.mjs';
import { dispatchers, initDispatchers } from './dispatchers.mjs';
import { allocEvent, publish } from './events.mjs';
import { scopeArgs } from './guard.mjs';
import { startLifecycle } from './lifecycle.mjs';
import { buildOps } from './ops/index.mjs';
import { interruptReports, resumeReports } from './reports.mjs';
import { startServer } from './server.mjs';

const log = (...a) => process.stderr.write(`[agentd] ${a.join(' ')}\n`);

export function boot() {
  const cfg = loadConfig();
  const idleMs = Number(process.env.AGENTD_IDLE_MIN || 30) * 60_000;
  const idleInstanceMs = Number(process.env.AGENTD_INSTANCE_IDLE_MIN || cfg?.limits?.idleMinutes || CONFIG?.limits?.idleMinutes || 15) * 60_000;
  const startedAt = new Date().toISOString();

  const pruned = pruneAllRunLogs();
  if (pruned) log(`removed ${pruned} run logs older than 14 days`);

  initRecords();
  projects.setSpecMcpResolver((entry) => ({ ...entry, command: specs.corePython() }));
  projects.initProjects();

  // Tasks the last daemon never finished: record them now, announce them once the socket is up.
  const lostJobs = recordInterruptedJobs();
  interruptReports(lostJobs);

  initDispatchers();

  let lifecycle;
  const ops = buildOps({ protocol: PROTOCOL, startedAt, idleInstanceMs, shutdown: (code) => lifecycle.shutdown(code) });

  const { stats } = startServer({
    ops,
    scopeArgs,
    pipe: PIPE_NAME,
    port: PORT,
    endpointFile: ENDPOINT_FILE,
    info: { protocol: PROTOCOL, startedAt },
    onListening: (endpoint) => {
      seedContexts(readReceipts(500));
      for (const j of lostJobs) publish(allocEvent('job.interrupted', { ...j }));
      if (lostJobs.length) log(`interrupted by the last shutdown: ${lostJobs.map((j) => `${j.agent}/${j.jobId}`).join(', ')}`);
      log(`listening on ${endpoint} (pid ${process.pid})`);
      if (specs.isSetUp()) specs.ensureRunning().then((url) => log(`SpecLock Core at ${url}`), (err) => log(`SpecLock Core did not start: ${err.message}`));
      resumeReports();
      log(`executors: ${[...pool.keys()].join(', ') || '(none yet: nothing works until a project has one)'}`);
    },
    log,
  });

  process.on('exit', () => specs.stop());
  lifecycle = startLifecycle({ endpointFile: ENDPOINT_FILE, socketPath: PORT ? null : PIPE_NAME, pool, dispatchers, sweepIdle: projects.sweepIdle, stats, idleMs, idleInstanceMs, log });
  return { stats, lifecycle };
}

if (isMainModule(import.meta.url)) boot();
