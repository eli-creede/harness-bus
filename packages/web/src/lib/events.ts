export type LiveName = 'dispatcher.event' | 'job.started' | 'job.done' | 'agent.exit' | 'agent.forced-stop' | 'agent.recovered' | 'job.interrupted' | 'job.running' | 'progress' | 'handoff.changed' | 'agent.compacted';
export interface LiveEvent {
  name: LiveName;
  project?: string;
  agent?: string;
  elapsedMs?: number;
  tool?: string | null;
  toolCalls?: number;
  openTools?: number;
  thinkingChars?: number;
  queued?: boolean;
  ahead?: number;
  jobId?: string;
  result?: { text?: string; metrics?: { outcome?: string; durationMs?: number } };
  error?: string;
  metrics?: { outcome?: string; durationMs?: number };
  attempt?: number;
  maxAttempts?: number;
  data?: {
    type?: string;
    kind?: string;
    delta?: string;
    toolName?: string;
    toolCallId?: string;
    args?: unknown;
    isError?: boolean;
    result?: { content?: unknown; details?: { attempt?: number; maxAttempts?: number } };
    code?: number;
    message?: { role?: string; content?: unknown; timestamp?: number };
    truncated?: boolean;
  };
}

type Handler = (e: LiveEvent) => void;
const handlers = new Set<Handler>();

export function onLive(h: Handler): () => void {
  handlers.add(h);
  return () => handlers.delete(h);
}
export const emitLive = (e: LiveEvent) => handlers.forEach((h) => h(e));
