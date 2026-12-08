import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAuthCli } from './auth.mjs';
import { AGENTD_ROOT, KNOWN_FLAGS, callerMeta, findMissingValueFlag, isManagedCliEnv, managedBlockedLabel, maxPositionals, parseArgv, readStdinText, withDaemon } from './common.mjs';
import { runDispatchCli } from './dispatch.mjs';
import { helpText, subHelpText } from './help.mjs';
import { runLifecycleCli } from './lifecycle.mjs';
import { runManageCli } from './manage.mjs';
import { runProviderCli } from './provider.mjs';
import { PACKAGE_NAME, maybeNotifyUpdate } from './update.mjs';

export { helpText, parseArgv };

const FALLBACK_VERSION = '0.2.4';

function readCurrentVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(AGENTD_ROOT, 'package.json'), 'utf8'));
    return pkg.version || FALLBACK_VERSION;
  } catch {
    return FALLBACK_VERSION;
  }
}

export async function runCli(
  argv = process.argv.slice(2),
  io = { out: (s) => process.stdout.write(`${s}\n`), err: (s) => process.stderr.write(`${s}\n`) },
) {
  const { positionals, flags } = parseArgv(argv);
  const cmd = positionals[0];
  const asJson = Boolean(flags.json);
  const code = await dispatchCli(positionals, flags, io);
  if (code === 0 && !asJson && cmd) {
    const notice = maybeNotifyUpdate({ currentVersion: readCurrentVersion(), command: cmd, asJson });
    if (notice) io.out(`\n${notice}`);
  }
  return code;
}

// Commands that take no positional argument at all; anything else is a typo that used to
// be swallowed silently (e.g. "hbus doctor stop" quietly ran a plain health check).
const NO_POSITIONAL_COMMANDS = new Set(['list', 'ps', 'logs', 'restart', 'stop', 'uninstall', 'init', 'upgrade', 'ui', 'version']);

// Only used to turn "you probably meant the top-level command" into an actionable hint.
const TOP_LEVEL_COMMANDS = new Set([
  'list',
  'models',
  'run',
  'fanout',
  'tail',
  'wait',
  'cancel',
  'thread',
  'init',
  'upgrade',
  'ps',
  'ui',
  'provider',
  'role',
  'doctor',
  'logs',
  'restart',
  'stop',
  'uninstall',
  'version',
  'help',
]);

function flagLabel(name) {
  return TOP_LEVEL_COMMANDS.has(name) ? `--${name}（如需执行该命令请写成 "hbus ${name}"）` : `--${name}`;
}

function positionalHint(name) {
  return TOP_LEVEL_COMMANDS.has(name) ? `如需执行该命令请写成 "hbus ${name}"；` : '';
}

async function dispatchCli(positionals, flags, io) {
  const cmd = positionals[0];
  const rest = positionals.slice(1);
  const asJson = Boolean(flags.json);
  const print = (val, formatted) => io.out(asJson ? JSON.stringify(val, null, 2) : formatted);

  const unknownFlags = Object.keys(flags).filter((k) => !KNOWN_FLAGS.has(k));
  if (unknownFlags.length) {
    io.err(`未知参数: ${unknownFlags.map(flagLabel).join(', ')}。运行 "hbus --help" 查看可用参数。`);
    return 2;
  }

  if (cmd && NO_POSITIONAL_COMMANDS.has(cmd) && rest.length) {
    const extra = String(rest[0]);
    io.err(`未知参数: "${extra}"。${positionalHint(extra)}hbus ${cmd} 不接受位置参数；运行 "hbus --help" 查看用法。`);
    return 2;
  }

  const positionalLimit = maxPositionals(cmd, rest);
  if (positionalLimit !== undefined && rest.length > positionalLimit) {
    const extra = String(rest[positionalLimit]);
    io.err(`未知参数: "${extra}"。hbus ${cmd} 最多接受 ${positionalLimit} 个位置参数；运行 "hbus ${cmd} --help" 查看用法。`);
    return 2;
  }

  if (cmd === 'doctor' && rest.length > (flags.probe ? 1 : 0)) {
    const extra = String(rest[flags.probe ? 1 : 0]);
    const tail = flags.probe ? 'hbus doctor --probe 最多接受一个 CLI 名称。' : 'hbus doctor 不接受位置参数（探测单个 CLI 请用 "hbus doctor --probe <cli>"）。';
    io.err(`未知参数: "${extra}"。${positionalHint(extra)}${tail}`);
    return 2;
  }

  if ((flags.version || cmd === 'version') && !flags.help) {
    io.out(`${PACKAGE_NAME} ${readCurrentVersion()}`);
    return 0;
  }

  if (!cmd || flags.help || cmd === 'help') {
    const topic = cmd === 'help' ? rest[0] || (flags.help ? 'help' : null) : cmd;
    const sub = topic ? subHelpText(topic) : null;
    if (cmd === 'help' && topic && !sub) io.err(`未知帮助主题: "${topic}"。以下是全部命令：`);
    io.out(sub || helpText());
    return 0;
  }

  const missingFlag = findMissingValueFlag(flags);
  if (missingFlag) {
    io.err(`参数 --${missingFlag} 缺少取值。`);
    return 2;
  }

  if (isManagedCliEnv()) {
    const blocked = managedBlockedLabel(cmd, rest);
    if (blocked) {
      io.err(`受管子代理不允许执行 "${blocked}"，请由用户本人或宿主代理确认后执行。`);
      return 1;
    }
  }

  if (cmd === 'provider') {
    return runProviderCli({ rest, flags, io, print, withDaemon, callerMeta, readStdin: readStdinText });
  }

  const ctx = { cmd, rest, flags, io, print, readCurrentVersion };
  for (const handler of [runAuthCli, runDispatchCli, runManageCli, runLifecycleCli]) {
    const result = await handler(ctx);
    if (result !== null) return result;
  }

  io.err(`未知子命令: "${cmd}"。运行 "hbus --help" 查看可用命令。`);
  return 2;
}
