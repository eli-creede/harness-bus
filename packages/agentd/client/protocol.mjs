import { existsSync, readFileSync } from 'node:fs';
import { ENDPOINT_FILE, PIPE_NAME, PORT, PROJECT_SEP, PROTOCOL } from '../core/base/index.mjs';

export { ENDPOINT_FILE, PIPE_NAME, PORT, PROJECT_SEP, PROTOCOL };

export function resolveEndpoint() {
  try {
    if (existsSync(ENDPOINT_FILE)) {
      const ep = JSON.parse(readFileSync(ENDPOINT_FILE, 'utf8'));
      if (ep?.transport === 'tcp' && ep.port) return { port: ep.port };
      if (ep?.transport === 'pipe' && ep.path) return { path: ep.path };
    }
  } catch {
  }
  if (PORT) return { port: PORT };
  return { path: PIPE_NAME };
}
