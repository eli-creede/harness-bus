/**
 * MiniMax Code. Speaks ACP natively (`mcode acp`).
 *
 *   rules   a flag of `mcode acp`: --append-system-prompt-file <file>
 *   mcp     `mcpServers` of session/new and session/resume; the server is started when the model first uses it
 *   compact the slash command /compact
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { NO_RULES, RULES_IN_PROMPT, packageDir } from './lib.mjs';

const PKG = '@minimax-ai/code';

function mcodeConfigFile() {
  return join(homedir(), '.minimax', 'config.yaml');
}

function patchMcodeProviderYaml({ name, models, contexts = {}, apiFormat }) {
  const file = mcodeConfigFile();
  if (!existsSync(file)) return;
  let text = readFileSync(file, 'utf8');
  const marker = `  ${name}:\n`;
  const start = text.indexOf(marker);
  if (start < 0) return;
  const afterStart = start + marker.length;
  const rest = text.slice(afterStart);
  const nextMatch = /\n  [A-Za-z0-9_.-]+:\n/.exec(rest);
  const blockEnd = nextMatch ? afterStart + nextMatch.index : text.length;
  const block = text.slice(start, blockEnd);
  const modelsIdx = block.indexOf('\n    models:\n');
  if (modelsIdx < 0) return;
  const head = block.slice(0, modelsIdx);
  const modelLines = ['    models:'];
  for (const m of models) {
    const ctx = Number(contexts?.[m]) >= 1000 ? Math.round(Number(contexts[m])) : 262144;
    modelLines.push(`      ${JSON.stringify(m)}:`);
    modelLines.push('        limit:');
    modelLines.push(`          context: ${ctx}`);
    modelLines.push('          output: 65536');
    if (apiFormat === 'openai-completions') {
      modelLines.push('        compat:');
      modelLines.push('          supportsDeveloperRole: false');
      modelLines.push('          maxTokensField: max_tokens');
      if (/deepseek/i.test(m)) {
        modelLines.push('          thinkingFormat: deepseek');
        modelLines.push('          requiresReasoningContentOnAssistantMessages: true');
      } else if (/(?:^|[\/_:-])glm[-_.\d]|zai|zhipu/i.test(m)) {
        modelLines.push('          thinkingFormat: zai');
        modelLines.push('          supportsReasoningEffort: true');
      }
    }
    modelLines.push('        reasoning: true');
    modelLines.push('        thinking_config:');
    modelLines.push('          mode: switchable');
    modelLines.push('          default_value: "true"');
  }
  const updated = `${head}\n${modelLines.join('\n')}\n`;
  text = text.slice(0, start) + updated + text.slice(blockEnd);
  writeFileSync(file, text, 'utf8');
}

export default {
  type: 'mcode',
  label: 'MiniMax Code',
  description: 'MiniMax Code agent. Slower to start, strong at multi-step coding.',

  /** npm packages this CLI needs, at the versions the behaviours below were checked on. */
  packages: [{ name: PKG, version: '0.7.7' }],
  verified: {
    on: '2026-11-18',
    note: 'rules channel and MCP servers checked on 0.7.7 (earlier verified on 0.7.6 and 0.6.12)',
  },
  capabilities: { compact: '/compact', rules: 'arg', mcp: 'acp', mcpStart: 'lazy' },

  launch(install) {
    const missing = [];
    const dir = packageDir(install, PKG, missing);
    // `tool`: how to run the CLI's own commands (provider add / remove), which provider sync and provider test need
    return { cmd: install.node, args: [`${dir}/cli.js`, 'acp'], env: {}, tool: { cmd: install.node, args: [`${dir}/cli.js`] }, missing };
  },

  /**
   * Another endpoint and key. MiniMax Code keeps providers in `~/.minimax/config.yaml` (`scope: 'global'`), under an isolated
   * `speclock-<id>` entry that references `SCAFFOLD_PROVIDER_KEY` by variable name (never storing plaintext keys or touching the
   * user's default MiniMax login). Prefers `openai` (`openai-completions`) when available, falling back to `anthropic`.
   */
  provider: {
    protocol: 'anthropic',
    protocols: ['openai', 'anthropic'],
    scope: 'global',
    apply({ provider, endpoint, model, protocol = 'anthropic' }) {
      const name = `speclock-${provider.id}`;
      const models = [...new Set([...(provider.models?.length ? provider.models : []), ...(model ? [model] : [])].filter(Boolean))];
      const chosen = model || models[0] || null;
      const apiFormat = protocol === 'openai' ? 'openai-completions' : 'anthropic-messages';
      return {
        env: { SCAFFOLD_PROVIDER_KEY: provider.apiKey },
        args: [],
        files: [],
        model: chosen ? `m:custom_provider%3A${name}:${chosen}:v:thinking` : null,
        global: {
          name,
          contexts: provider.contexts ?? {},
          add: [
            'provider',
            'add',
            '--name',
            name,
            '--base-url',
            endpoint,
            '--api-format',
            apiFormat,
            ...models.flatMap((m) => ['--model', m]),
            '--api-key-env',
            'SCAFFOLD_PROVIDER_KEY',
          ],
          remove: ['provider', 'remove', `custom_provider:${name}`, '--yes'],
          test: ['provider', 'test', `custom_provider:${name}`],
          isRegistered: () => {
            const f = mcodeConfigFile();
            return existsSync(f) && readFileSync(f, 'utf8').includes(`  ${name}:\n`);
          },
          afterAdd: () => patchMcodeProviderYaml({ name, models, contexts: provider.contexts, apiFormat }),
        },
      };
    },
  },

  rules({ file }) {
    return file ? { ...NO_RULES, args: ['--append-system-prompt-file', file] } : RULES_IN_PROMPT;
  },
};
