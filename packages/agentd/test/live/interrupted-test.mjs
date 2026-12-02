import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'agentd-journal-'));
process.env.AGENTD_DATA_DIR = join(dir, 'data');
process.env.AGENTD_PIPE = `\\\\.\\pipe\\agentd-interrupted-${Date.now().toString(36)}`;
const { projectDir } = await import('../../core/base/index.mjs');
const { check, Scheduler, stopDaemon } = await import('../lib/scheduler.mjs');
const J = await import('../../core/records/journal.mjs');

console.log('\n=== interrupted tasks ===\n');

const journalOf = (project) => join(projectDir(project), 'journal.jsonl');
J.journalStart({ jobId: 'j1', agent: 'p~a', project: 'p', prompt: 'first' });
J.journalStart({ jobId: 'j2', agent: 'p~b', project: 'p', prompt: 'second' });
J.journalStart({ jobId: 'j3', agent: 'p~a', project: 'p', prompt: 'third' });
J.journalEnd('j2');
appendFileSync(journalOf('p'), '{"kind":"start","jobId":"j4","age');

const lost = J.reconcileJournal();
check('only tasks without an end are reported', lost.map((j) => j.jobId).sort().join() === 'j1,j3', lost.map((j) => j.jobId).join());
check('a half-written line is ignored', !lost.some((j) => j.jobId === 'j4'));
check('the executor keeps its newest lost task', J.interruptedOf('p~a')?.jobId === 'j3' && J.interruptedOf('p~b') === null);
check('the journal is empty afterwards, so nothing is reported twice', readFileSync(journalOf('p'), 'utf8') === '' && J.reconcileJournal().length === 0);
J.clearInterrupted('p~a');
check('new work for the executor clears the notice', J.interruptedOf('p~a') === null);

mkdirSync(projectDir('ip'), { recursive: true });
writeFileSync(
  journalOf('ip'),
  [
    { kind: 'start', jobId: 'lost-1', agent: 'ip~e', project: 'ip', prompt: 'rebuild the login module' },
    { kind: 'start', jobId: 'done-1', agent: 'ip~e', project: 'ip', prompt: 'finished before' },
    { kind: 'end', jobId: 'done-1' },
  ]
    .map((r) => JSON.stringify({ ts: new Date().toISOString(), ...r }))
    .join('\n') + '\n',
);
mkdirSync(join(projectDir('ip'), 'transcripts', 'e'), { recursive: true });
writeFileSync(
  join(projectDir('ip'), 'transcripts', 'e', 'S1.jsonl'),
  JSON.stringify({ ts: new Date().toISOString(), role: 'user', jobId: 'lost-1', text: 'rebuild the login module' }) + '\n',
);
writeFileSync(
  join(projectDir('ip'), 'project.json'),
  JSON.stringify({ id: 'ip', name: 'ip', root: dir, createdAt: new Date().toISOString(), instances: [{ id: 'e', type: 'dsh', dir: '.', role: null }] }),
);
await stopDaemon();
let s = await Scheduler.open();
const receipts = async () => (await s.receipts(50)).receipts.filter((r) => r.jobId === 'lost-1' || r.jobId === 'done-1');
let rs = await receipts();
check('the daemon records the lost task as an interrupted receipt', rs.length === 1 && rs[0].status === 'interrupted' && rs[0].agent === 'ip~e', JSON.stringify(rs.map((r) => [r.jobId, r.status])));
check('the finished task is not recorded again', !rs.some((r) => r.jobId === 'done-1'));
const row = async () => (await s.c.call('instances')).instances.find((i) => i.id === 'ip~e');
check('the executor shows the notice', (await row())?.interrupted?.jobId === 'lost-1', JSON.stringify((await row())?.interrupted));

const convo = async () => (await s.c.call('transcript', { agent: 'ip~e', sessionId: 'S1' })).entries;
const err = (await convo()).filter((e) => e.role === 'error');
check('the executor conversation says the task was interrupted', err.length === 1 && err[0].interrupted === true && err[0].jobId === 'lost-1' && /中断/.test(err[0].error), JSON.stringify(err.map((e) => e.error?.slice(0, 20))));

const { pid } = await s.hello();
s.close();
process.kill(pid);
await new Promise((r) => setTimeout(r, 1500));
s = await Scheduler.open();
rs = await receipts();
check('a second restart does not record it again', rs.length === 1, String(rs.length));
check('the notice survives the restart', (await row())?.interrupted?.jobId === 'lost-1');
check('the conversation gets the message once, not on every restart', (await convo()).filter((e) => e.role === 'error').length === 1);

s.close();
await stopDaemon();
await new Promise((r) => setTimeout(r, 500));
try {
  rmSync(dir, { recursive: true, force: true });
} catch {
}
console.log(process.exitCode ? '\n=> ✗ INTERRUPTED TASKS BROKEN' : '\n=> ✓ INTERRUPTED TASKS OK');
process.exit(process.exitCode ?? 0);
