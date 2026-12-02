import { addPiProvider, agentDir, listPiProviders, removePiProvider } from '../../core/pi/index.mjs';
import { testLlm } from '../../core/dispatcher/index.mjs';
import * as projects from '../../core/projects/index.mjs';
import { DISPATCHER_ID, anyDispatcherBusy, getDispatcher, handoffs, resetSessionHealth, restartRunningDispatchers } from '../dispatchers.mjs';

export function dispatcherOps(ctx) {
  return {
    'handoff.propose': (a) => handoffs.propose(a),

    'handoff.list': (a) => handoffs.list(a),

    'handoff.generate': (a) => handoffs.generate(a),

    'handoff.apply': (a) => handoffs.apply(a),

    'handoff.cancel': (a) => handoffs.cancel(a),

    'dispatcher.state': ({ project } = {}) => getDispatcher(project).state(),

    'dispatcher.models': ({ project } = {}) => getDispatcher(project).models(),

    'dispatcher.setModel': ({ project, value }) => getDispatcher(project).setModel(value),

    'dispatcher.setThinking': ({ project, level }) => getDispatcher(project).setThinking(level),

    'dispatcher.prompt': ({ project, message }) => getDispatcher(project).prompt(message),

    'dispatcher.abort': ({ project } = {}) => getDispatcher(project).abort(),

    'dispatcher.dequeue': ({ project, index }) => getDispatcher(project).dequeue(index),

    'dispatcher.clearQueue': ({ project } = {}) => getDispatcher(project).clearQueue(),

    'dispatcher.promote': ({ project, index }) => getDispatcher(project).promote(index),

    'dispatcher.new': async ({ project } = {}) => {
      const r = await getDispatcher(project).newSession();
      if (project) resetSessionHealth(`${project}${projects.SEP}${DISPATCHER_ID}`);
      return r;
    },

    'dispatcher.sessions': ({ project } = {}) => getDispatcher(project).sessions(),

    'dispatcher.deleteSession': ({ project, sessionFile }) => getDispatcher(project).deleteSession(sessionFile),

    'dispatcher.renameSession': ({ project, sessionFile, label }) => getDispatcher(project).renameSession(sessionFile, label),

    'dispatcher.use': ({ project, sessionFile }) => getDispatcher(project).switchSession(sessionFile),

    'dispatcher.messages': ({ project } = {}) => getDispatcher(project).messages(),

    'dispatcher.restart': ({ project } = {}) => getDispatcher(project).restart(),

    'dispatcher.customModels': () => ({ agentDir: agentDir(), ...listPiProviders() }),

    'dispatcher.addModel': async (spec) => {
      if (anyDispatcherBusy()) throw new Error('a dispatcher is working on a prompt; abort it first');
      const written = addPiProvider(spec);
      return { ...written, dispatchers: await restartRunningDispatchers() };
    },

    'dispatcher.testModel': ({ provider }) => testLlm(provider),

    'dispatcher.removeModel': async ({ provider, modelIds }) => {
      if (anyDispatcherBusy()) throw new Error('a dispatcher is working on a prompt; abort it first');
      const removed = removePiProvider(provider, modelIds);
      return { ...removed, dispatchers: await restartRunningDispatchers() };
    },
  };
}
