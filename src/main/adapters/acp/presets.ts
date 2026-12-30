/**
 * ACP agents Grove knows how to start, and the user's own (Settings > Agent).
 *
 * Launch commands come from each agent's documentation:
 * - Gemini CLI: `gemini --acp` (google-gemini/gemini-cli, docs/cli/acp-mode.md);
 *   its API key is in gemini.ts
 * - GitHub Copilot CLI: `copilot --acp` (github/copilot-cli, changelog.md).
 *   Its only ACP sign-in method is `copilot login` in a terminal
 *   (github/copilot-cli#3161)
 * - OpenCode: `opencode acp` (opencode.ai/docs/acp); its settings and the
 *   OpenRouter key are in opencode.ts
 * - Kiro CLI: `kiro-cli acp` (kiro.dev/docs/cli/acp)
 * - Antigravity CLI: `agy acp`, from version 1.5.0
 *   (antigravity.google/docs/ide/extensions/acp)
 * Install commands are the npm packages that provide each command
 * (@google/gemini-cli, @github/copilot and opencode-ai on npm), or the
 * agent's own Windows installer (kiro.dev/downloads,
 * github.com/google-antigravity/antigravity-cli).
 * fx (github.com/vercel-labs/fx, `fx acp`) isn't here: it runs on macOS and
 * Linux only.
 * Agents that need a separate ACP wrapper (Codex through codex-acp, for
 * example) are added as custom agents.
 */
import crypto from 'node:crypto';
import type { AcpAgentSetting } from '../../../shared/types.js';
import { powershellCommand } from '../../../shared/shell-command.js';
import { slugify } from '../../../shared/slug.js';
import path from 'node:path';
import type { AcpAgentDefinition } from './acp-adapter.js';
import { openCodeEnv, openCodeModeNote, verifyOpenRouterKey } from './opencode.js';
import { geminiProjectRuns, geminiTrustStart, noSubagentsArgs } from './gemini-settings.js';
import { geminiTitleShows, readGeminiCall, verifyGeminiKey } from './gemini.js';

export const ACP_PRESETS: AcpAgentDefinition[] = [
  {
    id: 'gemini-cli',
    displayName: 'Gemini CLI',
    command: 'gemini',
    args: ['--acp'],
    registryId: 'gemini',
    modelProvider: 'google',
    cliSignIn: {
      accountLabel: 'Google account',
      // Personal accounts stopped working on 18 June 2026 (gemini.ts).
      accountDetail: 'Gemini Code Assist Standard or Enterprise, or Vertex AI',
      cliName: 'Gemini CLI',
      command: 'gemini',
      setupUrl: 'https://github.com/google-gemini/gemini-cli',
    },
    apiKey: {
      envVar: 'GEMINI_API_KEY',
      label: 'Gemini API key',
      helpUrl: 'https://aistudio.google.com/apikey',
      billingNote: 'Billed by Google through the Gemini API, separately from any Google AI subscription. If Gemini CLI was set to sign in another way, Grove switches it to this key, and Gemini CLI remembers that.',
      authMethodId: 'gemini-api-key',
    },
    verifyApiKey: (key) => verifyGeminiKey(key),
    spawnArgs: noSubagentsArgs,
    projectTrust: { runs: (cwd) => geminiProjectRuns(cwd), start: geminiTrustStart },
    readCall: readGeminiCall,
    titleShowsArguments: geminiTitleShows,
    installCommand: 'npm install -g @google/gemini-cli',
    // https://geminicli.com/docs/cli/skills/. Google's docs don't say which
    // of the two wins on a name clash; guides say the .agents alias does
    // (https://dev.to/skillgild/how-to-add-skills-to-gemini-cli-12o0).
    skillDirs: {
      project: [path.join('.agents', 'skills'), path.join('.gemini', 'skills')],
      user: [path.join('.agents', 'skills'), path.join('.gemini', 'skills')],
    },
  },
  {
    id: 'copilot-cli',
    displayName: 'GitHub Copilot CLI',
    command: 'copilot',
    args: ['--acp'],
    registryId: 'github-copilot-cli',
    modelProvider: 'github-copilot',
    cliSignIn: {
      accountLabel: 'GitHub Copilot plan',
      cliName: 'GitHub Copilot CLI',
      command: 'copilot login',
      setupUrl: 'https://github.com/github/copilot-cli',
    },
    installCommand: 'npm install -g @github/copilot',
    // https://docs.github.com/en/copilot/reference/customization-cheat-sheet
    skillDirs: {
      project: [path.join('.github', 'skills'), path.join('.claude', 'skills'), path.join('.agents', 'skills')],
      user: [path.join('.copilot', 'skills'), path.join('.agents', 'skills')],
    },
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    command: 'opencode',
    args: ['acp'],
    // The registry has downloads for OpenCode, not a package, so the npm
    // command below stays.
    registryId: 'opencode',
    // Not yet run on Windows with a real key (docs/open-model-harnesses-plan.md).
    stage: 'alpha',
    // Optional: OpenCode also uses the providers the user signed in to with
    // `opencode auth login`. A key saved here makes OpenRouter the provider
    // and DeepSeek V4.1 Flash the starting model.
    apiKey: {
      envVar: 'OPENROUTER_API_KEY',
      label: 'OpenRouter API key',
      helpUrl: 'https://openrouter.ai/keys',
      billingNote: 'Billed by OpenRouter for each request, at the price of the model you pick.',
    },
    verifyApiKey: (key) => verifyOpenRouterKey(key),
    spawnEnv: openCodeEnv,
    modeNote: openCodeModeNote,
    installCommand: 'npm install -g opencode-ai',
    // https://opencode.ai/docs/skills/: its own folders win over the
    // Claude- and agent-compatible ones.
    skillDirs: {
      project: [path.join('.opencode', 'skills'), path.join('.claude', 'skills'), path.join('.agents', 'skills')],
      user: [path.join('.config', 'opencode', 'skills'), path.join('.claude', 'skills'), path.join('.agents', 'skills')],
    },
  },
  {
    id: 'kiro-cli',
    displayName: 'Kiro CLI',
    command: 'kiro-cli',
    args: ['acp'],
    registryId: 'kiro',
    // Not yet run on Windows with a real account.
    stage: 'alpha',
    // No key field: KIRO_API_KEY is only documented for `kiro-cli chat`
    // (kiro.dev/docs/cli/headless), and a browser sign-in wins over it.
    cliSignIn: {
      accountLabel: 'Kiro account',
      cliName: 'Kiro CLI',
      command: 'kiro-cli login',
      setupUrl: 'https://kiro.dev/docs/getting-started/installation/',
    },
    installCommand: powershellCommand('irm https://cli.kiro.dev/install.ps1 | iex'),
    // https://kiro.dev/docs/skills/ (.agents from CLI 3.7.1)
    skillDirs: {
      project: [path.join('.kiro', 'skills'), path.join('.agents', 'skills')],
      user: [path.join('.kiro', 'skills'), path.join('.agents', 'skills')],
    },
  },
  {
    id: 'antigravity-cli',
    displayName: 'Antigravity CLI',
    command: 'agy',
    args: ['acp'],
    registryId: 'antigravity-acp',
    // Not yet run on Windows with a real account.
    stage: 'alpha',
    // No key field: a Gemini API key also needs a line in the CLI's own
    // settings.json (antigravity.google/docs/cli/install).
    cliSignIn: {
      accountLabel: 'Google account',
      cliName: 'Antigravity CLI',
      command: 'agy',
      setupUrl: 'https://antigravity.google/docs/cli/install/',
    },
    installCommand: powershellCommand(
      'irm https://antigravity.google/cli/install.ps1 | iex',
      'curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd',
    ),
    // https://antigravity.google/docs/skills
    skillDirs: {
      project: [path.join('.agents', 'skills')],
      user: [
        path.join('.gemini', 'antigravity-cli', 'skills'), path.join('.gemini', 'skills'),
        path.join('.gemini', 'config', 'skills'), path.join('.agents', 'skills'),
      ],
    },
  },
];

/** Adapter ids of the user's own ACP agents carry this prefix, so they can't
 *  take a built-in id. */
export const CUSTOM_ACP_PREFIX = 'acp-';

/** Definitions for the user's own agents. Entries without a command, or that
 *  repeat an id, are skipped. The id comes from the first of id, name and
 *  command that gives a usable slug, else a hash of the command, so a name
 *  in any script still works and stays the same across launches. */
export function customAcpAgents(settings: readonly AcpAgentSetting[] | undefined): AcpAgentDefinition[] {
  const out: AcpAgentDefinition[] = [];
  const seen = new Set<string>();
  for (const s of settings ?? []) {
    const command = s.command?.trim();
    if (!command) continue;
    const slug = slugify(s.id) || slugify(s.name) || slugify(command)
      || `agent-${crypto.createHash('sha1').update(command).digest('hex').slice(0, 8)}`;
    const id = `${CUSTOM_ACP_PREFIX}${slug}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id, displayName: s.name?.trim() || command, command, args: s.args ?? [],
      ...(s.env && Object.keys(s.env).length > 0 ? { sealedEnv: s.env } : {}),
    });
  }
  return out;
}
