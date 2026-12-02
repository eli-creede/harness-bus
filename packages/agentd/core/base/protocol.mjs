import { join } from 'node:path';
import { DATA_DIR } from './data-dir.mjs';

export const PROTOCOL = 3;
export const PIPE_NAME = process.env.AGENTD_PIPE || (process.platform === 'win32' ? '\\\\.\\pipe\\pi-agentd' : join(DATA_DIR, 'agentd.sock'));
export const PORT = process.env.AGENTD_PORT ? Number(process.env.AGENTD_PORT) : null;
export const ENDPOINT_FILE = join(DATA_DIR, 'agentd.endpoint.json');
