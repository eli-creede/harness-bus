import { formatMetrics } from './format.mjs';

export async function waitForJob({
  client,
  agentKey,
  jobId,
  signal,
  onProgress,
  ceilingMs = 3 * 60 * 60_000,
  pollMs = 15_000,
  errorTag = `job ${jobId}`,
  ceilingLabel = 'job',
  formatError,
  abortMessage,
}) {
  const buildError = (message, metrics) => {
    if (formatError) return formatError(message, metrics);
    const err = new Error(`${message}\n\n---\n${formatMetrics(metrics)}\n[${errorTag}]`);
    err.jobId = jobId;
    err.agentKey = agentKey;
    err.metrics = metrics;
    return err;
  };
  const abortedError = () => new Error(abortMessage ?? `stopped: ${agentKey} was asked to cancel this task`);

  const off = onProgress
    ? client.on('progress', (ev) => {
        if (ev.jobId === jobId) onProgress(ev);
      })
    : null;

  const onAbort = signal
    ? () => {
        client.call('cancel', { agent: agentKey, jobId }).catch(() => {});
      }
    : null;
  if (signal && onAbort) signal.addEventListener('abort', onAbort, { once: true });

  try {
    const deadline = Date.now() + ceilingMs;
    let result = null;
    while (!result) {
      if (signal?.aborted) throw abortedError();
      let ev = null;
      let abortListener = null;
      try {
        const waitDone = client.waitFor('job.done', (e) => e.jobId === jobId, pollMs);
        ev = signal
          ? await Promise.race([
              waitDone,
              new Promise((_, reject) => {
                abortListener = () => reject(new Error('aborted'));
                signal.addEventListener('abort', abortListener, { once: true });
              }),
            ])
          : await waitDone;
      } catch (err) {
        if (signal?.aborted) throw abortedError();
        if (!/timed out waiting for job\.done/.test(err?.message ?? '')) throw err;
        // Poll the job every pollMs: a dropped event must not leave the caller waiting after completion.
        const snap = await client.call('tail', { agent: agentKey, jobId }).catch(() => null);
        if (snap && !snap.running) {
          if (snap.metrics?.error) throw buildError(snap.metrics.error, snap.metrics);
          result = {
            text: snap.text ?? '',
            reply: snap.reply ?? null,
            sessionId: snap.sessionId,
            stopReason: snap.metrics?.stopReason ?? 'end_turn',
            metrics: snap.metrics,
          };
        } else if (Date.now() > deadline) {
          if (formatError) throw formatError(`${ceilingLabel} is still waiting after 3 hours`, { failureSource: 'agentd' });
          throw new Error(`${ceilingLabel} exceeded 3h ceiling [${errorTag}]`);
        }
        continue;
      } finally {
        if (signal && abortListener) signal.removeEventListener('abort', abortListener);
      }
      if (ev.error) throw buildError(ev.error, ev.metrics);
      result = ev.result;
    }

    const text = result.reply?.text ?? result.text ?? '';
    return {
      ...result,
      text: text || '(no text output)',
    };
  } finally {
    off?.();
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    await client.call('unsubscribe', { jobId }).catch(() => {});
  }
}
