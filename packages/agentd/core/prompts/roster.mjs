import { rosterPrompt } from './rules.mjs';

const SPEC_MEANING = {
  requirements: 'requirements (writes change requests and submits the commits that change the spec)',
  executor: 'executor (implements work items from the spec)',
  tester: 'tester (independently verifies implemented work items)',
  scanner: 'scanner (reads the spec and only gives advice)',
};

function sessionsText(i) {
  const names = Array.isArray(i.sessionNames) ? i.sessionNames : [];
  if (names.length) return `, conversations: ${names.map((s) => `"${s.label}"${s.active ? ' (current)' : ''}`).join(', ')}`;
  return i.sessionLabel ? `, conversation "${i.sessionLabel}"` : '';
}

export function formatRoster(instances) {
  if (!Array.isArray(instances) || !instances.length) return '';
  return instances
    .map((i) => {
      const state = i.busy ? 'busy' : i.alive ? 'alive' : 'idle';
      const wait = i.waiting ? ` (waiting ${i.waiting})` : '';
      const llm = i.provider ? `, llm ${i.provider.id}/${i.provider.model}` : i.model ? `, llm ${i.model}` : '';
      const tpl = i.template ? `, template ${i.template}` : '';
      const ctx = i.context?.percent != null ? `, ctx ${i.context.percent}%${i.compactions ? ` (${i.compactions}c)` : ''}` : i.compactions ? `, compactions ${i.compactions}` : '';
      const role = i.role ? `, role: ${i.role}` : '';
      const spec = i.spec ? `, spec library: ${SPEC_MEANING[i.spec] ?? i.spec}` : '';
      const unstable = i.unstable
        ? '\n  ! UNSTABLE: its process had to be killed several times lately; it refuses tasks until a person recovers it. Do not send it work.'
        : '';
      const interrupted = i.interrupted
        ? `\n  ! INTERRUPTED: its last task (${i.interrupted.startedAt}${i.interrupted.prompt ? `, "${String(i.interrupted.prompt).slice(0, 80)}"` : ''}) was cut off when the daemon stopped, so it may have done only part of it. Check its files before deciding whether to send the task again, and tell the user.`
        : '';
      return `- ${i.id} [${i.type}] ${state}${wait}${llm}${tpl}, dir ${i.cwd ?? '(base)'}${ctx}${sessionsText(i)}${role}${spec}${unstable}${interrupted}`;
    })
    .join('\n');
}

export function rosterBlock(instances) {
  const body = formatRoster(instances);
  return body ? rosterPrompt(body) : '';
}
