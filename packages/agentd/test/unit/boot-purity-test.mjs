import '../lib/isolate.mjs';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check } from '../lib/scheduler.mjs';

console.log('\n=== boot purity ===\n');

const dataDir = process.env.AGENTD_DATA_DIR;
const demoRoot = join(dataDir, 'demo-work');
const demoDir = join(dataDir, 'projects', 'demo');
mkdirSync(demoRoot, { recursive: true });
mkdirSync(demoDir, { recursive: true });
writeFileSync(
  join(demoDir, 'project.json'),
  JSON.stringify({
    id: 'demo',
    name: 'Demo',
    root: demoRoot,
    createdAt: new Date().toISOString(),
    instances: [{ id: 'worker', type: 'dsh', dir: '.', role: null }],
  }),
);
writeFileSync(
  join(demoDir, 'interrupted.json'),
  JSON.stringify({ 'demo~worker': { jobId: 'lost-0', agent: 'demo~worker', project: 'demo', prompt: 'prev' } }),
);
writeFileSync(
  join(demoDir, 'tasks.json'),
  JSON.stringify({
    t1: {
      id: 't1',
      agent: 'demo~worker',
      hash: 'h1',
      closed: false,
      createdAt: Date.now(),
      attempts: [{ jobId: 'j1', agent: 'demo~worker', outcome: 'failed', at: Date.now() }],
    },
  }),
);

const exitBefore = process.listenerCount('exit');

const base = await import('../../core/base/index.mjs');
await import('../../core/env/index.mjs');
await import('../../core/providers/index.mjs');
const poolMod = await import('../../core/pool/index.mjs');
await import('../../core/specs/index.mjs');
const records = await import('../../core/records/index.mjs');
const projects = await import('../../core/projects/index.mjs');
const dispatchers = await import('../../daemon/dispatchers.mjs');
const agentd = await import('../../daemon/agentd.mjs');

check('importing core + daemon triggers zero CONFIG disk reads', base.isConfigLoaded() === false, String(base.isConfigLoaded()));
check('importing core + daemon registers zero process exit hooks', process.listenerCount('exit') === exitBefore, `before=${exitBefore} after=${process.listenerCount('exit')}`);
check('importing core/projects does not implicitly populate pool', poolMod.pool.size === 0, String(poolMod.pool.size));
check('importing core/projects does not implicitly load project records', projects.listProjects().length === 0, String(projects.listProjects().length));
check('importing daemon/agentd does not auto-boot server or endpoint file', typeof agentd.boot === 'function' && !existsSync(base.ENDPOINT_FILE));

projects.initProjects();
check('explicit initProjects hydrates projects and pool instances', projects.listProjects().length === 1 && poolMod.pool.has('demo~worker'));
projects.initProjects();
check('initProjects is idempotent on repeat calls', projects.listProjects().length === 1 && poolMod.pool.size === 1);

const worker = poolMod.pool.get('demo~worker');
check('agent is not wired before initDispatchers', typeof worker.onRunStart !== 'function');
dispatchers.initDispatchers();
check('explicit initDispatchers wires pool agents', typeof worker.onRunStart === 'function');

records.initRecords();
check('initRecords hydrates interrupted state from disk', records.interruptedOf('demo~worker')?.jobId === 'lost-0');

const store = await import('../../core/pool/support/index.mjs');
const { appendLog, flushLogs } = await import('../../core/pool/acp/log-writer.mjs');
check('still zero exit listeners before first dirty write or log append', process.listenerCount('exit') === exitBefore);

store.noteSession('demo~worker', 's1', { label: 'L1' });
const afterStore = process.listenerCount('exit');
store.noteSession('demo~worker', 's1', { label: 'L2' });
check('store registers its exit hook lazily once on first dirty write', afterStore === exitBefore + 1 && process.listenerCount('exit') === afterStore);
store.flushStore();

const logFile = join(demoDir, 'runs', 'test.log');
mkdirSync(join(demoDir, 'runs'), { recursive: true });
appendLog(logFile, 'hello\n');
const afterLog = process.listenerCount('exit');
appendLog(logFile, 'world\n');
check('log-writer registers its exit hook lazily once on first append', afterLog === afterStore + 1 && process.listenerCount('exit') === afterLog);
flushLogs(logFile);

console.log(process.exitCode ? '\n=> ✗ BOOT PURITY BROKEN' : '\n=> ✓ BOOT PURITY OK');
process.exit(process.exitCode ?? 0);
