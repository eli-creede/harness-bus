import { getDriver } from '@harness-bus/drivers';

export const piMcpServers = (list = []) => getDriver('pi').mcpServers(list);

const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;

const pairs = (v, what) => {
  if (v == null) return [];
  const list = Array.isArray(v) ? v : Object.entries(v).map(([name, value]) => ({ name, value }));
  return list.map((p) => {
    if (typeof p?.name !== 'string' || !p.name || typeof p.value !== 'string') throw new Error(`${what} must be {name, value} strings`);
    return { name: p.name, value: p.value };
  });
};

export function cleanMcpServers(list) {
  if (list == null || (Array.isArray(list) && !list.length)) return [];
  if (!Array.isArray(list)) throw new Error('mcpServers must be a list');
  const seen = new Set();
  return list.map((s, i) => {
    const where = `mcpServers[${i}]`;
    if (!s || typeof s !== 'object') throw new Error(`${where} must be an object`);
    if (!NAME_RE.test(String(s.name ?? ''))) throw new Error(`${where}.name must be 1-32 letters, digits, "_" or "-"`);
    if (seen.has(s.name)) throw new Error(`${where}.name "${s.name}" is used twice`);
    seen.add(s.name);
    if (s.type === 'http' || (s.url && !s.command)) {
      if (typeof s.url !== 'string' || !/^https?:\/\//.test(s.url)) throw new Error(`${where}.url must be an http(s) URL`);
      return { type: 'http', name: s.name, url: s.url, headers: pairs(s.headers, `${where}.headers`) };
    }
    if (typeof s.command !== 'string' || !s.command.trim()) throw new Error(`${where}.command is required`);
    const args = s.args ?? [];
    if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) throw new Error(`${where}.args must be a list of strings`);
    return { name: s.name, command: s.command, args, env: pairs(s.env, `${where}.env`) };
  });
}

export const mcpServersOf = (spec) => cleanMcpServers(typeof spec?.mcpServers === 'function' ? spec.mcpServers() : spec?.mcpServers);

export const acpMcpServers = mcpServersOf;

export const describeMcpServers = (list) =>
  cleanMcpServers(list).map((s) => ({ name: s.name, kind: s.type === 'http' ? 'http' : 'stdio' }));
