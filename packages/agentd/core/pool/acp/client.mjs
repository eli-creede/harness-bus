/**
 * AcpClient: one resident ACP child per agent. It starts and stops the process, turns a prompt into a run, and puts
 * together the parts that do the rest: the wire (transport), the line prompts wait in (prompt-queue), what a run is
 * made of (run-tracker, runs), the session and model it is on (sessions), the rules it follows (rules-channel) and
 * how often it had to be killed (health).
 */

import { appendEntry } from '../../records/index.mjs';
import { COMPACT_PROMPT, maybeCompact } from '../compaction.mjs';
import { CANCEL_GRACE_MS, CONFIG, IDLE_RUN_MS, MAX_RUN_MS, log } from '../config.mjs';
import { mcpServersOf } from '../mcp.mjs';
import { getProvider, providerForSpawn } from '../providers.mjs';
import { modelName, runMetrics } from '../metrics.mjs';
import { MAX_PROCESSES, START_ATTEMPTS, aliveCount, withStartLock } from '../registry.mjs';
import { entry, noteSession, saved } from '../store.mjs';
import { StopHealth } from './health.mjs';
import { PromptQueue } from './prompt-queue.mjs';
import { RulesChannel } from './rules-channel.mjs';
import { RunTracker } from './run-tracker.mjs';
import { RunLog, refusedRun } from './runs.mjs';
import { Sessions } from './sessions.mjs';
import { AcpTransport } from './transport.mjs';

/** How many times a turn that stopped halfway is asked to go on, per run. */
const MAX_NUDGES = 2;
const NUDGE = {
  no_final: '【系统提示】你的上一轮停在了中途，没有给出结果。任务还没做完就继续做下去；已经做完，请直接给出报告（第一句话先说结果）。',
  tool_as_text:
    '【系统提示】你上一条回复把工具调用写成了普通文字（出现了 <｜DSML｜、<function=…> 或 <parameter=…> 这样的标记），这样不会真正执行。请直接发起真正的工具调用，文字保持简短，接着做刚才没做完的事。',
};
const NET_CONTINUE =
  '【系统提示】刚才流式连接发生了一次网络闪断。你之前的进度和工具修改都在，请不要重复已经完成的步骤，直接接着刚才中断的位置继续完成并给出结果。';
/** How many times a transient upstream disconnect is auto-continued per run. */
const MAX_NET_RETRIES = 2;
const BUSY_CONFLICT_RE =
  /already in[- ]flight|another (?:turn|prompt|request)|still (?:running|in progress)|agent[_ ]busy|turn\.agent_busy|\bbusy\b|正在进行|进行中/i;
const TRANSIENT_NET_RE =
  /\b(?:ECONNRESET|ECONNABORTED|ETIMEDOUT|ESOCKETTIMEDOUT|EPIPE|EAI_AGAIN|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|ERR_STREAM_PREMATURE_CLOSE|socket hang up|fetch failed|network error|connection reset|connection closed|other side closed|premature close|broken pipe|Transport channel closed|overloaded_error)\b|\bupstream error:\s*(?:terminated|fetch failed|network|socket|timeout|connection|reset|closed|50[0234]|52[0-4]|429|overloaded)\b|\bmodel call failed:[\s\S]*?(?:terminated|fetch failed|ECONN\w+|ETIMEDOUT|UND_ERR_\w+|socket|network|reset|closed|premature|50[0234]|52[0-4]|overloaded|timeout)\b|\b(?:502|503|504)\s+(?:Bad Gateway|Service Unavailable|Gateway Time-?out)\b|\bTypeError:\s*terminated\b|\bstream ended without (?:stop_reason|finish_reason|any message events)\b/i;

export class AcpClient {
  constructor(name, spec) {
    /** Instance id: `<project>~<id>`. */
    this.name = name;
    this.spec = spec;
    /** Which CLI this instance runs: mcode, dsh or pi. */
    this.type = spec.type ?? name;
    /** Project this instance belongs to. */
    this.project = spec.project ?? null;
    /** Name inside its project. The pool key is `<project>~<shortId>`. */
    this.shortId = spec.shortId ?? name;
    /** What this instance is for. The dispatcher's LLM reads it when choosing. */
    this.role = spec.role ?? CONFIG?.roles?.[spec.type ?? name] ?? null;
    this.onSession = spec.onSession ?? null;
    /** Compact the conversation once it holds this many tokens (null: never). Checked when a run ends. */
    this.compactAt = spec.compactAt ?? null;
    this.onCompact = null;
    this._compacting = false;
    /** Last time work was queued or finished, for idle recycling. */
    this.lastActive = Date.now();
    /** Set while we stop the process on purpose, so it is not reported as a crash. */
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
      // how the line moves the executor to a conversation itself (when it moves a task up): inside its own turn, so not through the line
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

    /** Which session it is on, which model and options it has (see sessions.mjs). */
    this.sessions = new Sessions({
      agent: this,
      request: (method, params, opts) => this._request(method, params, opts),
      init: () => this._init(),
      enqueue: (fn, meta) => this._enqueue(fn, meta),
      rulesMeta: () => this.rulesChannel.meta(),
    });

    // -- streaming / metrics --
    /** The runs: the one going on, the last thirty, how long they took. */
    this.runs = new RunLog({ name });
    this.tracker = new RunTracker({
      name,
      getRun: () => this.run,
      getContextSize: () => this.configuredContextSize(),
      isCompacting: () => this._compacting,
      onAutoCompact: (info) => this.onCompact?.(info),
    });

    /** Called when the agent process exits unexpectedly. */
    this.onExit = null;
    /** How often this process had to be killed because it ignored a cancel; drives the `unstable` flag. */
    this.health = new StopHealth();
    /** Called when a process is killed for ignoring a cancel. */
    this.onForcedStop = null;
    /** Called when a prompt really starts, after any that were ahead of it. */
    this.onRunStart = null;
    /** The rules this agent must follow, given to it through its CLI's own channel. */
    this.rulesChannel = new RulesChannel({ type: this.type, name, spec });
  }

  // The rules, under the names the rest of the daemon and the tests use.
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

  // -- process ------------------------------------------------------------

  _spawn() {
    if (this.child) return;
    if (aliveCount() >= MAX_PROCESSES) {
      throw new Error(
        `process limit reached (${MAX_PROCESSES} agent processes are running); stop an idle instance or raise limits.maxProcesses`,
      );
    }
    this.spawnCount += 1;
    log(`[${this.name}] spawning (spawn #${this.spawnCount})`);

    // How to start it comes from its driver and from what is installed now, so a manifest written since the daemon
    // started applies. A CLI that is not installed says so, instead of starting node on a path that is not there.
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
      // driver-specific startup env (pi: adapter base cwd & MCP servers; codex: target model via CODEX_CONFIG)
      ...(driver.spawnEnv?.({ cwd: this.spec.defaultCwd, mcpServers: mcpServersOf(this.spec), model: this.preferModel }) ?? {}),
      ...inj.env,
      // Identify this process as an agentd-managed executor so a globally mounted Harness Bus MCP server can enforce
      // delegation depth and cycle guards (hiding delegation tools completely when maxDepth === 1).
      HARNESS_BUS_MANAGED_AGENT: this.name,
    };
    // Another endpoint and key for this executor, when it was given one (a function, so a change applies at the next start).
    const choice = typeof this.spec.provider === 'function' ? this.spec.provider() : this.spec.provider;
    let extraArgs = [];
    if (choice) {
      const prov = providerForSpawn({ driver, name: this.name, choice, env });
      env = { ...env, ...prov.env };
      extraArgs = prov.args;
      // the model that provider needs (when a provider is chosen, its model supersedes any native CLI model)
      if (prov.model) this.preferModel = prov.model;
    }
    this.spawnedEnv = env;
    this.transport.spawn({ cmd: l.cmd, args: [...l.args, ...inj.args, ...extraArgs], env });
  }

  // The wire's state, under the names the rest of the daemon and the tests use.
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

  /** The process ended by itself (or was replaced by a newer one). */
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
      /* listener errors must not break the pool */
    }
  }

  /** Something the agent announced: the updates of a run, and a change of the options of the session. */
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

  /** Pull context usage from the driver's session sidecar when the CLI does not emit `usage_update` over ACP. */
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

  /**
   * Kill the process for good, because it ignored a cancel. State is reset here rather than in `close`, so a task
   * that arrives before the old process has finished dying starts a clean one.
   */
  _forceStop(reason) {
    if (!this.child) return false;
    log(`[${this.name}] stopping the process: ${reason}`);
    this.initPromise = null;
    this.sessions.forgetProcess();
    this.transport.abandon(() => {
      const err = new Error(`${this.name} process was stopped`);
      err.forced = true;
      if (this.run?.cancelRequested) err.kind = 'cancelled'; // a person asked it to stop and it did not
      return err;
    });
    const now = Date.now();
    this.health.note(now);
    try {
      this.onForcedStop?.({ agent: this.name, reason, forcedStops: this.health.count, unstable: this.unstable });
    } catch {
      /* listener errors must not break the pool */
    }
    return true;
  }

  /** Killed too often lately: it gets no more work until `recover()`. */
  get unstable() {
    return this.health.unstable;
  }

  /** A person looked at it: forget the recent kills. */
  recover() {
    this.health.recover();
    return { agent: this.name, unstable: false };
  }

  _enqueue(task, meta) {
    return this.line.enqueue(task, meta);
  }

  // The run record, under the names the rest of the daemon and the tests use.
  get run() {
    return this.runs.run;
  }
  get jobs() {
    return this.runs.jobs;
  }
  get durationHistory() {
    return this.runs.durationHistory;
  }

  /** How long the agent has said nothing while a tool call is open (0 when none is). */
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

  /** Context window size explicitly configured on this executor's custom provider for the active model, or null. */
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

  // The line's state, under the names the rest of the daemon and the tests use.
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

  // The session state, under the names the rest of the daemon and the tests use.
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

  // -- sessions and models: sessions.mjs does the work -----------------------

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

  /**
   * Run a session-management operation in the same order as prompts.
   * Front-end calls can arrive concurrently, so anything that reads or mutates the
   * active session must serialize behind an in-flight prompt.
   */
  serialized(fn) {
    return this._enqueue(fn);
  }

  /**
   * Re-apply the model a session was last given.
   *
   * `mcode` stores the choice in its own session state, but `dsh` resets to the
   * default after a process restart (verified), so we keep our own copy and push
   * it back on resume.
   */
  // -- lifecycle ----------------------------------------------------------

  /**
   * Spawn + initialize once.
   *
   * Starts of the same CLI type are serialized (two mcode processes starting at the same
   * moment were seen to kill each other), and a process that dies while starting is retried
   * with a short backoff. The final error carries the tail of the child's stderr.
   */
  async _init() {
    if (this.child && this.initPromise) return this.initPromise;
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

  /**
   * The instance's model was changed in its settings. That is a deliberate choice, so it replaces
   * what the current session had: applied now when the process is idle, else before the next prompt.
   */
  /**
   * Attach to an existing session. If it is already live in this process we just
   * retarget the pointer; otherwise resume it from disk.
   */
  /** Blocking convenience wrapper. Returns the finished run payload. */
  prompt(text, opts = {}) {
    return this.startPrompt(text, opts).done;
  }

  /** Past the configured size, ask the CLI to compact (between runs only). */
  _maybeCompact() {
    return maybeCompact(this);
  }

  /** Front ends register one sink; it receives (jobId, progressPayload). */
  setProgressSink(fn) {
    this.tracker.sink = fn;
  }

  /**
   * Start a prompt and return `{ jobId, done }` immediately, so the caller can
   * report the job id before the run finishes (async / streaming mode).
   */
  startPrompt(text, { timeoutMs = IDLE_RUN_MS, cwd, reset, sessionId, callDepth = 1, callChain = null, meta = null, display = null } = {}) {
    const jobId = `${this.name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const { done, ahead } = this.line.submit(
      jobId,
      display ?? text,
      () => this._runPrompt(jobId, text, { timeoutMs, cwd, reset, sessionId, callDepth, callChain, meta, display }),
      // Cancelled while it waited: it never reaches the CLI.
      () => refusedRun(jobId, 'cancelled', 'cancelled before it started', { health: 'warn', text: 'the run was cancelled before it started', neverStarted: true }),
      // which conversation it names (it attaches to it itself), or that it makes a new one: the line needs to know to move it up
      { session: reset ? { kind: 'other' } : sessionId ? { kind: 'use', id: sessionId } : null },
    );
    return { jobId, done, ahead };
  }

  /** Its turn has come: refuse it when the process is unstable or shutting down, else run it and record how it went. */
  async _runPrompt(jobId, text, opts) {
    if (this._shuttingDown) {
      throw refusedRun(jobId, 'cancelled', 'cancelled before it started', {
        health: 'warn',
        text: 'the run was cancelled while stopping the process',
        neverStarted: true,
      });
    }
    if (this.unstable) {
      const message =
        `${this.name} is marked unstable: its process had to be killed ${this.health.count} times in the last ${this.health.windowMinutes} min. ` +
        'It gets no more tasks until a person has looked at it and recovered it.';
      throw refusedRun(jobId, 'unstable', message, { health: 'error', text: message });
    }
    const run = this._beginRun(jobId, opts);
    try {
      this.onRunStart?.({ jobId });
      await this._getReady(run, opts);
      const res = await this._sendPrompt(run, text, opts);
      return this._complete(run, text, res, opts.meta);
    } catch (err) {
      throw this._fail(run, err, opts.meta);
    }
  }

  /** The process up, on the right session (the one asked for, a fresh one, or the remembered one), with its model. */
  async _getReady(run, { sessionId, reset, cwd }) {
    if (sessionId && sessionId !== this.sessionId) {
      await this._init();
      await this.sessions.attach(sessionId, cwd);
    } else if (reset) {
      this.sessionId = null;
      this.preferSession = null;
    }
    await this.ensureReady(cwd);
    if (this.modelDirty) {
      await this.sessions.applyPreferredModel();
      this.modelDirty = false;
    }
    this.tracker.streamedText = '';
    this.tracker.lastKind = null;
    this.tracker.textMark = 0;
    run.sessionId = this.sessionId;
    run.model = this.currentModel();
    // Spawning is expected here; only a restart after this point is abnormal.
    run.spawnsAtStart = this.spawnCount;
  }

  /** Restart a wedged or disconnected child process in-place and reattach to `sessionId` so an active run can continue. */
  async _restartProcessForRecovery(sessionId, cwd) {
    if (this.child) {
      this.stopping = true;
      this.initPromise = null;
      this.sessions.forgetProcess();
      await this.transport.stop();
    } else {
      this.initPromise = null;
      this.sessions.forgetProcess();
    }
    this.preferSession = sessionId;
    await this._init();
    await this.sessions.attach(sessionId, cwd || this.cwd || this.spec.defaultCwd);
    if (this.modelDirty) {
      await this.sessions.applyPreferredModel();
      this.modelDirty = false;
    }
  }

  /** Send one `session/prompt`, retrying if the CLI has not finished releasing the previous turn's lock yet, and restarting once if wedged. */
  async _promptTurn(promptText, timeoutMs, run = this.run) {
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await this._request(
          'session/prompt',
          { sessionId: this.sessionId, prompt: [{ type: 'text', text: this._withRules(promptText) }] },
          { timeoutMs: MAX_RUN_MS, idleMs: timeoutMs },
        );
      } catch (err) {
        lastErr = err;
        if (!this.child || err.forced || err.kind === 'timeout' || !BUSY_CONFLICT_RE.test(err.message)) throw err;
        if (attempt === 3) {
          // If the resident CLI (e.g. Kimi after a silent stall) never released its internal turn lock, restart the child
          // process once and reattach to the exact same session on disk instead of leaving the session permanently deadlocked.
          const sid = this.sessionId ?? run?.sessionId;
          if (sid && !run?.lockRecovered && !run?.cancelRequested) {
            if (run) run.lockRecovered = true;
            log(`[${this.name}] session lock stayed wedged (${err.message}); restarting process and reattaching ${sid}`);
            await this._restartProcessForRecovery(sid, this.cwd);
            return await this._request(
              'session/prompt',
              { sessionId: this.sessionId, prompt: [{ type: 'text', text: this._withRules(promptText) }] },
              { timeoutMs: MAX_RUN_MS, idleMs: timeoutMs },
            );
          }
          throw err;
        }
        const waitMs = Math.min(1200 * 2 ** attempt, Math.max(60, Math.floor(timeoutMs / 4)));
        log(`[${this.name}] session still releasing lock (${err.message}); retrying in ${waitMs}ms (${attempt + 1}/3)`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    throw lastErr;
  }

  /** Run one prompt turn, auto-continuing up to `MAX_NET_RETRIES` times with exponential backoff on transient stream/network drops. */
  async _promptWithRecovery(run, promptText, { timeoutMs, meta }) {
    let currentPrompt = promptText;
    for (;;) {
      try {
        return await this._promptTurn(currentPrompt, timeoutMs, run);
      } catch (err) {
        const retries = run.netRetries ?? 0;
        const diedMidStream = !this.child && /\bACP exited\b/i.test(err.message) && (run.toolCalls > 0 || run.text.length > 0 || run.thoughtChars > 0);
        const canRecover =
          retries < MAX_NET_RETRIES &&
          this.run === run &&
          !run.cancelRequested &&
          !this._shuttingDown &&
          !err.forced &&
          err.kind !== 'timeout' &&
          (TRANSIENT_NET_RE.test(err.message) || diedMidStream);
        if (!canRecover) throw err;
        run.netRetries = retries + 1;
        run.netRetried = true;
        const baseWait = retries === 0 ? 2000 : 5000;
        const waitMs = Math.min(baseWait, Math.max(60, Math.floor(timeoutMs / 5)));
        log(`[${this.name}] transient stream drop (${err.message}); continuing (${run.netRetries}/${MAX_NET_RETRIES}) after ${waitMs}ms`);
        this.tracker.flushPieces(run);
        this.tracker.closeOpenTools(run, err.message);
        await new Promise((r) => setTimeout(r, waitMs));
        if (this.run !== run || run.cancelRequested || this._shuttingDown) throw err;
        if (!this.child) {
          const sid = this.sessionId ?? run.sessionId;
          if (!sid) throw err;
          await this._restartProcessForRecovery(sid, this.cwd);
        }
        appendEntry(this.name, this.sessionId, {
          role: 'user',
          jobId: run.jobId,
          ...meta,
          text: `（网络闪断自动续接 ${run.netRetries}/${MAX_NET_RETRIES}）流连接短暂中断，正在接着刚才的进度继续…`,
          model: run.model,
        });
        this.tracker.lastKind = null;
        this.tracker.textMark = this.tracker.streamedText.length;
        currentPrompt = NET_CONTINUE;
      }
    }
  }

  /** Write what was asked into the transcript, give it to the CLI and wait for the end of the turn. */
  async _sendPrompt(run, text, { timeoutMs, meta, display }) {
    run.promptSent = true;
    appendEntry(this.name, this.sessionId, {
      role: 'user',
      jobId: run.jobId,
      ...meta,
      text: display ?? text,
      model: run.model,
    });
    let res = await this._promptWithRecovery(run, text, { timeoutMs, meta });
    // An answer without a stop reason is not "the turn ended": some CLIs (seen with opencode) answer while the model is still
    // calling tools. Wait until it has gone quiet before calling the run over, so the reply is what it finally said.
    if (!res?.stopReason) await this._untilQuiet(run, timeoutMs);
    if (!this.tracker.streamedText.trim() && this.spec.driver?.turnError) {
      const cliErr = this.spec.driver.turnError({ sessionId: this.sessionId, env: this.spawnedEnv, sinceMs: run.startedAt });
      if (cliErr) {
        const err = new Error(cliErr);
        err.source = 'cli';
        throw err;
      }
    }
    // A turn that ended on a thought or a tool result, or on a tool call written out as text, is not finished: cheap models do
    // this halfway through a task (they answer with nothing, or with the call as text). Ask it to go on, a couple of times.
    // not for a command (a compaction ends without saying anything, and that is right)
    const nudgeable = text !== COMPACT_PROMPT[this.type] && !String(text).trim().startsWith('/');
    for (let n = 0; n < MAX_NUDGES; n += 1) {
      const why = nudgeable && this.child && this.run === run && !run.cancelRequested && res?.stopReason !== 'cancelled' ? this.tracker.unfinished() : null;
      if (!why) break;
      // Wait briefly for late tool updates and the CLI's internal turn lock to settle before sending a follow-up prompt.
      const settleDeadline = Date.now() + (res?.stopReason ? 250 : Math.min(3000, Math.max(100, Math.floor(timeoutMs / 2))));
      while (this.openTools.size > 0 && this.child && this.run === run && !run.cancelRequested && Date.now() < settleDeadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      this.openTools.clear();
      const settleMs = Number(process.env.AGENTD_NUDGE_SETTLE_MS ?? Math.min(600, Math.max(20, Math.floor(timeoutMs / 30))));
      if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
      if (!this.child || this.run !== run || run.cancelRequested) break;
      const whyAfterSettle = this.tracker.unfinished();
      if (!whyAfterSettle) break;
      run.nudges = n + 1;
      log(`[${this.name}] the turn ended without a result (${whyAfterSettle}); asking it to go on (${n + 1}/${MAX_NUDGES})`);
      appendEntry(this.name, this.sessionId, { role: 'user', jobId: run.jobId, ...meta, text: `（自动提醒）${NUDGE[whyAfterSettle].replace(/^【系统提示】/, '')}`, model: run.model });
      this.tracker.lastKind = null;
      this.tracker.textMark = this.tracker.streamedText.length;
      try {
        res = await this._promptWithRecovery(run, NUDGE[whyAfterSettle], { timeoutMs, meta });
      } catch (err) {
        if (BUSY_CONFLICT_RE.test(err.message) && (run.toolCalls > 0 || run.text.length > 0 || run.thoughtChars > 0)) {
          log(`[${this.name}] session stayed busy on nudge (${err.message}); preserving partial work`);
          break;
        }
        throw err;
      }
      if (!res?.stopReason) await this._untilQuiet(run, timeoutMs);
    }
    run.unfinished = nudgeable && this.child && this.run === run && res?.stopReason !== 'cancelled' ? this.tracker.unfinished() : null;
    return res;
  }

  /** After an answer with no stop reason: wait while the agent is still active (updates keep coming, or a tool call is open). */
  async _untilQuiet(run, idleMs) {
    const QUIET_MS = 20_000;
    const started = Date.now();
    while (this.child && this.run === run && !run.cancelRequested && Date.now() - started < MAX_RUN_MS) {
      const q = this.tracker.quiet();
      if (q.forMs >= (q.waitingOnTool ? idleMs : QUIET_MS)) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  /** The turn ended well: what is left after the last tool call goes into the transcript, and the caller gets its answer. */
  _complete(run, text, res, meta) {
    this._syncDriverUsage();
    const jobId = run.jobId;
    run.stopReason = res?.stopReason ?? null;
    noteSession(this.name, this.sessionId, { updatedAt: new Date().toISOString() });
    // The final entry always exists (it carries how the run ended); it has no text when the run ended on a tool call.
    const restThought = run.thought.slice(run.flushedThought).trim();
    if (restThought) {
      appendEntry(this.name, this.sessionId, { role: 'thought', jobId, ...meta, text: restThought.slice(0, 12_000), chars: restThought.length, startedAt: run.thoughtAt ? new Date(run.thoughtAt).toISOString() : undefined });
    }
    appendEntry(this.name, this.sessionId, {
      role: 'assistant',
      jobId,
      ...meta,
      text: run.text.slice(run.flushed).trim(),
      startedAt: run.segAt ? new Date(run.segAt).toISOString() : undefined,
      stopReason: run.stopReason,
      model: run.model,
    });
    const out = {
      text: this.tracker.streamedText.trim(),
      stopReason: res?.stopReason,
      sessionId: this.sessionId,
      metrics: this._finishRun(run),
    };
    if (text !== COMPACT_PROMPT[this.type]) setTimeout(() => void this._maybeCompact(), 0);
    return out;
  }

  /** The turn failed: what was said so far and the failure go into the transcript, and the error carries the run's metrics. */
  _fail(run, err, meta) {
    this._syncDriverUsage();
    if (err.stopped || run.cancelRequested) {
      err.kind = 'cancelled';
      if (!run.promptSent) err.neverStarted = true;
    }
    run.error = err.message;
    run.errorKind = err.kind ?? null;
    run.errorSource = err.source ?? 'agentd'; // 'cli': what the CLI reported; anything else is agentd's own
    run.forced = Boolean(err.forced);
    // Record the failure and any partial answer, so the transcript has no gap (unless it never reached the session).
    this.tracker.flushPieces(run);
    this.tracker.closeOpenTools(run, err.message);
    if (!err.neverStarted) {
      appendEntry(this.name, run.sessionId, {
        role: 'error',
        jobId: run.jobId,
        ...meta,
        text: null,
        error: err.message,
      });
    }
    // Keep the metrics on the error: a crashed run still produces a receipt with duration, model and inferred attention.
    err.metrics = this._finishRun(run);
    err.sessionId = run.sessionId;
    return err;
  }

  // -- runs / metrics -----------------------------------------------------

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

  /** Snapshot for `agent_tail`. */
  tail(jobId) {
    return this.runs.tail(jobId, (r) => this._metrics(r));
  }

  /**
   * Remove a session from the list. The CLI keeps its own record on disk (there is no API to delete
   * one), so this hides it; the active session cannot be removed.
   */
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
      /** How the rules reach this agent (null: it has none). */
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

  /**
   * Stop a prompt. With a `jobId`, that one only: a run still waiting is dropped before it starts, the running one
   * is asked to stop, one that is already over is left alone. Without, whatever runs now (ACP sends this as a
   * notification).
   */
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

  /** Move a waiting prompt to the front of the line: it goes next, after the one that runs now. */
  promote(jobId) {
    const r = this.line.promote(jobId);
    return r.promoted ? { promoted: true, jobId, position: r.position } : { promoted: false, jobId, reason: r.reason };
  }

  /** What a page shows with a cancel button: the waiting prompts, next first. */
  waitingJobs() {
    return this.line.waiting();
  }

  /** Drop every queued prompt waiting behind the active run. */
  clearQueue() {
    return { agent: this.name, cleared: this.line.clearWaiting() };
  }

  get busy() {
    return Boolean(this.run);
  }

  /** Working, or with tasks waiting: a change of conversation has to queue behind them. */
  get inUse() {
    return this.busy || this.waitingJobs().length > 0;
  }

  /** The name of the conversation it is in (or comes back to when started), if it has one. */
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
    // Forget the process now. Its `close` arrives later, and if the executor was started again in between it is treated
    // as a replaced process and skips this, which left the old session id to be sent to the new process ("unknown session").
    this.initPromise = null;
    this.sessions.forgetProcess();
    try {
      await this.transport.stop();
    } finally {
      this._shuttingDown = false;
    }
  }
}
