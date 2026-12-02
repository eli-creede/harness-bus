import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStdioServer } from './stdio.mjs';

export { parseCliArgs } from './config.mjs';
export { TOOLS, activeTools } from './tools/index.mjs';
export { handleRpcMessage, startStdioServer } from './stdio.mjs';

const isMain = Boolean(process.argv[1]) && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (isMain) startStdioServer();
