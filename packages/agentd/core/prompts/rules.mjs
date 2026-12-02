import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONTEXTS = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), 'contexts');
const cache = new Map();

export const stripComments = (text) => String(text).replace(/<!--[\s\S]*?-->/g, '').trim();

function load(name) {
  if (!cache.has(name)) {
    let text = '';
    try {
      text = readFileSync(join(CONTEXTS, name), 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim();
    } catch {
    }
    cache.set(name, text);
  }
  return cache.get(name);
}

export const dispatcherRules = () => load('project.md');
export const executorRules = () => load('executor.md');

const SPEC_ROLES = new Set(['requirements', 'executor', 'tester', 'scanner']);
export const isSpecRole = (role) => SPEC_ROLES.has(role);
export const specRules = (role) => (SPEC_ROLES.has(role) ? [load('spec/common.md'), load(`spec/${role}.md`)].filter(Boolean).join('\n\n') : '');

function fresh(name) {
  try {
    return readFileSync(join(CONTEXTS, name), 'utf8').replace(/<!--[\s\S]*?-->/g, '').trim();
  } catch {
    throw new Error(`the handoff prompt contexts/${name} is missing`);
  }
}

export const handoffWritePrompt = () => fresh('handoff-write.md');

export const handoffStartPrompt = (doc) => fresh('handoff-start.md').replace('{{doc}}', () => doc);

export const rosterPrompt = (roster) => fresh('roster.md').replace('{{roster}}', () => roster);
