import '../lib/isolate.mjs';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { projectDir, PROJECTS_DIR } = await import('../../core/base/index.mjs');
const { fitReply } = await import('../../core/records/reply.mjs');
const { check } = await import('../lib/scheduler.mjs');

console.log('\n=== reply size ===\n');

const short = 'x'.repeat(5000);
const RESULTS = join(projectDir('shop'), 'results');
const a = fitReply('shop~e-job-a', short, 6000);
check('a short reply passes through', a.text === short && a.file === null && a.omitted === 0);

const long = `START-${'m'.repeat(40_000)}-END`;
const b = fitReply('shop~e-job-b', long, 6000);
check('a long reply keeps its start', b.text.startsWith('START-'));
check('and its end', b.text.endsWith('-END'));
check('it says how much was left out', b.text.includes(`${b.omitted} characters omitted`) && b.omitted > 30_000, String(b.omitted));
check('the full text is saved', b.file && readFileSync(b.file, 'utf8') === long);
check('and the path is in the message', b.text.includes(b.file));

const huge = fitReply('shop~e-job-c', 'z'.repeat(5_000_000), 6000);
check('the result is bounded however long the reply is', huge.text.length < 6000 + 500, `${huge.text.length} chars from 5,000,000`);

check('the full text is in results/ of the project', b.file.startsWith(RESULTS));
for (let i = 0; i < 205; i++) fitReply(`shop~e-many-${i}`, 'q'.repeat(7000), 6000);
check('saved replies are pruned', readdirSync(RESULTS).length <= 200, `${readdirSync(RESULTS).length} files`);
check('the newest ones are kept', existsSync(join(RESULTS, 'shop_e-many-204.md')));

mkdirSync(PROJECTS_DIR, { recursive: true });
writeFileSync(projectDir('blocked'), 'not a folder');
const d = fitReply('blocked~e-job-d', long, 6000);
check('an unwritable folder still trims', d.file === null && d.text.length < 7000 && d.text.endsWith('-END'));

console.log(process.exitCode ? '\n=> ✗ REPLY SIZE BROKEN' : '\n=> ✓ REPLY SIZE OK');
process.exit(process.exitCode ?? 0);
