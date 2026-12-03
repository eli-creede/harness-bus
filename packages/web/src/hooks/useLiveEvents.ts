import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { emitLive, type LiveEvent, type LiveName } from '@/lib/events';
import { useUi } from '@/store';

export function useLiveEvents() {
  const qc = useQueryClient();
  const setConn = useUi((s) => s.setConn);
  const setActivity = useUi((s) => s.setActivity);

  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onopen = () => setConn('on');
    es.onerror = () => setConn('off');
    const refresh = () => void qc.invalidateQueries({ queryKey: ['threads'] });

    const names: LiveName[] = [
      'threads.changed',
      'queue.changed',
      'job.started',
      'job.running',
      'job.done',
      'job.interrupted',
      'agent.exit',
      'agent.forced-stop',
      'agent.recovered',
      'agent.compacted',
      'progress',
    ];
    for (const name of names) {
      es.addEventListener(name, (m) => {
        const payload = JSON.parse((m as MessageEvent<string>).data) as Omit<LiveEvent, 'name'>;
        const key = payload.thread ?? payload.agent;
        if (name === 'progress' || name === 'job.started' || name === 'job.running' || name === 'job.done') {
          if (key) {
            if (name === 'job.done') setActivity(key, null);
            else if (name === 'job.running') setActivity(key, { startedAt: Date.now() });
            else if (name === 'job.started' && payload.queued) {
            } else if (!useUi.getState().activity[key]) {
              setActivity(key, { startedAt: Date.now() - (payload.elapsedMs ?? 0) });
            }
          }
          if (name === 'progress') return;
        }
        emitLive({ name, ...payload });
        refresh();
      });
    }
    return () => es.close();
  }, [qc, setConn, setActivity]);
}
