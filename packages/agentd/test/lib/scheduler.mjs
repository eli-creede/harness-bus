import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, ENDPOINT_FILE } from '../../client/index.mjs';

export class Scheduler {
  constructor(client) {
    this.c = client;
  }

  async tempProject({ type = 'dsh', id = 'e', role = 'test executor' } = {}) {
    const project = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const root = mkdtempSync(join(tmpdir(), `agentd-${project}-`));
    await this.c.call('project.create', { id: project, name: project, root });
    const added = await this.c.call('project.addInstance', { project, id, type, dir: '.', role });
    const self = this;
    return {
      project,
      id,
      key: added.key,
      root,
      async dispose(via = self) {
        await via.c.call('project.remove', { project, force: true }).catch(() => {});
        try {
          rmSync(root, { recursive: true, force: true });
        } catch {
        }
      },
    };
  }

  static async open({ spawnOnDemand = true } = {}) {
    return new Scheduler(await connect({ spawnOnDemand }));
  }

  close() {
    this.c.close();
  }

  hello() {
    return this.c.call('hello');
  }

  agents() {
    return this.c.call('agents');
  }

  status(agent) {
    return this.c.call('status', { agent });
  }

  health() {
    return this.c.call('health');
  }

  receipts(limit = 20) {
    return this.c.call('receipts', { limit });
  }

  sessions(agent) {
    return this.c.call('sessions', { agent });
  }

  use(agent, sessionId) {
    return this.c.call('use', { agent, sessionId });
  }

  create(agent) {
    return this.c.call('new', { agent });
  }

  rename(agent, label, sessionId) {
    return this.c.call('rename', { agent, label, sessionId });
  }

  models(agent, sessionId) {
    return this.c.call('models', { agent, sessionId });
  }

  setModel(agent, value, configId = 'model', sessionId) {
    return this.c.call('setModel', { agent, value, configId, sessionId });
  }

  tail(agent, jobId) {
    return this.c.call('tail', { agent, jobId });
  }

  cancel(agent) {
    return this.c.call('cancel', { agent });
  }

  async run(agent, prompt, { onProgress, timeoutMs = 300_000 } = {}) {
    const started = await this.c.call('run', {
      agent,
      prompt,
      timeoutMs,
      async: true,
      subscribe: true,
    });

    const offProgress = this.c.on('progress', (ev) => {
      if (ev.jobId === started.jobId) onProgress?.(ev);
    });

    try {
      const ev = await this.c.waitFor('job.done', (e) => e.jobId === started.jobId, timeoutMs + 60_000);
      if (ev.error) throw new Error(ev.error);
      return { ...ev.result, jobId: started.jobId };
    } finally {
      offProgress();
      await this.c.call('unsubscribe', { jobId: started.jobId }).catch(() => {});
    }
  }
}

async function busyWork() {
  try {
    const c = await connect({ spawnOnDemand: false });
    try {
      const { agents } = await c.call('agents');
      const { projects } = await c.call('projects');
      return [...agents.filter((a) => a.busy).map((a) => a.name), ...projects.filter((p) => p.dispatcher?.busy).map((p) => `${p.id} dispatcher`)];
    } finally {
      c.close();
    }
  } catch {
    return [];
  }
}

export async function stopDaemon({ force = process.env.AGENTD_FORCE_STOP === '1' } = {}) {
  if (!force) {
    const until = Date.now() + (Number(process.env.AGENTD_STOP_WAIT_MS) || 180_000);
    let busy = await busyWork();
    if (busy.length) console.log(`  waiting for agentd to go idle (working on ${busy.join(', ')})…`);
    while (busy.length && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 5000));
      busy = await busyWork();
    }
    if (busy.length) throw new Error(`not stopping agentd: it is still working on ${busy.join(', ')}. Stop it yourself, or set AGENTD_FORCE_STOP=1.`);
  }
  const { execFileSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  let pid = null;
  try {
    pid = Number(JSON.parse(readFileSync(ENDPOINT_FILE, 'utf8')).pid) || null;
  } catch {
  }
  const where = pid ? `$_.ProcessId -eq ${pid}` : process.env.AGENTD_DATA_DIR ? null : '$true';
  if (where) {
    try {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*agentd.mjs*' -and (${where}) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
        ],
        { stdio: 'ignore', timeout: 20_000 },
      );
    } catch {
    }
  }
  await new Promise((r) => setTimeout(r, 800));
}

export function check(label, ok, detail = '') {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) process.exitCode = 1;
  return ok;
}
