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
      text = stripComments(readFileSync(join(CONTEXTS, name), 'utf8'));
    } catch {
    }
    cache.set(name, text);
  }
  return cache.get(name);
}

export const executorRules = () => load('executor.md');
