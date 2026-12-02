export class PromptQueue {
  constructor({ touch = () => {}, switcher = null } = {}) {
    this.touch = touch;
    this.switcher = switcher;
    this.running = false;
    this.items = [];
    this.inflight = 0;
    this.queuedJobs = new Map();
  }

  _pump() {
    if (this.running) return;
    const item = this.items.shift();
    if (!item) return;
    this.running = true;
    if (item.jobId) this.queuedJobs.delete(item.jobId);
    Promise.resolve()
      .then(item.run)
      .then(item.resolve, item.reject)
      .finally(() => {
        this.running = false;
        this.touch();
        this._pump();
      });
  }

  _add(item) {
    this.touch();
    const done = new Promise((resolve, reject) => {
      item.resolve = resolve;
      item.reject = reject;
    });
    this.items.push(item);
    Promise.resolve().then(() => this._pump());
    return done;
  }

  enqueue(task, { session = null } = {}) {
    return this._add({ jobId: null, session, run: task });
  }

  submit(jobId, label, task, cancelled, { session = null } = {}) {
    const ahead = this.inflight;
    this.inflight += 1;
    this.queuedJobs.set(jobId, { text: String(label).slice(0, 300), at: Date.now() });
    const done = this._add({ jobId, priority: false, session, cancelled, run: task });
    const leave = () => {
      this.inflight -= 1;
    };
    done.then(leave, leave);
    return { done, ahead };
  }

  cancelWaiting(jobId) {
    const i = this.items.findIndex((x) => x.jobId === jobId);
    if (i < 0) return false;
    const [item] = this.items.splice(i, 1);
    this.queuedJobs.delete(jobId);
    item.reject(item.cancelled());
    return true;
  }

  clearWaiting() {
    if (!this.items.length) return 0;
    const removed = this.items.splice(0, this.items.length);
    let dropped = 0;
    for (const item of removed) {
      if (item.jobId) {
        this.queuedJobs.delete(item.jobId);
        dropped += 1;
        item.reject(item.cancelled());
      } else {
        const err = new Error('cancelled before it started');
        err.kind = 'cancelled';
        err.neverStarted = true;
        item.reject(err);
      }
    }
    this.touch();
    return dropped;
  }

  promote(jobId) {
    const i = this.items.findIndex((x) => x.jobId === jobId);
    if (i < 0) return { promoted: false, reason: 'not waiting: it is running, over, or unknown' };
    const item = this.items[i];
    let own = item.session;
    if (!own) for (let k = i - 1; k >= 0 && !own; k -= 1) own = this.items[k].session;
    if (own?.kind === 'other') return { promoted: false, reason: 'it waits for a new conversation to be made first, which cannot be moved ahead of it' };
    const wraps = Boolean(own) && Boolean(this.switcher);
    if (own && !this.switcher) return { promoted: false, reason: 'cannot be moved here' };
    this.items.splice(i, 1);
    item.priority = true;
    const block = [item];
    if (wraps) {
      let before = null;
      const op = (run) => {
        const x = { jobId: null, priority: true, session: null, run };
        x.resolve = () => {};
        x.reject = () => {};
        return x;
      };
      block.unshift(
        op(async () => {
          before = this.switcher.current();
          if (own.id && !item.session && before !== own.id) await this.switcher.use(own.id);
        }),
      );
      block.push(
        op(async () => {
          if (before && before !== this.switcher.current()) await this.switcher.use(before);
        }),
      );
    }
    let at = 0;
    while (at < this.items.length && this.items[at].priority) at += 1;
    this.items.splice(at, 0, ...block);
    return { promoted: true, position: this.items.slice(0, at).filter((x) => x.jobId).length + 1 };
  }

  waiting() {
    return this.items.filter((x) => x.jobId).map((x) => ({ jobId: x.jobId, ...this.queuedJobs.get(x.jobId), priority: Boolean(x.priority) })).map(({ jobId, text, at, priority }) => ({ jobId, text, at, priority }));
  }
}
