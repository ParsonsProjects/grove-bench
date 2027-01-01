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
import type { AcpAgentSetting } from '../../../shared/types.js';
import { installedCommand, npmCommand, powershellCommand } from '../../../shared/shell-command.js';
import path from 'node:path';
import type { AcpAgentDefinition } from './acp-adapter.js';
import { CUSTOM_ACP_PREFIX, unquoted } from '../../../shared/acp-agents.js';
import { withAgentIds } from './agent-ids.js';
import { openCodeEnv, openCodeModeNote, openRouterMayHaveRefused, verifyOpenRouterKey } from './opencode.js';
import { geminiProjectRuns, geminiSignInMethod, geminiTrustStart, noSubagentsArgs } from './gemini-settings.js';
import { geminiPromptFile, geminiTitleShows, readGeminiCall, verifyGeminiKey } from './gemini.js';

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
      command: installedCommand('gemini'),
      setupUrl: 'https://github.com/google-gemini/gemini-cli',
    },
    apiKey: {
      envVar: 'GEMINI_API_KEY',
      label: 'Gemini API key',
      helpUrl: 'https://aistudio.google.com/apikey',
      billingNote: 'Billed by Google through the Gemini API, separately from any Google AI subscription. Using a key signs Gemini CLI out of Google on this computer, in your own terminal too. To sign in again after removing the key, run "gemini" in a terminal, press Esc when it asks for a key and pick how to sign in.',
      authMethodId: 'gemini-api-key',
    },
    verifyApiKey: (key) => verifyGeminiKey(key),
    signInMethod: geminiSignInMethod,
    // Gemini CLI 0.74.1 gives the HTTP status as the error's code
    // (acpSession.ts); Google answers 400 for a key that isn't valid.
    keyMayBeRefused: (e) => [400, 401, 403].includes(e.code),
    // The same status, 500 when there is none, as for a connection that failed.
    passingError: (e) => e.code === 429 || e.code >= 500,
    // Both from packages/cli/src/acp/acpSession.ts in Gemini CLI 0.74.1:
    // #resolvePrompt cuts `file://` off a link and opens the rest, without
    // decoding it, and handleApprovalModeChanged sends the mode as text.
    plainFileLinks: true,
    modeTextPrefix: '[MODE_UPDATE] ',
    spawnArgs: noSubagentsArgs,
    projectTrust: { runs: (cwd) => geminiProjectRuns(cwd), start: geminiTrustStart },
    readCall: readGeminiCall,
    promptFile: geminiPromptFile,
    titleShowsArguments: geminiTitleShows,
    installCommand: npmCommand('install -g @google/gemini-cli'),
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
      command: installedCommand('copilot login'),
      setupUrl: 'https://github.com/github/copilot-cli',
    },
    installCommand: npmCommand('install -g @github/copilot'),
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
    keyMayBeRefused: openRouterMayHaveRefused,
    spawnEnv: openCodeEnv,
    modeNote: openCodeModeNote,
    // OpenCode 1.18.33 and 1.19.6: ShellTool.ask (src/tool/shell.ts) sends the
    // command alone. The tool call has the folder, but the two come from
    // different fibers (src/session/tools.ts and processor.ts), in any order.
    // 2.7.0 asks with the whole input.
    requestOmitsFolder: true,
    // OpenCode 1.19.6: buildUsage (packages/opencode/src/acp/usage.ts), and
    // SessionPrompt.prompt (src/session/prompt.ts), which saves the message
    // before it asks the model and never takes it back.
    cacheOutsideInput: true,
    keepsUnfinishedPrompts: true,
    // The npm package stays on version 1; version 2 is a package of its own,
    // @opencode/cli, with the same command (docs/open-model-harnesses-plan.md).
    installCommand: npmCommand('install -g opencode-ai'),
    testedVersion: '1.18.33',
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

/** Definitions for the user's own agents. Entries without a command are
 *  skipped. Two with one name are told apart by a number. */
export function customAcpAgents(settings: readonly AcpAgentSetting[] | undefined): AcpAgentDefinition[] {
  const out: AcpAgentDefinition[] = [];
  const names = new Map<string, number>();
  for (const s of withAgentIds(settings ?? [])) {
    const command = unquoted(s.command);
    if (!command) continue;
    const name = s.name.trim() || command;
    const nth = (names.get(name.toLowerCase()) ?? 0) + 1;
    names.set(name.toLowerCase(), nth);
    out.push({
      id: `${CUSTOM_ACP_PREFIX}${s.id}`, displayName: nth > 1 ? `${name} (${nth})` : name, command, args: s.args ?? [],
      ...(s.env && Object.keys(s.env).length > 0 ? { sealedEnv: s.env } : {}),
    });
  }
  return out;
}
