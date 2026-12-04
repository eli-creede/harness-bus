import { connect } from '@harness-bus/agentd/client';

const LIVE_EVENTS = [
  'threads.changed',
  'queue.changed',
  'progress',
  'job.done',
  'job.started',
  'job.running',
  'job.interrupted',
  'agent.exit',
  'agent.forced-stop',
  'agent.recovered',
  'agent.compacted',
];

let client = null;
let opening = null;
let reconnectTimer = null;
const listeners = new Set();

export function onLive(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function scheduleReconnect() {
  if (reconnectTimer || listeners.size === 0) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (listeners.size === 0) return;
    daemon().catch(() => scheduleReconnect());
  }, 1500);
  reconnectTimer.unref?.();
}

async function open() {
  const c = await connect();
  for (const name of LIVE_EVENTS) {
    c.on(name, (ev) => {
      for (const fn of listeners) fn(name, ev);
    });
  }
  c.socket.once('close', () => {
    if (client === c) client = null;
    scheduleReconnect();
  });
  await c.call('subscribe', { jobId: '*' });
  client = c;
  return c;
}

export async function daemon() {
  if (client && !client.closed) return client;
  opening ??= open().finally(() => {
    opening = null;
  });
  return opening;
}

export async function call(op, args = {}, opts) {
  const c = await daemon();
  return c.call(op, args, opts);
}

export function close() {
  client?.close();
  client = null;
}
