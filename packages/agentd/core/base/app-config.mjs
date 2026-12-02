import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIG_FILE = process.env.AGENTD_CONFIG || join(ROOT, 'agentd.config.json');

function load() {
  try {
    if (existsSync(CONFIG_FILE)) return JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) ?? {};
  } catch (err) {
    process.stderr.write(`[agentd] agentd.config.json unreadable, ignoring: ${err.message}\n`);
  }
  return {};
}

export const CONFIG = load();

export const TOOL_CALL_AS_TEXT = /<｜DSML｜|<\/?function(?:=|_calls)|<parameter=|<\/parameter>|<\|tool_call/;
