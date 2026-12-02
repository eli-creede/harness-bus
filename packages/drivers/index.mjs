import agy from './agy.mjs';
import claude from './claude.mjs';
import codex from './codex.mjs';
import dsh from './dsh.mjs';
import kimi from './kimi.mjs';
import mcode from './mcode.mjs';
import opencode from './opencode.mjs';
import pi from './pi.mjs';

export const drivers = { mcode, dsh, opencode, claude, codex, pi, kimi, agy };
export const driverTypes = Object.keys(drivers);
export const getDriver = (type) => drivers[type] ?? null;

export function wantedPackages() {
  const byName = new Map();
  for (const d of Object.values(drivers)) {
    for (const p of d.packages) {
      const row = byName.get(p.name) ?? { name: p.name, version: p.version, types: [] };
      if (row.version !== p.version) throw new Error(`drivers disagree on ${p.name}: ${row.version} and ${p.version}`);
      row.types.push(d.type);
      byName.set(p.name, row);
    }
  }
  return [...byName.values()];
}

export function wantedBinaries() {
  const byName = new Map();
  for (const d of Object.values(drivers)) {
    for (const b of d.binaries ?? []) {
      const row = byName.get(b.name) ?? { name: b.name, version: b.version, types: [] };
      if (row.version !== b.version) throw new Error(`drivers disagree on ${b.name}: ${row.version} and ${b.version}`);
      row.types.push(d.type);
      byName.set(b.name, row);
    }
  }
  return [...byName.values()];
}

export { piMcpServers } from './pi.mjs';
export { FAKE_MCP_PATH, PROBE_IDS, probeDriver } from './probes/index.mjs';
export { applyProvider, checkEndpoint, discoverModels, providerProtocolOf, removeGlobalProvider, scrub, syncGlobalProvider, testProvider } from './probes/provider.mjs';
export { dshFolderName, dshSessions } from './dsh-sessions.mjs';
