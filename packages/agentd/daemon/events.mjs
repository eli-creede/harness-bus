import { randomUUID } from 'node:crypto';

export const EPOCH = randomUUID().slice(0, 8);
export const RING_MAX = 2000;
const ring = [];
let seq = 0;

const subscribers = new Map();
export const allSubscribers = new Set();
const clients = new Set();
const listeners = new Set();
const MAX_BACKLOG = 32 * 1024 * 1024;

function writeAll(socks, payload) {
  const line = JSON.stringify(payload) + '\n';
  for (const sock of socks) {
    try {
      if (sock.destroyed) continue;
      if (sock.writableLength > MAX_BACKLOG) {
        sock.destroy();
        continue;
      }
      sock.write(line);
    } catch {
    }
  }
}

export function allocEvent(type, payload = {}) {
  seq += 1;
  return { id: `${EPOCH}-${seq}`, seq, epoch: EPOCH, event: type, ts: new Date().toISOString(), ...payload };
}

function deliver(ev) {
  if (!ev.jobId) return writeAll(clients, ev);
  if (subscribers.has(ev.jobId)) writeAll(subscribers.get(ev.jobId), ev);
  if (allSubscribers.size) writeAll(allSubscribers, ev);
}

export function publish(ev) {
  ring.push(ev);
  while (ring.length > RING_MAX) ring.shift();
  deliver(ev);
  for (const fn of [...listeners]) {
    try {
      fn(ev);
    } catch {
    }
  }
  return ev;
}

export function onEvent(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function publishEphemeral(jobId, payload) {
  const ev = { event: 'progress', jobId, ts: new Date().toISOString(), ...payload };
  if (subscribers.has(jobId)) writeAll(subscribers.get(jobId), ev);
  if (allSubscribers.size) writeAll(allSubscribers, ev);
}

export function publishLive(event, payload) {
  if (!allSubscribers.size) return;
  writeAll(allSubscribers, { event, ts: new Date().toISOString(), ...payload });
}

export function subscribe(sock, jobId) {
  if (jobId === '*') {
    allSubscribers.add(sock);
    return;
  }
  if (!subscribers.has(jobId)) subscribers.set(jobId, new Set());
  subscribers.get(jobId).add(sock);
}

export function unsubscribe(sock, jobId) {
  if (jobId === '*') {
    allSubscribers.delete(sock);
    return;
  }
  const set = subscribers.get(jobId);
  if (!set) return;
  set.delete(sock);
  if (set.size === 0) subscribers.delete(jobId);
}

export function eventsSince(afterId, limit = 500) {
  if (!afterId) return { reset: false, epoch: EPOCH, events: ring.slice(-limit), hasMore: ring.length > limit };

  const dash = String(afterId).lastIndexOf('-');
  const epoch = dash > 0 ? String(afterId).slice(0, dash) : null;
  const fromSeq = dash > 0 ? Number(String(afterId).slice(dash + 1)) : NaN;

  if (epoch !== EPOCH || !Number.isFinite(fromSeq)) {
    // Different daemon lifetime: the caller must reload history from receipts.
    return { reset: true, epoch: EPOCH, events: [], reason: 'epoch-mismatch' };
  }

  const events = ring.filter((e) => e.seq > fromSeq).slice(0, limit);
  return { reset: false, epoch: EPOCH, events, hasMore: events.length === limit };
}

export const addClient = (sock) => clients.add(sock);

export function dropClient(sock) {
  clients.delete(sock);
  allSubscribers.delete(sock);
  for (const [jobId, set] of subscribers) {
    set.delete(sock);
    if (set.size === 0) subscribers.delete(jobId);
  }
}
