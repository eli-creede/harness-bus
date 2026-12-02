import { PiRpc } from '../pi/index.mjs';
import { dispatcherRules } from '../prompts/index.mjs';
import { nodeBin, piMcpServers, piPaths } from '../pool/index.mjs';
import { killTree } from '../base/index.mjs';
import { injectionFor, providerForDispatcher } from '../pool/index.mjs';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agentDir, usablePiProviders } from '../pi/index.mjs';
import { fileURLToPath } from 'node:url';
import { TOOL_CALL_AS_TEXT, projectPath } from '../base/index.mjs';
import { ContextTracker } from './context.mjs';
import { SessionStore } from './sessions.mjs';
import { TurnQueue } from './turn-queue.mjs';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const nodeForPi = () => process.env.PI_NODE_BIN || nodeBin();
const piCli = () => {
  if (process.env.PI_CLI) return process.env.PI_CLI;
  const p = piPaths();
  if (p.missing.length) throw new Error(`pi is not installed: ${p.missing.join(', ')} not found. Run the preflight (npm run preflight) to see what is missing and where it looks.`);
  return p.cli;
};
const EXTENSION = process.env.DISPATCHER_EXTENSION || join(ROOT, 'extension', 'agent-router.ts');
const MCP_BRIDGE = join(ROOT, 'pi-adapter', 'mcp-bridge.ts');
const SESSION_DIR = process.env.DISPATCHER_SESSION_DIR || null;

const MAX_LEAK_RETRIES = 2;
const LEAK_CORRECTION =
  '【系统提示】你上一条回复把工具调用写成了普通文字（出现了 <｜DSML｜、<function=…> 或 <parameter=…> 这样的标记），这样不会真正执行，那一轮已被中断。' +
  '请直接发起真正的工具调用，不要把调用写在文字里；文字部分保持简短，不要写分析和草稿。接着做刚才没做完的事。';

const log = (...a) => process.stderr.write(`[dispatcher] ${a.join(' ')}\n`);

const DIALOG_METHODS = new Set(['select', 'confirm', 'input', 'editor']);

const MAX_EVENT_BYTES = 20_000;

export class Dispatcher {
  constructor({ cwd, project = null, sessionDir = SESSION_DIR ?? projectPath(project ?? '_', 'dispatcher-sessions'), onEvent, compactAt = null, provider = null, mcpServers = null, systemPrompt = null }) {
    this.systemPrompt = systemPrompt;
    this.mcpServers = mcpServers;
    this.startedWithMcp = false;
    this.provider = provider;
    this.cwd = cwd;
    this.project = project;
    this.sessionDir = sessionDir;
    this.store = new SessionStore(sessionDir);
    this.lastActive = Date.now();
    this.onEvent = onEvent ?? (() => {});
    this.pi = new PiRpc({ label: 'dispatcher', log });
    this.pi.onClose = (code) => this._onClose(code);
    this.pi.addListener((rec) => this._onRecord(rec));
    this.spawnCount = 0;
    this.turns = new TurnQueue({
      send: (message) => this.command('prompt', { message }, 120_000),
      onChange: (queued) => this.onEvent({ type: 'dispatcher_queue', queued }),
      log,
    });
    this.ctx = new ContextTracker({
      sessionDir,
      name: this.recordName,
      command: (...a) => this.command(...a),
      turns: this.turns,
      running: () => this.pi.running,
      compactAt: () => this.compactAt,
      onCompact: (info) => this.onCompact?.({ ...info, project: this.project }),
      sessionFile: { get: () => this.resumeFile, set: (f) => (this.resumeFile = f) },
    });
    this.compactAt = compactAt;
    this.onCompact = null;
    this.resumeFile = null;
  }

  get busy() {
    return this.turns.busy;
  }

  get streaming() {
    return this.turns.busy;
  }

  get queue() {
    return this.turns.items;
  }

  get child() {
    return this.pi.child;
  }

  get lastError() {
    return this.pi.lastError;
  }

  get stderrTail() {
    return this.pi.stderrTail;
  }

  ensureStarted() {
    if (this._starting) return this._starting;
    if (this.child) return Promise.resolve();
    this._starting = this._start().finally(() => {
      this._starting = null;
    });
    return this._starting;
  }

  async _start() {
    mkdirSync(this.cwd, { recursive: true });
    mkdirSync(this.sessionDir, { recursive: true });

    const servers = piMcpServers((typeof this.mcpServers === 'function' ? this.mcpServers() : this.mcpServers) ?? []);
    this.startedWithMcp = Object.keys(servers).length > 0;
    const args = [
      piCli(),
      '--mode',
      'rpc',
      '--no-extensions',
      '-e',
      EXTENSION,
      ...(this.startedWithMcp ? ['-e', 'builtin:mcp', '-e', MCP_BRIDGE] : ['--no-mcp']),
      '--session-dir',
      this.sessionDir,
    ];
    if (this.project) {
      const text = typeof this.systemPrompt === 'function' ? this.systemPrompt() : (this.systemPrompt ?? dispatcherRules());
      const rules = injectionFor('pi', text, `dispatcher-${this.project}`);
      if (rules.file) args.push('--append-system-prompt', rules.file);
    }
    this.spawnCount += 1;
    this.startedAt = Date.now();
    log(`spawning pi rpc (spawn #${this.spawnCount}, cwd=${this.cwd})`);

    const env = { ...process.env, AGENTD_MCP_SERVERS: this.startedWithMcp ? JSON.stringify(servers) : '' };
    if (this.project) env.AGENTD_PROJECT = this.project;
    else delete env.AGENTD_PROJECT;
    const choice = typeof this.provider === 'function' ? this.provider() : this.provider;
    if (choice && this.project) {
      const p = providerForDispatcher({ project: this.project, choice, env });
      Object.assign(env, p.env);
      args.push(...p.args);
    }
    this.pi.start({ cmd: nodeForPi(), args, cwd: this.cwd, env });

    if (!this.resumeFile) this.resumeFile = this.store.list().sessions[0]?.file ?? null;
    if (this.resumeFile && existsSync(this.resumeFile)) {
      try {
        await this.command('switch_session', { sessionPath: this.resumeFile }, 60_000);
      } catch (err) {
        log(`could not return to the previous session: ${err.message}`);
      }
    }
    this.ctx.refresh();
  }

  _onRecord(rec) {
    if (rec.type === 'extension_ui_request') {
      if (DIALOG_METHODS.has(rec.method)) {
        this.pi.write({ type: 'extension_ui_response', id: rec.id, cancelled: true });
      }
      return;
    }

    if (rec.type === 'agent_start') this.turns.began();
    this._watchForLeak(rec);
    if (rec.type === 'agent_settled') {
      this.ctx.refresh();
      this.turns.settled();
      this._afterLeak();
    }

    this.onEvent(compact(rec));
  }

  _watchForLeak(rec) {
    if (rec.type === 'message_start') this._said = '';
    else if (rec.type === 'message_update' && rec.assistantMessageEvent?.type === 'text_delta') {
      this._said = ((this._said ?? '') + (rec.assistantMessageEvent.delta ?? '')).slice(-400);
      if (!this._leaked && TOOL_CALL_AS_TEXT.test(this._said)) {
        this._leaked = true;
        log('the model wrote a tool call as plain text: stopping this turn');
        this.onEvent({ type: 'dispatcher_notice', kind: 'tool_call_as_text' });
        this.command('abort', {}, 30_000).catch((err) => log(`could not stop the turn: ${err.message}`));
      }
    }
  }

  _afterLeak() {
    if (!this._leaked) {
      this._leakRetries = 0;
      return;
    }
    this._leaked = false;
    this._said = '';
    this._leakRetries = (this._leakRetries ?? 0) + 1;
    if (this._leakRetries > MAX_LEAK_RETRIES) {
      this._leakRetries = 0;
      this.onEvent({ type: 'dispatcher_notice', kind: 'tool_call_as_text_gave_up' });
      return;
    }
    this.turns.submit(LEAK_CORRECTION).catch((err) => log(`could not send the correction: ${err.message}`));
  }

  _onClose(code) {
    const wasStreaming = this.turns.busy;
    this.turns.closed();
    this.onEvent({ type: 'dispatcher_exit', code, wasStreaming, spawns: this.spawnCount });
  }

  get context() {
    return this.ctx.value;
  }

  get recordName() {
    return `dispatcher:${this.project ?? ''}`;
  }

  compactions() {
    return this.ctx.compactions();
  }

  asHandoffTarget() {
    const d = this;
    return {
      name: this.recordName,
      get busy() {
        return d.turns.busy;
      },
      get cwd() {
        return d.cwd;
      },
      get sessionId() {
        return d.resumeFile;
      },
      get preferSession() {
        return d.resumeFile;
      },
      startPrompt: (text, opts) => d._promptAndWait(text, opts),
      newSession: async () => {
        await d.ensureStarted();
        await d.command('new_session', {}, 60_000);
        return (await d.state())?.sessionFile ?? null;
      },
      renameSession: (file, label) => d.renameSession(file, label, { mustExist: false }),
    };
  }

  _promptAndWait(text, { timeoutMs = 300_000 } = {}) {
    const done = (async () => {
      await this.ensureStarted();
      const settled = this.pi.waitSettled(timeoutMs);
      settled.catch(() => {});
      const r = await this.turns.start(text);
      if (r.disposition !== 'handled') await settled;
      const msgs = (await this.command('get_messages', {}, 60_000))?.messages ?? [];
      const last = [...msgs].reverse().find((m) => m.role === 'assistant');
      const reply = (last?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      return { text: reply, sessionId: this.resumeFile };
    })();
    return { jobId: `dispatcher-${Date.now().toString(36)}`, done };
  }

  async command(type, params = {}, timeoutMs = 60_000) {
    this.lastActive = Date.now();
    return this.pi.command(type, params, timeoutMs);
  }

  async state() {
    if (!this.child) {
      return { alive: false, cwd: this.cwd, spawns: this.spawnCount, lastError: this.lastError };
    }
    const st = await this.command('get_state');
    if (st?.sessionFile) this.resumeFile = st.sessionFile;
    return {
      alive: true,
      cwd: this.cwd,
      spawns: this.spawnCount,
      pid: this.child?.pid ?? null,
      model: st?.model ? modelRef(st.model) : null,
      thinkingLevel: st?.thinkingLevel ?? null,
      isStreaming: Boolean(st?.isStreaming),
      sessionFile: st?.sessionFile ?? null,
      sessionId: st?.sessionId ?? null,
      sessionName: st?.sessionName ?? null,
      messageCount: st?.messageCount ?? 0,
      lastError: this.lastError,
    };
  }

  _configChanged() {
    if (!this.child || !this.startedAt) return false;
    return ['models.json', 'auth.json'].some((n) => {
      try {
        return statSync(join(agentDir(), n)).mtimeMs > this.startedAt;
      } catch {
        return false;
      }
    });
  }

  async models() {
    if (this._configChanged() && !this.turns.busy) {
      log('pi config changed since start, restarting the dispatcher to pick it up');
      await this.restart().catch((err) => log(`restart for new config failed: ${err.message}`));
    }
    await this.ensureStarted();
    const [list, st] = await Promise.all([this.command('get_available_models'), this.command('get_state')]);
    let levels = null;
    try {
      levels = (await this.command('get_available_thinking_levels'))?.levels ?? null;
    } catch {
    }
    const cur = st?.model ? `${st.model.provider}/${st.model.id}` : null;
    const usable = usablePiProviders();
    const all = list?.models ?? [];
    const shown = all.filter((m) => usable.has(m.provider) || `${m.provider}/${m.id}` === cur);
    return {
      current: cur,
      thinkingLevel: st?.thinkingLevel ?? null,
      thinkingLevels: levels,
      hiddenWithoutCredentials: all.length - shown.length,
      usableProviders: [...usable],
      models: shown.map((m) => ({
        value: `${m.provider}/${m.id}`,
        provider: m.provider,
        id: m.id,
        name: m.name ?? m.id,
        reasoning: Boolean(m.reasoning),
        contextWindow: m.contextWindow ?? null,
      })),
    };
  }

  async setModel(value) {
    await this.ensureStarted();
    const slash = String(value ?? '').indexOf('/');
    if (slash < 1) throw new Error(`model must be "provider/modelId", got "${value}"`);
    const provider = value.slice(0, slash);
    const modelId = value.slice(slash + 1);
    await this.command('set_model', { provider, modelId });
    return this.state();
  }

  async setThinking(level) {
    await this.ensureStarted();
    await this.command('set_thinking_level', { level });
    return this.state();
  }

  async prompt(message) {
    await this.ensureStarted();
    if (typeof message !== 'string' || !message.trim()) throw new Error('message is required');
    return this.turns.submit(message);
  }

  dequeue(index) {
    return this.turns.take(index);
  }

  promote(index) {
    return this.turns.promote(index);
  }

  clearQueue() {
    const cleared = this.turns.items.length;
    this.turns.clear();
    return { cleared };
  }

  async abort() {
    if (!this.child) return { aborted: false, reason: 'not running' };
    this.turns.clear();
    await this.command('abort');
    return { aborted: true };
  }

  async newSession() {
    await this.ensureStarted();
    await this.command('new_session', {}, 60_000);
    return this.state();
  }

  async switchSession(sessionFile) {
    await this.ensureStarted();
    if (!this.store.contains(sessionFile)) throw new Error('session file is outside the dispatcher session directory');
    await this.command('switch_session', { sessionPath: sessionFile }, 60_000);
    return this.state();
  }

  async messages() {
    await this.ensureStarted();
    const data = await this.command('get_messages', {}, 60_000);
    return { messages: data?.messages ?? [], turns: await this._turns() };
  }

  async _turns() {
    try {
      const file = (await this.state())?.sessionFile;
      return this.store.turns(file, { running: this.turns.busy });
    } catch {
      return [];
    }
  }

  renameSession(file, label, opts) {
    return this.store.rename(file, label, opts);
  }

  deleteSession(file) {
    return this.store.remove(file, this.resumeFile);
  }

  sessions() {
    return this.store.list(this.resumeFile);
  }

  async restart() {
    if (this.turns.busy) throw new Error('dispatcher is working on a prompt; abort it first');
    if (this.child) {
      try {
        const st = await this.command('get_state');
        if (st?.sessionFile) this.resumeFile = st.sessionFile;
      } catch {
      }
    }
    await this.shutdown();
    await this.ensureStarted();
    return this.state();
  }

  async shutdown() {
    const child = this.child;
    if (!child) return;
    const closed = new Promise((resolve) => child.once('close', resolve));
    try {
      child.stdin.end();
    } catch {
    }
    const timer = setTimeout(() => killTree(child), 3000);
    let giveUp;
    await Promise.race([closed, new Promise((resolve) => (giveUp = setTimeout(resolve, 8000)))]);
    clearTimeout(timer);
    clearTimeout(giveUp);
  }
}

function modelRef(m) {
  return { value: `${m.provider}/${m.id}`, provider: m.provider, id: m.id, name: m.name ?? m.id };
}

function compact(rec) {
  if (rec.type === 'message_update') {
    const ev = rec.assistantMessageEvent;
    if (ev?.type === 'text_delta' || ev?.type === 'thinking_delta') {
      return { type: 'message_update', kind: ev.type, delta: ev.delta ?? '' };
    }
    return { type: 'message_update', kind: ev?.type ?? null };
  }
  const size = JSON.stringify(rec).length;
  if (size > MAX_EVENT_BYTES) {
    if (rec.type === 'tool_execution_end') {
      const parts = Array.isArray(rec.result?.content) ? rec.result.content : [];
      const text = parts.map((c) => (c?.type === 'text' ? String(c.text ?? '') : '')).join('\n').slice(0, 6000);
      const d = rec.result?.details;
      const details = d && typeof d === 'object' ? Object.fromEntries(Object.entries(d).filter(([, v]) => typeof v !== 'object' && String(v).length < 300)) : undefined;
      return { type: rec.type, toolCallId: rec.toolCallId, toolName: rec.toolName, isError: rec.isError, truncated: true, bytes: size, result: { content: [{ type: 'text', text }], details } };
    }
    return { type: rec.type, truncated: true, bytes: size };
  }
  return rec;
}
