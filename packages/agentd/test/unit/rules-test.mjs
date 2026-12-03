import '../lib/isolate.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executorRules, executorRulesFor, getRole, listRoles } from '../../core/prompts/index.mjs';
import { check } from '../lib/scheduler.mjs';

console.log('\n=== rules & built-in roles ===\n');

const base = executorRules();
check('executor base rules exist and contain no editor comments', base.length > 100 && !base.includes('<!--'));
check('executor base rules cover boundaries and reporting', base.includes('## 基本边界') && base.includes('## 汇报规范'));
check('executor base rules warn against hanging dev servers', /--watch|tail -f|长驻进程/.test(base));

const roles = listRoles();
const expected = ['architect', 'coder', 'debugger', 'researcher', 'reviewer', 'tester'];
check(
  'six official built-in roles are available',
  expected.every((id) => roles.some((r) => r.id === id && r.source === 'builtin')),
  roles.map((r) => r.id).join(', '),
);

const rev = getRole('reviewer');
check('reviewer role carries name, description, preferred CLI, and prompt', Boolean(rev?.name && rev?.role && rev?.type && rev?.prompt.length > 40));

const composed = executorRulesFor('reviewer');
check('executorRulesFor merges base executor rules with role prompt', composed.includes('## 基本边界') && composed.includes(rev.prompt));

const wsTmp = mkdtempSync(join(tmpdir(), 'hbus-role-ws-'));
try {
  const wsRoles = join(wsTmp, '.harness-bus', 'roles');
  mkdirSync(wsRoles, { recursive: true });
  writeFileSync(join(wsRoles, 'reviewer.md'), '---\nname: 本地审查员\nrole: 项目专属安全审查\ntype: codex\n---\n\n仅关注本项目鉴权与越权问题。\n', 'utf8');
  const localRev = getRole('reviewer', { cwd: wsTmp });
  check('workspace .harness-bus/roles overrides built-in role with highest precedence', localRev?.source === 'workspace' && localRev?.type === 'codex' && localRev?.prompt.includes('鉴权'));
} finally {
  rmSync(wsTmp, { recursive: true, force: true });
}

console.log(process.exitCode ? '\n=> ✗ RULES BROKEN' : '\n=> ✓ RULES OK');
process.exit(process.exitCode ?? 0);
