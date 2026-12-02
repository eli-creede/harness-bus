import { FORCED_STOP_LIMIT, FORCED_STOP_WINDOW_MS } from '../../env/index.mjs';

export class StopHealth {
  constructor({ limit = FORCED_STOP_LIMIT, windowMs = FORCED_STOP_WINDOW_MS } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.stops = [];
  }

  note(now = Date.now()) {
    this.stops = [...this.stops.filter((t) => now - t < this.windowMs), now];
    return this.stops.length;
  }

  get count() {
    return this.stops.length;
  }

  get unstable() {
    const now = Date.now();
    return this.stops.filter((t) => now - t < this.windowMs).length >= this.limit;
  }

  recover() {
    this.stops = [];
  }

  get windowMinutes() {
    return Math.round(this.windowMs / 60_000);
  }
}
