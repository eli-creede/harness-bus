import { maybeCompact } from '../compaction.mjs';
import { CANCEL_GRACE_MS, CONFIG, IDLE_RUN_MS, log } from '../config.mjs';
import { mcpServersOf } from '../mcp.mjs';
import { modelName, runMetrics } from '../metrics.mjs';
import { getProvider, providerForSpawn } from '../providers.mjs';
import { MAX_PROCESSES, START_ATTEMPTS, aliveCount, withStartLock } from '../registry.mjs';
import { entry, noteSession, saved } from '../store.mjs';
import { StopHealth } from './health.mjs';
import { PromptQueue } from './prompt-queue.mjs';
import { RulesChannel } from './rules-channel.mjs';
import { RunTracker } from './run-tracker.mjs';
import { RunLog, refusedRun } from './runs.mjs';
import { Sessions } from './sessions.mjs';
import { AcpTransport } from './transport.mjs';
import { executeTurn, waitUntilQuiet } from './turn-runner.mjs';

export class AcpClient {
  constructor(name, spec) {
    this.name = name;
    this.spec = spec;
    this.type = spec.type ?? name;
    this.project = spec.project ?? null;
    this.shortId = spec.shortId ?? name;
    this.role = spec.role ?? CONFIG?.roles?.[spec.type ?? name] ?? null;
    this.onSession = spec.onSession ?? null;
    this.compactAt = spec.compactAt ?? null;
    this.onCompact = null;
    this._compacting = false;
    this.lastActive = Date.now();
    this.stopping = false;
    this._shuttingDown = false;
    this._lastDriverUsageAt = 0;

    this.transport = new AcpTransport({
      name,
      onNotification: (m) => this._onNotification(m),
      onClose: (e) => this._onClose(e),
      onPermission: (p) => this.tracker.onPermission(p),
    });

    this.initPromise = null;
    this.spawnCount = 0;

    this.line = new PromptQueue({
      touch: () => (this.lastActive = Date.now()),
      switcher: {
        current: () => this.sessionId,
        use: async (id) => {
          await this._init();
          return this.sessions.attach(id);
        },
      },
    });
    this.agentInfo = null;
    this.capabilities = null;

    this.sessions = new Sessions({
      agent: this,
      request: (method, params, opts) => this._request(method, params, opts),
      init: () => this._init(),
      enqueue: (fn, meta) => this._enqueue(fn, meta),
      rulesMeta: () => this.rulesChannel.meta(),
    });

    this.runs = new RunLog({ name });
    this.tracker = new RunTracker({
      name,
      getRun: () => this.run,
      getContextSize: () => this.configuredContextSize(),
      isCompacting: () => this._compacting,
      onAutoCompact: (info) => this.onCompact?.(info),
    });

    this.onExit = null;
    this.health = new StopHealth();
    this.onForcedStop = null;
    this.onRunStart = null;
    this.rulesChannel = new RulesChannel({ type: this.type, name, spec });
  }

  get rules() {
    return this.rulesChannel.text;
  }

  get primed() {
    return this.rulesChannel.primed;
  }

  _inj() {
    return this.rulesChannel.injection();
  }

  _viaRules() {
    return this.rulesChannel.via();
  }

  _meta() {
    return this.rulesChannel.meta();
  }

  _withRules(text) {
    return this.rulesChannel.withRules(text, this.sessionId);
  }

  _spawn() {
    if (this.child) return;
    if (aliveCount() >= MAX_PROCESSES) {
      throw new Error(
        `process limit reached (${MAX_PROCESSES} agent processes are running); stop an idle instance or raise limits.maxProcesses`,
      );
    }
    this.spawnCount += 1;
    log(`[${this.name}] spawning (spawn #${this.spawnCount})`);

    const l = this.spec.launch();
    if (l.missing?.length) {
      throw new Error(`${this.type} is not installed: ${l.missing.join(', ')} not found. Run the preflight (npm run preflight) to see what is missing and where it looks.`);
    }
    const inj = this._inj();
    const driver = this.spec.driver;
    let env = {
      ...process.env,
      ...l.env,
      ...(this.spec.env ?? {}),
      ...(this.spec.envFn?.() ?? {}),
      ...(driver.spawnEnv?.({ cwd: this.spec.defaultCwd, mcpServers: mcpServersOf(this.spec), model: this.preferModel }) ?? {}),
      ...inj.env,
      // Marks managed child processes so global Harness Bus MCP enforces delegation depth/cycle guards.
      HARNESS_BUS_MANAGED_AGENT: this.name,
    };
    const choice = typeof this.spec.provider === 'function' ? this.spec.provider() : this.spec.provider;
    let extraArgs = [];
    if (choice) {
      const prov = providerForSpawn({ driver, name: this.name, choice, env });
      env = { ...env, ...prov.env };
      extraArgs = prov.args;
      if (prov.model) this.preferModel = prov.model;
    }
    this.spawnedEnv = env;
    this.transport.spawn({ cmd: l.cmd, args: [...l.args, ...inj.args, ...extraArgs], env });
  }

  get child() {
    return this.transport.child;
  }
  get stderrTail() {
    return this.transport.stderrTail;
  }
  get lastError() {
    return this.transport.lastError;
  }
  set lastError(v) {
    this.transport.lastError = v;
  }

  _onClose({ code, replaced }) {
    if (replaced) {
      this.stopping = false;
      return;
    }
    const wasRunning = Boolean(this.run);
    this.initPromise = null;
    this.sessions.forgetProcess();
    if (this.stopping) {
      this.stopping = false;
      return;
    }
    try {
      this.onExit?.({ agent: this.name, code, wasRunning, spawns: this.spawnCount });
    } catch {
    }
  }

  _onNotification(msg) {
    if (msg.method !== 'session/update') return;
    const u = msg.params?.update;
    if (!u) return;
    if (u.sessionUpdate === 'config_option_update' && Array.isArray(u.configOptions)) this.configOptions = u.configOptions;
    this.tracker.onUpdate(u, msg.params?.sessionId ?? null);
    if ((u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') && Date.now() - this._lastDriverUsageAt >= 2000) {
      this._lastDriverUsageAt = Date.now();
      this._syncDriverUsage();
    }
  }

  _syncDriverUsage() {
    if (!this.sessionId || !this.spec.driver?.sessionUsage) return;
    const usage = this.spec.driver.sessionUsage({ sessionId: this.sessionId, env: this.spawnedEnv });
    if (!usage?.used) return;
    this.tracker.onUpdate({ sessionUpdate: 'usage_update', used: usage.used, size: usage.size ?? null }, this.sessionId);
    if (Number(usage.compactions) > 0) {
      const e = entry(this.name, this.sessionId);
      if ((e.compactions ?? 0) < usage.compactions) {
        noteSession(this.name, this.sessionId, { compactions: usage.compactions, compactedAt: e.compactedAt ?? Date.now() });
      }
    }
  }

  _write(obj) {
    this.transport.write(obj);
  }

  _request(method, params, { timeoutMs = 300_000, idleMs = null } = {}) {
    return this.transport.request(method, params, { timeoutMs, idleMs, quiet: this.tracker, forceStop: (reason) => this._forceStop(reason) });
  }

  _forceStop(reason) {
    if (!this.child) return false;
    log(`[${this.name}] stopping the process: ${reason}`);
    this.initPromise = null;
    this.sessions.forgetProcess();
    this.transport.abandon(() => {
      const err = new Error(`${this.name} process was stopped`);
      err.forced = true;
      if (this.run?.cancelRequested) err.kind = 'cancelled';
      return err;
    });
    this.health.note(Date.now());
    try {
      this.onForcedStop?.({ agent: this.name, reason, forcedStops: this.health.count, unstable: this.unstable });
    } catch {
    }
    return true;
  }

  get unstable() {
    return this.health.unstable;
  }

  recover() {
    this.health.recover();
    return { agent: this.name, unstable: false };
  }

  _enqueue(task, meta) {
    return this.line.enqueue(task, meta);
  }

  get run() {
    return this.runs.run;
  }
  get jobs() {
    return this.runs.jobs;
  }
  get durationHistory() {
    return this.runs.durationHistory;
  }

  get quietMs() {
    const q = this.tracker.quiet();
    return q.waitingOnTool ? q.forMs : 0;
  }
  get openTools() {
    return this.tracker.openTools;
  }
  get lastUsage() {
    return this.tracker.lastUsage;
  }

  configuredContextSize() {
    const choice = typeof this.spec.provider === 'function' ? this.spec.provider() : this.spec.provider;
    if (!choice?.id) return null;
    try {
      const p = getProvider(choice.id);
      const model = choice.model || p.models?.[0];
      const n = model ? Number(p.contexts?.[model]) : NaN;
      return Number.isFinite(n) && n >= 1000 ? n : null;
    } catch {
      return null;
    }
  }

  get inflight() {
    return this.line.inflight;
  }
  get queuedJobs() {
    return this.line.queuedJobs;
  }
  get cancelledJobs() {
    return this.line.cancelledJobs;
  }
  get earlyCancel() {
    return this.line.earlyCancel;
  }

  get sessionId() {
    return this.sessions.sessionId;
  }
  set sessionId(v) {
    this.sessions.sessionId = v;
  }
  get cwd() {
    return this.sessions.cwd;
  }
  set cwd(v) {
    this.sessions.cwd = v;
  }
  get preferSession() {
    return this.sessions.preferSession;
  }
  set preferSession(v) {
    this.sessions.preferSession = v;
  }
  get preferModel() {
    return this.sessions.preferModel;
  }
  set preferModel(v) {
    this.sessions.preferModel = v;
  }
  get modelDirty() {
    return this.sessions.modelDirty;
  }
  set modelDirty(v) {
    this.sessions.modelDirty = v;
  }
  get configOptions() {
    return this.sessions.configOptions;
  }
  set configOptions(v) {
    this.sessions.configOptions = v;
  }
  get models() {
    return this.sessions.models;
  }
  get live() {
    return this.sessions.live;
  }

  currentModel() {
    return this.sessions.currentModel();
  }
  chooseEffort(value) {
    return this.sessions.chooseEffort(value);
  }
  get preferEffort() {
    return this.sessions.preferEffort;
  }
  chooseModel(value) {
    return this.sessions.chooseModel(value);
  }
  ensureReady(cwd) {
    return this.sessions.ensureReady(cwd);
  }
  setConfigOption(configId, value, sessionId) {
    return this.sessions.setConfigOption(configId, value, sessionId);
  }
  describeModels(sessionId) {
    return this.sessions.describeModels(sessionId);
  }
  useSession(sessionId, cwd) {
    return this.sessions.useSession(sessionId, cwd);
  }
  newSession(cwd) {
    return this.sessions.newSession(cwd);
  }
  listSessions(opts) {
    return this.sessions.list(opts);
  }
  deleteSession(sessionId) {
    return this.sessions.remove(sessionId);
  }
  renameSession(sessionId, label) {
    return this.sessions.rename(sessionId, label);
  }

  serialized(fn) {
    return this._enqueue(fn);
  }

  async _init() {
    if (this.child && this.initPromise) return this.initPromise;
    // Serialize starts per CLI type to prevent concurrent startup races (observed in mcode).
    this.initPromise = withStartLock(this.type, async () => {
      let lastErr;
      for (let attempt = 1; attempt <= START_ATTEMPTS; attempt += 1) {
        try {
          this._spawn();
          const init = await this._request('initialize', {
            protocolVersion: 1,
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
          });
          this.agentInfo = init?.agentInfo ?? null;
          this.capabilities = init?.agentCapabilities ?? null;
          return this.capabilities;
        } catch (err) {
          lastErr = err;
          if (!/ACP exited/.test(err.message) || attempt === START_ATTEMPTS) break;
          log(`[${this.name}] died while starting (attempt ${attempt}/${START_ATTEMPTS}); retrying`);
          await new Promise((r) => setTimeout(r, attempt * 1500));
        }
      }
      const tail = (this.stderrTail ?? []).join(' | ');
      throw new Error(`${this.name} could not start: ${lastErr.message}${tail ? ` (${tail})` : ''}`);
    }).catch((err) => {
      this.initPromise = null;
      this.lastError = err.message;
      throw err;
    });
    return this.initPromise;
  }

  prompt(text, opts = {}) {
    return this.startPrompt(text, opts).done;
  }

  _maybeCompact() {
    return maybeCompact(this);
  }

  setProgressSink(fn) {
    this.tracker.sink = fn;
  }

  startPrompt(text, { timeoutMs = IDLE_RUN_MS, cwd, reset, sessionId, callDepth = 1, callChain = null, meta = null, display = null } = {}) {
    const jobId = `${this.name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const { done, ahead } = this.line.submit(
      jobId,
      display ?? text,
      () => executeTurn(this, jobId, text, { timeoutMs, cwd, reset, sessionId, callDepth, callChain, meta, display }),
      () => refusedRun(jobId, 'cancelled', 'cancelled before it started', { health: 'warn', text: 'the run was cancelled before it started', neverStarted: true }),
      { session: reset ? { kind: 'other' } : sessionId ? { kind: 'use', id: sessionId } : null },
    );
    return { jobId, done, ahead };
  }

  _untilQuiet(run, idleMs) {
    return waitUntilQuiet(this, run, idleMs);
  }

  _beginRun(jobId, opts = {}) {
    const run = this.runs.begin(jobId, {
      sessionId: this.sessionId,
      model: this.currentModel(),
      callDepth: opts.callDepth ?? 1,
      callChain: opts.callChain ?? null,
    });
    this.tracker.lastProgressAt = 0;
    return run;
  }

  _finishRun(run) {
    return this.runs.finish(run, (r) => this._metrics(r));
  }

  _metrics(run) {
    return runMetrics(this, run);
  }

  _modelName(value) {
    return modelName(this, value);
  }

  tail(jobId) {
    return this.runs.tail(jobId, (r) => this._metrics(r));
  }

  status() {
    const lastRun = [...this.jobs.values()].pop();
    const lastAttention = lastRun ? this._metrics(lastRun).attention : [];
    return {
      agent: this.name,
      type: this.type,
      label: this.spec.label,
      alive: Boolean(this.child),
      sessionId: this.sessionId,
      sessionLabel: this.sessionId ? (saved(this.name, this.sessionId)?.label ?? null) : null,
      model: this.currentModel(),
      modelName: this._modelName(this.currentModel()),
      cwd: this.cwd,
      defaultCwd: this.spec.defaultCwd ?? null,
      spawns: this.spawnCount,
      liveSessions: [...this.live],
      pid: this.child?.pid ?? null,
      agentInfo: this.agentInfo,
      lastError: this.lastError,
      unstable: this.unstable,
      forcedStops: this.health.count,
      rules: this.rules ? { via: this._viaRules(), file: this._inj().file } : null,
      lastJobId: lastRun?.jobId ?? null,
      attention: lastAttention,
      health: lastAttention.some((a) => a.severity === 'error')
        ? 'error'
        : lastAttention.some((a) => a.severity === 'warn')
          ? 'warn'
          : 'ok',
    };
  }

  cancel(jobId = null) {
    if (jobId) {
      if (this.line.cancelWaiting(jobId)) return { cancelled: true, jobId, queued: true };
      if (this.run?.jobId !== jobId) return { cancelled: false, jobId, reason: 'not running: it is over, or unknown' };
    }
    if (!this.sessionId) return { cancelled: false, reason: 'no active session' };
    this._write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
    const run = this.run;
    if (run) {
      run.cancelRequested = true;
      const t = setTimeout(() => {
        if (this.run === run) this._forceStop(`no answer ${CANCEL_GRACE_MS / 1000}s after the cancel`);
      }, CANCEL_GRACE_MS);
      t.unref?.();
    }
    return { cancelled: true, sessionId: this.sessionId };
  }

  promote(jobId) {
    const r = this.line.promote(jobId);
    return r.promoted ? { promoted: true, jobId, position: r.position } : { promoted: false, jobId, reason: r.reason };
  }

  waitingJobs() {
    return this.line.waiting();
  }

  clearQueue() {
    return { agent: this.name, cleared: this.line.clearWaiting() };
  }

  get busy() {
    return Boolean(this.run);
  }

  get inUse() {
    return this.busy || this.waitingJobs().length > 0;
  }

  currentSessionLabel() {
    const id = this.sessionId ?? this.preferSession;
    return id ? (saved(this.name, id)?.label ?? null) : null;
  }

  async shutdown({ clearQueue = false } = {}) {
    if (clearQueue) this.line.clearWaiting();
    if (!this.child) return;
    this.stopping = true;
    this._shuttingDown = true;
    if (this.run) this.run.cancelRequested = true;
    // Reset process pointers immediately so a concurrent restart never reuses stale session state.
    this.initPromise = null;
    this.sessions.forgetProcess();
    try {
      await this.transport.stop();
    } finally {
      this.stopping = false;
      this._shuttingDown = false;
    }
  }
}
