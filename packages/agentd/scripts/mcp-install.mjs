#!/usr/bin/env node
/**
 * One-command global MCP installer / status / uninstaller for local coding CLIs:
 *   node packages/agentd/scripts/mcp-install.mjs [--mode lite|full] [--max-depth 1] [--targets agy,claude,...]
 *   node packages/agentd/scripts/mcp-install.mjs --status
 *   node packages/agentd/scripts/mcp-install.mjs --uninstall
 */

import { installGlobalMcp, statusGlobalMcp, uninstallGlobalMcp } from '../mcp/install.mjs';

const argv = process.argv.slice(2);
let action = 'install';
let mode = 'lite';
let maxDepth = 1;
let onlyTargets = null;
let forceAll = false;
let preserveExistingEntry = false;

for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i];
  if (a === '--status') action = 'status';
  else if (a === '--uninstall' || a === '--remove') action = 'uninstall';
  else if (a === '--mode' && argv[i + 1]) mode = argv[++i].trim().toLowerCase();
  else if (a.startsWith('--mode=')) mode = a.slice('--mode='.length).trim().toLowerCase();
  else if (a === '--full') mode = 'full';
  else if (a === '--lite') mode = 'lite';
  else if (a === '--max-depth' && argv[i + 1]) maxDepth = Number(argv[++i]);
  else if (a.startsWith('--max-depth=')) maxDepth = Number(a.slice('--max-depth='.length));
  else if (a === '--targets' && argv[i + 1]) onlyTargets = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
  else if (a.startsWith('--targets=')) onlyTargets = a.slice('--targets='.length).split(',').map((s) => s.trim()).filter(Boolean);
  else if (a === '--all') forceAll = true;
  else if (a === '--keep-existing') preserveExistingEntry = true;
}

const rows =
  action === 'status'
    ? statusGlobalMcp({ onlyTargets })
    : action === 'uninstall'
      ? uninstallGlobalMcp({ onlyTargets })
      : installGlobalMcp({ mode, maxDepth, onlyTargets, forceAll, preserveExistingEntry });

console.log(`\n=== Harness Bus Cross-CLI MCP (${action}${action === 'install' ? `, mode=${mode}, maxDepth=${maxDepth}` : ''}) ===\n`);
for (const r of rows) {
  const badge = r.installed ? '✓ mounted' : '· unmounted';
  const act = r.action ? ` [${r.action}]` : '';
  const err = r.error ? ` (error: ${r.error})` : '';
  console.log(`  ${badge.padEnd(11)}  ${r.id.padEnd(9)}  ${r.label.padEnd(16)}${act}  -> ${r.configFile}${err}`);
}
console.log('');
