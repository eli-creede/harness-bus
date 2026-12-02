import * as projects from '../../core/projects/index.mjs';
import { getDispatcher } from '../dispatchers.mjs';
import { pool } from '../../core/pool/index.mjs';
import { discoverProviderModels, getProvider, listProviders, providerClis, providerSupport, removeProvider, saveProvider, testProviderAll } from '../../core/providers/index.mjs';

function usedBy(id, type) {
  return [...pool.values()]
    .filter((a) => (typeof a.spec.provider === 'function' ? a.spec.provider() : a.spec.provider)?.id === id && (!type || a.type === type))
    .map((a) => a.name)
    .concat(!type || type === 'pi' ? projects.dispatcherProviders().filter((d) => d.provider.id === id).map((d) => `dispatcher:${d.project}`) : []);
}

const testing = new Map();

export function providerOps(_ctx) {
  return {
    'provider.list': () => ({
      providers: listProviders().map((p) => ({ ...p, support: providerSupport(p), usedBy: usedBy(p.id) })),
      clis: providerClis(),
    }),

    'provider.discover': (spec) => discoverProviderModels(spec),

    'provider.save': async (spec) => {
      const before = Array.isArray(spec.types) ? listProviders().find((p) => p.id === spec.id) : null;
      for (const type of before?.types.filter((t) => !spec.types.includes(t)) ?? []) {
        const using = usedBy(spec.id, type);
        if (using.length) throw new Error(`${type} cannot be taken off: still used by ${using.join(', ')}; change those executors first`);
      }
      const saved = saveProvider(spec);
      const restarted = [];
      const waiting = [];
      for (const d of projects.dispatcherProviders().filter((x) => x.provider.id === spec.id)) {
        const disp = getDispatcher(d.project);
        if (!disp.child) continue;
        if (disp.busy) waiting.push(d.project);
        else {
          await disp.restart().catch(() => {});
          restarted.push(d.project);
        }
      }
      return { ...saved, dispatchersRestarted: restarted, dispatchersBusy: waiting };
    },

    'provider.remove': ({ id }) => {
      const using = usedBy(id);
      if (using.length) throw new Error(`still used by: ${using.join(', ')}; change those executors first`);
      return removeProvider(id);
    },

    'provider.test': async ({ id, model, types }) => {
      getProvider(id);
      const key = `${id}|${model ?? ''}|${(types ?? []).join()}`;
      if (!testing.has(key)) {
        const run = testProviderAll(id, { model, types }).finally(() => testing.delete(key));
        testing.set(key, run);
      }
      return testing.get(key);
    },
  };
}
