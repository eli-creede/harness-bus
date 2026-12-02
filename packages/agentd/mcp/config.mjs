import { PROJECT_SEP } from '../client/index.mjs';

export const SERVER_INFO = { name: 'harness-bus', version: '1.1.0' };
export const DEFAULT_PROTOCOL = '2024-11-05';
export const SEP = PROJECT_SEP;

export function parseCliArgs(argv, env = process.env) {
  let defaultProject = env.AGENTD_PROJECT || null;
  let lockProject = env.AGENTD_LOCK_PROJECT === '1';
  let mode = (env.HARNESS_BUS_MCP_MODE || env.SPECLOCK_MCP_MODE || '').trim().toLowerCase() || null;
  let maxDepthRaw = env.HARNESS_BUS_MAX_DEPTH ?? env.SPECLOCK_MAX_DEPTH ?? null;
  let defaultCwd = env.HARNESS_BUS_DEFAULT_CWD || env.SPECLOCK_DEFAULT_CWD || null;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--project' && argv[i + 1]) {
      defaultProject = argv[++i].trim() || null;
    } else if (a.startsWith('--project=')) {
      defaultProject = a.slice('--project='.length).trim() || null;
    } else if (a === '--lock-project') {
      lockProject = true;
    } else if (a === '--mode' && argv[i + 1]) {
      mode = argv[++i].trim().toLowerCase() || null;
    } else if (a.startsWith('--mode=')) {
      mode = a.slice('--mode='.length).trim().toLowerCase() || null;
    } else if (a === '--lite') {
      mode = 'lite';
    } else if (a === '--full') {
      mode = 'full';
    } else if (a === '--max-depth' && argv[i + 1]) {
      maxDepthRaw = argv[++i].trim();
    } else if (a.startsWith('--max-depth=')) {
      maxDepthRaw = a.slice('--max-depth='.length).trim();
    } else if (a === '--cwd' && argv[i + 1]) {
      defaultCwd = argv[++i].trim() || null;
    } else if (a.startsWith('--cwd=')) {
      defaultCwd = a.slice('--cwd='.length).trim() || null;
    }
  }

  const parsedDepth = Number(maxDepthRaw);
  const maxDepth = Number.isFinite(parsedDepth) && parsedDepth >= 0 ? Math.floor(parsedDepth) : 1;
  const rawCaller = env.HARNESS_BUS_MANAGED_AGENT || env.SPECLOCK_MANAGED_AGENT;
  const callerAgent = rawCaller ? String(rawCaller).trim() : null;
  const effectiveMode = mode === 'lite' || mode === 'full' ? mode : callerAgent ? 'lite' : 'full';
  return { defaultProject, lockProject, mode: effectiveMode, explicitMode: mode, maxDepth, defaultCwd, callerAgent };
}

export const CLI_CFG = parseCliArgs(process.argv.slice(2));
