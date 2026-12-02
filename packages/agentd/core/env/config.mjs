import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { driverTypes, getDriver } from '@harness-bus/drivers';
import { CONFIG } from '../base/index.mjs';
import { currentInstall, nodeBin } from './install.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
export const PI_ADAPTER_PATH = join(ROOT, 'pi-adapter', 'acp-adapter.mjs');

export const NODE_BIN = nodeBin();

function specFor(driver) {
  const launch = () => driver.launch(currentInstall(), { piAdapterPath: PI_ADAPTER_PATH });
  return {
    type: driver.type,
    label: driver.label,
    description: driver.description,
    driver,
    launch,
    get cmd() {
      return launch().cmd;
    },
    get args() {
      return launch().args;
    },
    get env() {
      return launch().env;
    },
    envFn: driver.envFn,
  };
}

export const AGENTS = Object.fromEntries(driverTypes.map((t) => [t, specFor(getDriver(t))]));

export const driverOf = getDriver;

export const IDLE_RUN_MS = Number(process.env.AGENTD_IDLE_RUN_MS) || (Number(CONFIG?.limits?.idleRunMin) > 0 ? Number(CONFIG.limits.idleRunMin) * 60_000 : 240_000);
export const STUCK_TOOL_MS = Number(process.env.AGENTD_STUCK_TOOL_MS) || (Number(CONFIG?.limits?.stuckToolMin) > 0 ? Number(CONFIG.limits.stuckToolMin) * 60_000 : 300_000);
export const MAX_RUN_MS = Number(process.env.AGENTD_MAX_RUN_MS) || 2 * 60 * 60_000;
export const CANCEL_GRACE_MS = Number(process.env.AGENTD_CANCEL_GRACE_MS) || 15_000;
export const START_ATTEMPTS = 3;

export const log = (...a) => process.stderr.write(`[agent-pool] ${a.join(' ')}\n`);

export { CONFIG };

export const FORCED_STOP_LIMIT = Number(CONFIG?.limits?.forcedStopLimit) || 3;
export const FORCED_STOP_WINDOW_MS = (Number(CONFIG?.limits?.forcedStopWindowMin) || 30) * 60_000;

export function defaultModelFor(type) {
  return CONFIG?.defaultModels?.[type] ?? null;
}

export function normPath(p) {
  return String(p ?? '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

export function flattenOptions(opts = []) {
  return opts.flatMap((o) =>
    Array.isArray(o.options) ? flattenOptions(o.options) : [{ value: o.value, name: o.name, description: o.description }],
  );
}

export const isEffortOption = (o) =>
  Boolean(o) && o.id !== 'model' && (o.category === 'thought_level' || /^(thinking|thought|effort|reasoning)/i.test(String(o.id ?? '')));

export function effortOf(configOptions) {
  const o = (configOptions ?? []).find(isEffortOption);
  if (!o) return null;
  return { id: o.id, current: o.currentValue ?? null, options: flattenOptions(o.options).map((x) => ({ value: x.value, name: x.name ?? x.value })) };
}
