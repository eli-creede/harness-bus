import { join } from 'node:path';
import { CONFIG, DATA_DIR } from '../core/base/index.mjs';
import { pool, seedContexts } from '../core/pool/index.mjs';
import * as projects from '../core/projects/index.mjs';
import { pruneAllRunLogs, readReceipts, recordInterruptedJobs } from '../core/records/index.mjs';
import * as specs from '../core/specs/index.mjs';
import { dispatchers } from './dispatchers.mjs';
import { allocEvent, publish } from './events.mjs';
import { scopeArgs } from './guard.mjs';
import { startLifecycle } from './lifecycle.mjs';
import { buildOps } from './ops/index.mjs';
import { interruptReports, resumeReports } from './reports.mjs';
import { startServer } from './server.mjs';

const PIPE_NAME = process.env.AGENTD_PIPE || '\\\\.\\pipe\\pi-agentd';
const PORT = process.env.AGENTD_PORT ? Number(process.env.AGENTD_PORT) : null;
const ENDPOINT_FILE = join(DATA_DIR, 'agentd.endpoint.json');
const IDLE_MS = Number(process.env.AGENTD_IDLE_MIN || 30) * 60_000;
const PROTOCOL = 3;
const IDLE_INSTANCE_MS = Number(process.env.AGENTD_INSTANCE_IDLE_MIN || CONFIG?.limits?.idleMinutes || 15) * 60_000;

const log = (...a) => process.stderr.write(`[agentd] ${a.join(' ')}\n`);
const startedAt = new Date().toISOString();

const pruned = pruneAllRunLogs();
if (pruned) log(`removed ${pruned} run logs older than 14 days`);

// Tasks the last daemon never finished: record them now, announce them once the socket is up.
const lostJobs = recordInterruptedJobs();
interruptReports(lostJobs); // a task sent without waiting is reported to its dispatcher as interrupted

let lifecycle;
const OPS = buildOps({ protocol: PROTOCOL, startedAt, idleInstanceMs: IDLE_INSTANCE_MS, shutdown: (code) => lifecycle.shutdown(code) });

const { stats } = startServer({
  ops: OPS,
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

projects.setSpecMcpResolver((entry) => ({ ...entry, command: specs.corePython() }));
process.on('exit', () => specs.stop());
lifecycle = startLifecycle({ endpointFile: ENDPOINT_FILE, pool, dispatchers, sweepIdle: projects.sweepIdle, stats, idleMs: IDLE_MS, idleInstanceMs: IDLE_INSTANCE_MS, log });
