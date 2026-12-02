export class TurnQueue {
  constructor({ send, onChange = () => {}, log = () => {} }) {
    this.send = send;
    this.onChange = onChange;
    this.log = log;
    this.busy = false;
    this.items = [];
  }

  submit(message) {
    if (this.busy) {
      this.items.push(message);
      this.onChange(this.items.length);
      return { disposition: 'queued', position: this.items.length };
    }
    return this.start(message);
  }

  async start(message) {
    this.busy = true;
    try {
      const r = await this.send(message);
      if (r?.disposition === 'handled') this.busy = false;
      return { disposition: r?.disposition ?? null };
    } catch (err) {
      this.busy = false;
      throw err;
    }
  }

  began() {
    this.busy = true;
  }

  settled() {
    this.busy = false;
    this.drain();
  }

  closed() {
    this.busy = false;
    this.clear();
  }

  async hold(work) {
    this.busy = true;
    try {
      return await work();
    } finally {
      this.busy = false;
      this.drain();
    }
  }

  drain() {
    if (this.busy || !this.items.length) return;
    const next = this.items.shift();
    this.onChange(this.items.length);
    this.start(next).then(
      () => this.drain(),
      (err) => {
        this.log(`could not send a queued message: ${err.message}`);
        this.drain();
      },
    );
  }

  take(index) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= this.items.length) return { removed: false };
    this.items.splice(i, 1);
    this.onChange(this.items.length);
    return { removed: true };
  }

  promote(index) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= this.items.length) return { promoted: false };
    const [m] = this.items.splice(i, 1);
    this.items.unshift(m);
    this.onChange(this.items.length);
    return { promoted: true };
  }

  clear() {
    if (!this.items.length) return;
    this.items = [];
    this.onChange(0);
  }
}
