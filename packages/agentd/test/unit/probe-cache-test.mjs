import '../lib/isolate.mjs';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { AGENTS } = await import('../../core/env/index.mjs');
const { probeModels, probeEffort } = await import('../../core/pool/index.mjs');
const { check } = await import('../lib/scheduler.mjs');

console.log('\n=== probe cache ===\n');

const dir = mkdtempSync(join(tmpdir(), 'agentd-probe-cache-'));
const stateFile = join(dir, 'state.json');
const countFile = join(dir, 'spawns.json');
writeFileSync(countFile, JSON.stringify({ spawns: 0 }));

const setFakeState = (state) => writeFileSync(stateFile, JSON.stringify(state));
const spawnCount = () => JSON.parse(readFileSync(countFile, 'utf8')).spawns;

const fakeScript = join(dir, 'fake-acp.mjs');
writeFileSync(
  fakeScript,
  `
import { readFileSync, writeFileSync } from 'node:fs';
const countPath = ${JSON.stringify(countFile)};
const statePath = ${JSON.stringify(stateFile)};
const c = JSON.parse(readFileSync(countPath, 'utf8'));
c.spawns += 1;
writeFileSync(countPath, JSON.stringify(c));

const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += String(chunk);
  let idx;
  while ((idx = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    const st = JSON.parse(readFileSync(statePath, 'utf8'));
    if (msg.method === 'initialize') {
      reply(msg.id, { agentInfo: { name: 'fake-agy' }, agentCapabilities: {} });
    } else if (msg.method === 'session/new') {
      reply(msg.id, { sessionId: 'S-probe', configOptions: st.configOptions ?? [] });
    } else if (msg.method === 'session/set_config_option') {
      reply(msg.id, { configOptions: st.afterSetConfig ?? st.configOptions ?? [] });
    }
  }
});
`,
);

const origLaunch = AGENTS.agy.launch;
AGENTS.agy.launch = () => ({ cmd: process.execPath, args: [fakeScript], env: {}, missing: [] });

try {
  setFakeState({
    configOptions: [{ id: 'model', currentValue: 'gemini-4-neon', options: [] }],
  });
  const empty1 = await probeModels('agy');
  check('first probe returns the empty model list as-is', empty1.models.length === 0 && empty1.current === 'gemini-4-neon');
  check('first probe spawned once', spawnCount() === 1, `${spawnCount()}`);

  setFakeState({
    configOptions: [
      {
        id: 'model',
        currentValue: 'gemini-4-neon',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
          { value: 'claude-sonnet-4.6', name: 'Claude Sonnet 4.6' },
        ],
      },
      {
        id: 'reasoning_effort',
        currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'max', name: 'Max' },
        ],
      },
    ],
  });
  const recovered = await probeModels('agy');
  check('second probe without refresh re-runs and recovers all models', recovered.models.length === 3 && recovered.effort?.options?.length === 4, JSON.stringify(recovered));
  check('second probe spawned a second time', spawnCount() === 2, `${spawnCount()}`);

  const cached = await probeModels('agy');
  check('subsequent call hits cache without spawning', cached.models.length === 3 && spawnCount() === 2, `${spawnCount()}`);

  setFakeState({
    configOptions: [
      {
        id: 'model',
        currentValue: 'gemini-4-neon',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
          { value: 'claude-sonnet-4.6', name: 'Claude Sonnet 4.6' },
          { value: 'gpt-5.4', name: 'GPT 5.4' },
        ],
      },
    ],
  });
  const refreshed = await probeModels('agy', { refresh: true });
  check('refresh=true bypasses cache and picks up newly added model', refreshed.models.length === 4 && spawnCount() === 3, `${spawnCount()}`);

  setFakeState({ configOptions: [{ id: 'model', currentValue: null, options: [] }] });
  const emptyRefresh = await probeModels('agy', { refresh: true });
  check('transient empty refresh returns empty without poisoning prior non-empty cache', emptyRefresh.models.length === 0 && spawnCount() === 4);
  const stillGood = await probeModels('agy');
  check('cache still holds the last valid non-empty model list', stillGood.models.length === 4 && spawnCount() === 4);

  setFakeState({
    configOptions: [{ id: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] }],
    afterSetConfig: [{ id: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] }],
  });
  const emptyEffort = await probeEffort('agy', 'gemini-4-neon');
  check('empty effort result returns null', emptyEffort === null && spawnCount() === 5, `${spawnCount()}`);

  setFakeState({
    configOptions: [{ id: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] }],
    afterSetConfig: [
      { id: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
      {
        id: 'reasoning_effort',
        currentValue: 'medium',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ],
  });
  const recoveredEffort = await probeEffort('agy', 'gemini-4-neon');
  check('next probeEffort without refresh recovers effort levels', recoveredEffort?.options?.length === 3 && spawnCount() === 6, `${spawnCount()}`);

  const cachedEffort = await probeEffort('agy', 'gemini-4-neon');
  check('valid effort levels are cached on subsequent calls', cachedEffort?.options?.length === 3 && spawnCount() === 6, `${spawnCount()}`);

  const refreshedEffort = await probeEffort('agy', 'gemini-4-neon', { refresh: true });
  check('probeEffort refresh=true bypasses effort cache', refreshedEffort?.options?.length === 3 && spawnCount() === 7, `${spawnCount()}`);
} finally {
  AGENTS.agy.launch = origLaunch;
}

console.log(process.exitCode ? '\n=> ✗ PROBE CACHE BROKEN' : '\n=> ✓ PROBE CACHE OK');
process.exitCode = process.exitCode ?? 0;
