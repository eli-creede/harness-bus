import { CLI_CFG, SEP } from '../config.mjs';
import { callDaemon, findSession, okText, projectProp, resolveAgentKey, resolveProject } from '../context.mjs';

export const sessionTools = [
  {
    name: 'agent_sessions',
    description: 'List stored conversations (sessions) for one executor or all executors in the project.',
    inputSchema: {
      type: 'object',
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Optional executor id. Omit to list sessions across all executors in the project.' },
        limit: { type: 'number', description: 'Max sessions per executor. Default 20.' },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const limit = args.limit ?? 20;
      let keys;
      if (args.agent) {
        keys = [await resolveAgentKey(args.agent, args.project, cfg)];
      } else {
        const project = await resolveProject(args.project, cfg);
        const { agents } = await callDaemon('agents', { project });
        keys = agents.map((a) => a.name);
      }
      const blocks = [];
      for (const key of keys) {
        const shortName = key.split(SEP)[1] ?? key;
        const { sessions } = await callDaemon('sessions', { agent: key });
        const rows = sessions.slice(0, limit).map((s, i) => {
          const mark = s.active ? '*' : ' ';
          const when = s.updatedAt ? s.updatedAt.slice(0, 19).replace('T', ' ') : '-';
          return `${mark} ${String(i + 1).padStart(2)}. ${s.label || s.title || '(untitled)'}   ${s.sessionId}   (${when})`;
        });
        blocks.push(`### ${shortName} (${sessions.length} session(s))\n${rows.join('\n') || '(none)'}`);
      }
      return okText(blocks.join('\n\n') || 'No executors found.');
    },
  },
  {
    name: 'agent_session_new',
    description:
      'Start a brand-new, empty conversation on an executor and make it active. Optionally clean up previous non-active sessions at the same time (useful when advancing to a new benchmark generation).',
    inputSchema: {
      type: 'object',
      required: ['agent'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        label: { type: 'string', description: 'Optional name for the new session (e.g. Gen-2).' },
        clearOld: {
          type: 'boolean',
          description: 'If true, automatically delete all previous non-active sessions on this executor after switching to the new one. Default false.',
        },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const key = await resolveAgentKey(args.agent, args.project, cfg);
      const label = args.label ? String(args.label).trim() : undefined;
      const r = await callDaemon('new', { agent: key, label });
      let deleted = 0;
      if (args.clearOld && r.sessionId && !r.queued) {
        const { sessions } = await callDaemon('sessions', { agent: key });
        for (const s of sessions) {
          if (s.sessionId !== r.sessionId && !s.active) {
            await callDaemon('deleteSession', { agent: key, sessionId: s.sessionId }).catch(() => {});
            deleted += 1;
          }
        }
      }
      if (r.queued) return okText(`${args.agent}: busy — queued opening new session${label ? ` "${label}"` : ''} after current task.`);
      return okText(
        `${args.agent}: opened new active session${label ? ` "${label}"` : ''} (${r.sessionId})${deleted ? `, cleaned up ${deleted} old session(s)` : ''}.`,
      );
    },
  },
  {
    name: 'agent_session_use',
    description: 'Switch an executor to an existing conversation by its label or sessionId.',
    inputSchema: {
      type: 'object',
      required: ['agent', 'session'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        session: { type: 'string', description: 'Session label or sessionId.' },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const key = await resolveAgentKey(args.agent, args.project, cfg);
      const target = await findSession(key, args.session);
      const r = await callDaemon('use', { agent: key, sessionId: target.sessionId });
      return okText(
        `${args.agent}: switched to "${target.label || target.title || target.sessionId}" (${target.sessionId})${r?.queued ? ' (queued behind running task)' : ''}.`,
      );
    },
  },
  {
    name: 'agent_session_rename',
    description: 'Rename the active conversation (or a named conversation) of an executor.',
    inputSchema: {
      type: 'object',
      required: ['agent', 'label'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        label: { type: 'string', description: 'New session label.' },
        session: { type: 'string', description: 'Optional session label or sessionId to rename (defaults to active session).' },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const key = await resolveAgentKey(args.agent, args.project, cfg);
      const sessionId = args.session ? (await findSession(key, args.session)).sessionId : undefined;
      const r = await callDaemon('rename', { agent: key, sessionId, label: String(args.label).trim() });
      return okText(`${args.agent}: session ${r.sessionId} renamed to "${r.label}".`);
    },
  },
  {
    name: 'agent_session_delete',
    description: 'Delete (hide) an unneeded non-active conversation of an executor by its label or sessionId.',
    inputSchema: {
      type: 'object',
      required: ['agent', 'session'],
      properties: {
        project: projectProp,
        agent: { type: 'string', description: 'Executor id.' },
        session: { type: 'string', description: 'Session label or sessionId to delete.' },
      },
    },
    async handler(args, cfg = CLI_CFG) {
      const key = await resolveAgentKey(args.agent, args.project, cfg);
      const target = await findSession(key, args.session);
      await callDaemon('deleteSession', { agent: key, sessionId: target.sessionId });
      return okText(`${args.agent}: deleted session "${target.label || target.title || target.sessionId}" (${target.sessionId}).`);
    },
  },
];
