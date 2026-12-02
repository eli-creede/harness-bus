import '../lib/isolate.mjs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { GLOBAL_DIR, PROJECTS_DIR } = await import('../../core/base/index.mjs');
const { AGENTS } = await import('../../core/env/index.mjs');
const { pool, probeModels } = await import('../../core/pool/index.mjs');
const { getTemplate, listTemplates, removeTemplate, saveTemplate } = await import('../../core/prompts/index.mjs');
const { saveProvider, providerForDispatcher } = await import('../../core/providers/index.mjs');
const { addInstance, clearSeatReservation, createProject, ensureInside, provisionSeat, removeProject, updateInstance } = await import('../../core/projects/index.mjs');
const { scopeArgs } = await import('../../daemon/guard.mjs');
const { systemOps } = await import('../../daemon/ops/system.mjs');
const { check } = await import('../lib/scheduler.mjs');

console.log('\n=== audit fixes ===\n');

const tmp = mkdtempSync(join(tmpdir(), 'agentd-audit-fixes-'));
const projRoot = join(tmp, 'workspace');
mkdirSync(projRoot, { recursive: true });

try {
  createProject({ id: 'fixproj', name: 'Fix Project', root: projRoot });
  addInstance('fixproj', { id: 'coder', type: 'codex', dir: '.', role: 'backend' });

  // H1: health must not block behind a serialized PromptQueue task
  const agent = pool.get('fixproj~coder');
  let releaseQueue;
  const blocker = new Promise((r) => (releaseQueue = r));
  const hold = agent.serialized(() => blocker);
  await new Promise((r) => setTimeout(r, 10));
  const sys = systemOps({ protocol: 3, startedAt: 'now', idleInstanceMs: 1000, shutdown: async () => {} });
  const t0 = Date.now();
  const healthRes = await Promise.resolve(sys.health());
  const healthMs = Date.now() - t0;
  releaseQueue();
  await hold;
  check('H1: health returns immediately while PromptQueue is busy', healthMs < 500 && healthRes.agents.some((a) => a.agent === 'fixproj~coder'), `${healthMs}ms`);

  // H2: fail-closed dispatcher allowlist blocks newly added / dispatcher-admin ops and scopes `start`
  const mustBlock = ['dispatcher.addModel', 'dispatcher.removeModel', 'dispatcher.restart', 'dispatcher.prompt', 'start', 'future.unknownOp'];
  const blockedAll = mustBlock.every((op) => {
    try {
      scopeArgs(op, { caller: 'dispatcher', project: 'fixproj', agent: 'coder' });
      return false;
    } catch {
      return true;
    }
  });
  check('H2: fail-closed guard blocks dispatcher admin/mutation/unknown ops', blockedAll);

  let startCrossBlocked = false;
  try {
    scopeArgs('start', { caller: 'user', project: 'fixproj', agent: 'other~coder' });
  } catch (err) {
    startCrossBlocked = /outside project/.test(err.message);
  }
  check('H2: start is project-scoped in AGENT_ARG_OPS', startCrossBlocked);

  // H3: seat-resolver respects template and clears stale fields on auto- seat reuse
  const seat1 = await provisionSeat({ cli: 'dsh', project: 'fixproj', model: 'm-custom', effort: 'high', role: 'custom role' });
  clearSeatReservation(seat1.agentKey);
  const seat2 = await provisionSeat({ cli: 'dsh', project: 'fixproj' });
  clearSeatReservation(seat2.agentKey);
  const reusedAgent = pool.get(seat2.agentKey);
  check(
    'H3: reusing auto- seat without overrides clears stale model, effort and role',
    seat2.agentKey === seat1.agentKey && seat2.seatUpdated === true && reusedAgent.preferModel === null && reusedAgent.preferEffort === null && reusedAgent.role === null,
    JSON.stringify({ key1: seat1.agentKey, key2: seat2.agentKey, model: reusedAgent.preferModel, effort: reusedAgent.preferEffort, role: reusedAgent.role }),
  );

  // H4: dispatcher provider config lives inside data/projects/<project>/ and is removed with the project
  saveProvider({ id: 'test-gw', name: 'Test GW', apiKey: 'sk-test-00000000000000000000', endpoints: { openai: 'https://api.example.test/v1' }, models: ['m1'] });
  providerForDispatcher({ project: 'fixproj', choice: { id: 'test-gw', model: 'm1' }, env: {} });
  const leakedDispatcherDir = join(PROJECTS_DIR, 'dispatcher-fixproj');
  check('H4: providerForDispatcher writes inside project folder with zero orphan dispatcher-* dir', !existsSync(leakedDispatcherDir));

  // H4: ephemeral probe instances do not create orphan data/projects/probe-* directories
  const origLaunch = AGENTS.agy.launch;
  AGENTS.agy.launch = () => ({ cmd: process.execPath, args: ['-e', 'process.exit(1)'], env: {}, missing: [] });
  try {
    await probeModels('agy', { refresh: true }).catch(() => {});
  } finally {
    AGENTS.agy.launch = origLaunch;
  }
  const probeDirs = existsSync(PROJECTS_DIR) ? readdirSync(PROJECTS_DIR).filter((d) => d.startsWith('probe-')) : [];
  check('H4: ephemeral probes create zero data/projects/probe-* directories', probeDirs.length === 0, probeDirs.join(','));

  // M8: rejected updateInstance({ dir }) creates no directory; clearing role clears in-memory agent.role
  const phantomDir = join(projRoot, 'should-not-exist');
  let dirRejected = false;
  try {
    await updateInstance('fixproj', 'coder', { dir: 'should-not-exist' });
  } catch {
    dirRejected = true;
  }
  check('M8: rejected updateInstance({ dir }) does not create directory on disk', dirRejected && !existsSync(phantomDir));

  await updateInstance('fixproj', 'coder', { role: '' });
  check('M8: clearing role updates in-memory agent.role to null', pool.get('fixproj~coder').role === null);

  // P1-2: user templates persist strictly inside AGENTD_DATA_DIR without mutating built-in contexts/templates
  const builtInDir = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), 'contexts', 'templates');
  const builtInTesterFile = join(builtInDir, 'tester.md');
  const builtInTesterBefore = readFileSync(builtInTesterFile, 'utf8');
  saveTemplate({ id: 'p1-custom', name: 'P1 Custom', prompt: 'custom rules' });
  const userTplDir = join(GLOBAL_DIR, 'templates');
  check(
    'P1-2: saving custom template writes only into AGENTD_DATA_DIR and never touches contexts/templates',
    existsSync(join(userTplDir, 'p1-custom.md')) && !existsSync(join(builtInDir, 'p1-custom.md')) && getTemplate('p1-custom')?.prompt === 'custom rules',
  );
  saveTemplate({ id: 'tester', name: 'Overridden Tester', prompt: 'overridden tester rules' });
  check(
    'P1-2: overriding built-in template overlays in DATA_DIR while built-in file stays untouched',
    getTemplate('tester')?.prompt === 'overridden tester rules' && readFileSync(builtInTesterFile, 'utf8') === builtInTesterBefore,
  );
  removeTemplate('tester');
  check(
    'P1-2: deleting built-in template tombstones in DATA_DIR without deleting built-in source file',
    getTemplate('tester') === null && !listTemplates().some((t) => t.id === 'tester') && existsSync(builtInTesterFile) && readFileSync(builtInTesterFile, 'utf8') === builtInTesterBefore,
  );
  saveTemplate({ id: 'tester', name: 'Restored Tester', prompt: 'restored rules' });
  check('P1-2: re-saving a deleted built-in template clears its tombstone', getTemplate('tester')?.prompt === 'restored rules' && listTemplates().some((t) => t.id === 'tester'));
  removeTemplate('p1-custom');
  check('P1-2: deleting custom template removes its file from DATA_DIR', !existsSync(join(userTplDir, 'p1-custom.md')) && getTemplate('p1-custom') === null);

  // P1-3: ensureInside validates ancestor symlinks before mkdirSync so no directory is created outside root
  const outsideDir = join(tmp, 'outside-target');
  mkdirSync(outsideDir, { recursive: true });
  const escapeLink = join(projRoot, 'escape-link');
  symlinkSync(outsideDir, escapeLink, process.platform === 'win32' ? 'junction' : 'dir');
  const escapedNested = join(outsideDir, 'must-not-be-created');
  let symlinkBlocked = false;
  try {
    ensureInside(projRoot, 'escape-link/must-not-be-created');
  } catch (err) {
    symlinkBlocked = /resolves outside/.test(err.message);
  }
  check('P1-3: ensureInside rejects symlink escape before mkdirSync creates any directory outside root', symlinkBlocked && !existsSync(escapedNested));

  await removeProject('fixproj', { force: true });
  check('H4: removeProject cleans up entire project folder with zero orphans', !existsSync(join(PROJECTS_DIR, 'fixproj')) && !existsSync(leakedDispatcherDir));
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
  }
}

console.log(process.exitCode ? '\n=> ✗ AUDIT FIXES BROKEN' : '\n=> ✓ AUDIT FIXES OK');
process.exit(process.exitCode ?? 0);
