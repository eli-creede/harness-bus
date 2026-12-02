export interface Context {
  percent: number | null;
  used?: number;
  size?: number;
}

export interface ProviderSupport {
  type: string;
  label: string;
  supported: boolean;
  protocol?: 'anthropic' | 'openai';
  scope?: 'process' | 'global';
  enabled?: boolean;
  reason?: string | null;
}

export interface ProviderCli {
  type: string;
  label: string;
  protocol: 'anthropic' | 'openai';
  scope: 'process' | 'global';
}

export interface Provider {
  id: string;
  name: string;
  keyHint: string;
  endpoints: { anthropic?: string; openai?: string };
  models: string[];
  contexts?: Record<string, number>;
  types: string[];
  support: ProviderSupport[];
  usedBy: string[];
}

export interface ProviderTestResult {
  type: string;
  ok: boolean;
  skipped?: string;
  detail: string;
  ms: number;
}

export interface ProviderTest {
  id: string;
  model: string;
  endpoints: Record<string, { ok: boolean; status: number | null; detail: string; ms: number }>;
  results: ProviderTestResult[];
}

export interface Preset {
  id: string;
  name: string;
  description: string;
  dispatcherPrompt: string;
  executorPrompt: string;
  builtIn: boolean;
  modified: boolean;
  updatedAt?: string;
  usedBy?: { id: string; name: string }[];
}

export type PromptMode = 'inherit' | 'append' | 'override';

export interface ProjectPrompts {
  dispatcherMode: PromptMode;
  dispatcherPrompt: string;
  executorMode: PromptMode;
  executorPrompt: string;
}

export interface Template {
  id: string;
  name: string;
  role: string;
  dir: string;
  type: string;
  model: string;
  spec?: SpecRole | '';
  preset?: string;
  prompt: string;
  usedBy?: { project: string; id: string }[];
}

export type SpecRole = 'requirements' | 'executor' | 'tester' | 'scanner';

export interface Member {
  key: string;
  id: string;
  type: string;
  dir: string;
  role: string | null;
  template?: string | null;
  spec?: SpecRole | null;
  model: string | null;
  provider?: { id: string; model: string } | null;
  preferModel: string | null;
  preferEffort?: string | null;
  preferSession: string | null;
  sessionLabel?: string | null;
  alive: boolean;
  busy: boolean;
  unstable?: boolean;
  waiting?: number;
  waitingJobs?: { jobId: string; text: string; at: number; priority?: boolean }[];
  activity?: { startedAt: number; tool: string | null; toolCalls: number; openTools: number;  quietSince?: number | null; thinking?: number } | null;
  interrupted?: { jobId: string; startedAt: string; prompt: string | null } | null;
  lastError?: string | null;
  context?: Context | null;
  compactAt?: number | null;
  canCompact?: boolean;
  compactions?: number;
}

export interface DispatcherInfo {
  alive: boolean;
  busy: boolean;
  queued?: string[];
  compactAt?: number | null;
  provider?: { id: string; model: string } | null;
  compactions?: number;
  context?: Context | null;
}

export interface Project {
  id: string;
  name: string;
  root: string;
  preset?: string;
  prompts?: ProjectPrompts;
  instances: Member[];
  dispatcher?: DispatcherInfo;
}

export interface Limits {
  alive: number;
  maxProcesses: number;
  idleMinutes: number;
}

export interface ProjectsResponse {
  projects: Project[];
  limits: Limits;
}

export interface ModelOption {
  value: string;
  name?: string;
}
export interface ModelCatalog {
  models: ModelOption[];
  default: string | null;
  effort?: { id: string; current: string | null; options: { value: string; name: string }[] } | null;
}
export interface DispatcherModels {
  models: ModelOption[];
  current: string | null;
  thinkingLevel?: string | null;
  thinkingLevels?: string[] | null;
  hiddenWithoutCredentials?: number;
}

export interface Session {
  sessionId: string;
  title?: string | null;
  label?: string | null;
  updatedAt?: string | null;
  active?: boolean;
}
export interface DispatcherSession extends Session {
  file: string;
}

export interface Llm {
  provider: string;
  baseUrl: string;
  models: { id: string }[];
}

export interface TranscriptEntry {
  seq: number;
  role: 'user' | 'assistant' | 'tool' | 'error' | 'thought';
  ts?: string;
  jobId?: string;
  input?: string | null;
  output?: string | null;
  chars?: number;
  text?: string;
  error?: string;
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  taskId?: string;
  attempt?: number;
  interrupted?: boolean;
  startedAt?: string;
  piece?: boolean;
}

export interface Turn {
  startedAt: number;
  phase: string;
}

export type Item =
  | { id: string; kind: 'user' | 'assistant' | 'error'; text: string; who?: string; live?: boolean; note?: string; tookMs?: number; tookLabel?: string; at?: number; ack?: boolean }
  | { id: string; kind: 'thought'; text: string; chars?: number; live?: boolean }
  | { id: string; kind: 'dispatch'; agent: string; prompt: string; state: 'run' | 'done' | 'fail';  bg?: boolean; jobId?: string; cancelled?: boolean; toolCallId?: string; attempt?: number; maxAttempts?: number; reply?: string; startedAt?: number; tookMs?: number; queued?: boolean; ahead?: number }
  | { id: string; kind: 'report'; text: string; heads: string[]; at?: number }
  | { id: string; kind: 'tool'; name: string; detail: string; result: boolean; toolCallId?: string; state?: 'run' | 'done' | 'fail'; startedAt?: number; endedAt?: number };
