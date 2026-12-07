import { PACKAGE_NAME, buildUpgradeNpmArgs, detectInstallPrefix } from '../../cli/index.mjs';
import { winCmdSpec } from '../../cli/common.mjs';
import { check } from '../lib/scheduler.mjs';

console.log('\n=== upgrade install prefix ===\n');

check(
  'detects a POSIX npm global package prefix',
  detectInstallPrefix(`/usr/local/lib/node_modules/${PACKAGE_NAME}`, { platform: 'linux' }) === '/usr/local',
);
check(
  'detects a Windows npm global package prefix',
  detectInstallPrefix('C:\\Users\\Ada\\AppData\\Roaming\\npm\\node_modules\\@leavewhite9088\\harness-bus', { platform: 'win32' }) === 'C:\\Users\\Ada\\AppData\\Roaming\\npm',
);
check(
  'rejects source checkouts and other package paths',
  detectInstallPrefix('/workspace/harness-bus', { platform: 'linux' }) === null
    && detectInstallPrefix('/usr/local/node_modules/@leavewhite9088/harness-bus', { platform: 'linux' }) === null
    && detectInstallPrefix('C:\\workspace\\harness-bus', { platform: 'win32' }) === null,
);
check(
  'builds npm arguments with an install prefix',
  JSON.stringify(buildUpgradeNpmArgs('1.2.3', { installPrefix: '/opt/homebrew' }))
    === JSON.stringify(['install', '-g', '--prefix', '/opt/homebrew', `${PACKAGE_NAME}@1.2.3`]),
);
check(
  'builds standard global npm arguments without an install prefix',
  JSON.stringify(buildUpgradeNpmArgs('latest'))
    === JSON.stringify(['install', '-g', `${PACKAGE_NAME}@latest`]),
);
{
  const args = buildUpgradeNpmArgs('0.2.5', { installPrefix: 'C:\\Users\\John Doe & Co\\AppData\\Roaming\\npm' });
  const spec = winCmdSpec('npm.cmd', args, 'win32');
  const cmdLine = spec.args[3] ?? '';
  check(
    'winCmdSpec safely wraps Windows npm.cmd with spaces and shell metacharacters without raw shell:true splitting',
    spec.windowsVerbatimArguments === true &&
      spec.args[0] === '/d' &&
      spec.args[1] === '/s' &&
      spec.args[2] === '/c' &&
      cmdLine.includes('John Doe') &&
      cmdLine.includes('^^&'),
    JSON.stringify(spec),
  );
  const posixSpec = winCmdSpec('npm', args, 'linux');
  check(
    'winCmdSpec passes POSIX binaries through verbatim without cmd.exe wrapper',
    posixSpec.cmd === 'npm' && posixSpec.windowsVerbatimArguments === false && posixSpec.args.length === args.length,
    JSON.stringify(posixSpec),
  );
}

console.log(process.exitCode ? '\n=> ✗ UPGRADE PREFIX TEST FAILED' : '\n=> ✓ UPGRADE PREFIX TEST OK');
process.exit(process.exitCode ?? 0);
