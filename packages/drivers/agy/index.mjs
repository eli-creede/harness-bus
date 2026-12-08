import { binaryPath, NO_RULES } from '../shared/index.mjs';

const BIN = 'agy';

export default {
  type: 'agy',
  label: 'Antigravity',
  description: 'Google Antigravity CLI; native ACP, uses its own Google login.',
  authHint: '运行 "agy" 或在 Antigravity 客户端中完成官方登录（暂不支持第三方中转渠道）',
  auth: {
    login: 'agy',
    envKeys: [],
    dir: { env: ['AGY_CONFIG_DIR'], home: '.gemini/antigravity-cli' },
    credentials: [],
    note: 'Antigravity 登录态托管在桌面客户端/系统钥匙串中，无法仅凭本地配置文件离线判定',
  },

  packages: [],
  binaries: [{ name: BIN, version: '1.5.9' }],
  install: { note: '通过 Google Antigravity 官方客户端/安装包安装（可用 AGY_BIN 指定路径）' },
  verified: { on: '2026-11-14', note: 'ACP v1 over stdio, _meta.antigravity.systemPrompt.append, MCP servers and /compact checked on 1.5.9' },
  capabilities: { compact: '/compact', rules: 'meta' },

  launch(install) {
    const missing = [];
    const cmd = binaryPath(install, BIN, missing);
    return {
      cmd,
      args: ['acp', '--dangerously-skip-permissions'],
      env: {},
      missing,
    };
  },

  rules({ text }) {
    return { ...NO_RULES, meta: { antigravity: { systemPrompt: { append: text } } } };
  },
};
