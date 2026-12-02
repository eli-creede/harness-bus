import '../lib/isolate.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Dispatcher } from '../../core/dispatcher/index.mjs';
import { check } from '../lib/scheduler.mjs';

console.log('\n=== dispatcher queue ===\n');

const events = [];
const dir = mkdtempSync(join(tmpdir(), 'agentd-dq-'));
const d = new Dispatcher({ cwd: dir, project: null, sessionDir: dir, onEvent: (e) => events.push(e) });

const sent = [];
d.ensureStarted = async () => {};
Object.defineProperty(d, 'child', { get: () => ({}) });
d.command = async (type, params) => {
  if (type === 'prompt') {
    sent.push(params.message);
    if (params.message === '/handled') return { disposition: 'handled' };
    if (params.message === 'boom') throw new Error('pi refused');
    return { disposition: 'started' };
  }
  if (type === 'get_session_stats') return { contextUsage: { percent: 12.34, tokens: 1234, contextWindow: 10000 } };
  return {};
};
const tick = () => new Promise((r) => setTimeout(r, 20));
const settle = async () => {
  d._onRecord({ type: 'agent_settled' });
  await tick();
};

const r1 = await d.prompt('first');
check('the first message starts a turn', r1.disposition === 'started' && d.busy && sent.join() === 'first', JSON.stringify(r1));
const r2 = await d.prompt('second');
const r3 = await d.prompt('third');
check('a message while the turn runs is queued', r2.disposition === 'queued' && r2.position === 1 && r3.position === 2, JSON.stringify([r2, r3]));
check('it was not sent yet', sent.join() === 'first' && d.queue.join() === 'second,third');
check('a queue event says so', events.some((e) => e.type === 'dispatcher_queue' && e.queued === 2));

await settle();
check('when the turn ends the next message is sent', sent.join() === 'first,second' && d.queue.join() === 'third' && d.busy, sent.join());
await settle();
check('and then the one after, in order', sent.join() === 'first,second,third' && d.queue.length === 0);
await settle();
check('the dispatcher is idle once the queue is empty', !d.busy);

await d.prompt('a');
await d.prompt('b');
await d.prompt('c');
check('a waiting message can be taken back', d.dequeue(0).removed === true && d.queue.join() === 'c');
check('an index that is not there is refused', d.dequeue(5).removed === false);
await d.abort();
check('stopping the turn drops what waited behind it', d.queue.length === 0);
await settle();
check('and nothing is sent after it', sent.at(-1) === 'a', sent.join());

await d.prompt('/handled');
check('a command pi handles without a turn leaves the dispatcher free', !d.busy);
await d.prompt('x');
await d.prompt('/handled');
await d.prompt('y');
await settle();
check('a queued command lets the next message go', sent.join().endsWith('x,/handled,y'), sent.slice(-3).join());
await settle();

await d.prompt('one');
await d.prompt('boom');
await d.prompt('two');
await settle();
await tick();
check('a message that cannot be sent does not block the ones behind it', sent.slice(-3).join() === 'one,boom,two' && d.queue.length === 0, sent.slice(-3).join());

await settle();
check('the context figure comes from pi statistics', d.context?.percent === 12.3 && d.context?.used === 1234 && d.context?.size === 10000, JSON.stringify(d.context));

{
  const aborted = [];
  const realCommand = d.command;
  d.command = async (type, params) => (type === 'abort' ? (aborted.push(1), {}) : realCommand(type, params));
  const delta = (t) => d._onRecord({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: t } });
  await d.prompt('派活');
  d._onRecord({ type: 'message_start', message: { role: 'assistant' } });
  delta('好的，现在派发：\n<｜DSML｜hos=agent_run>');
  delta('<parameter=agent>x</parameter>');
  check('a tool call written as text stops the turn at once (once)', aborted.length === 1, String(aborted.length));
  const before = sent.length;
  await settle();
  check('and the model is told to make a real call', sent.length === before + 1 && /真正的工具调用/.test(sent.at(-1)) && sent.at(-1).startsWith('【系统提示】'), sent.at(-1)?.slice(0, 40));
  check('the page is told too', events.some((e) => e.type === 'dispatcher_notice' && e.kind === 'tool_call_as_text'));
  for (let i = 0; i < 2; i++) {
    d._onRecord({ type: 'message_start', message: { role: 'assistant' } });
    delta('<function=agent_run>');
    await settle();
  }
  const corrections = sent.filter((m) => m.startsWith('【系统提示】')).length;
  check('it is asked twice at most, then given up on', corrections === 2 && events.some((e) => e.type === 'dispatcher_notice' && e.kind === 'tool_call_as_text_gave_up'), String(corrections));
  d._onRecord({ type: 'message_start', message: { role: 'assistant' } });
  delta('已派发。');
  const n = aborted.length;
  await settle();
  check('normal text is left alone', aborted.length === n);
  d.command = realCommand;
}

console.log(process.exitCode ? '\n=> ✗ DISPATCHER QUEUE BROKEN' : '\n=> ✓ DISPATCHER QUEUE OK');
process.exit(process.exitCode ?? 0);
