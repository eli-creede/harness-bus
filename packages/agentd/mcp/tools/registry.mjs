import { CLI_CFG } from '../config.mjs';
import { delegateTools } from './delegate.mjs';
import { instanceTools } from './instances.mjs';
import { projectTools } from './projects.mjs';
import { runTools } from './run.mjs';
import { sessionTools } from './sessions.mjs';

export const TOOLS = [
  ...projectTools.slice(0, 3),
  ...instanceTools,
  ...projectTools.slice(3),
  ...sessionTools,
  ...delegateTools,
  ...runTools,
];

export const LITE_TOOL_NAMES = new Set([
  'agent_catalog',
  'agent_delegate',
  'agent_fanout',
  'agent_overview',
  'agent_wait_any',
  'agent_tail',
  'agent_queue',
]);

export function activeTools(cfg = CLI_CFG) {
  // Child executor spawned by agentd with default single-hop limit: expose zero tools so child CLIs spend zero
  // prompt tokens on MCP schemas and cannot recursively delegate or deadlock the pool.
  if (cfg.callerAgent && cfg.maxDepth <= 1) return [];
  if (cfg.mode === 'lite') return TOOLS.filter((t) => LITE_TOOL_NAMES.has(t.name));
  return TOOLS;
}
