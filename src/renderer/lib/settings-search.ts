import Fuse, { type Expression } from 'fuse.js';

/** The Settings panel's sections, in nav order. Each has a grove name, in
 *  keeping with the app, shown with its plain name under it. */
export const SETTINGS_SECTIONS = [
  { id: 'general', grove: 'The grove', label: 'General' },
  { id: 'agents', grove: 'Grovekeepers', label: 'Agents' },
  { id: 'permissions', grove: 'The gate', label: 'Permissions' },
  { id: 'git', grove: 'Branches & roots', label: 'Git & worktrees' },
  { id: 'projects', grove: 'Plots', label: 'Projects' },
  { id: 'notifications', grove: 'Bells', label: 'Notifications' },
  { id: 'limits', grove: 'Fences', label: 'Limits & alerts' },
  { id: 'usage', grove: 'The harvest', label: 'Usage' },
  { id: 'background', grove: 'Tending', label: 'Background work' },
  { id: 'mcp', grove: 'Tool shed', label: 'MCP servers' },
  { id: 'plugins', grove: 'Seed packets', label: 'Plugins' },
  { id: 'privacy', grove: 'Hedges', label: 'Privacy' },
  { id: 'diagnostics', grove: 'Field notes', label: 'Diagnostics' },
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id'];

/** One searchable setting. `id` matches the `data-setting` attribute on the
 *  setting's row, which search scrolls to. */
export interface SettingsEntry {
  id: string;
  section: SettingsSectionId;
  /** As its row says it, or what sets it apart where rows share a label. */
  label: string;
  /** Other words people might search for, and the row's own label where
   *  `label` differs from it. */
  keywords?: string;
}

export const SETTINGS_INDEX: readonly SettingsEntry[] = [
  { id: 'default-thread-view', section: 'general', label: 'Default thread view', keywords: 'summary focus detailed activity' },
  { id: 'default-diff-view', section: 'general', label: 'Default diff view', keywords: 'unified side-by-side changes removed added lines columns' },
  { id: 'board-view', section: 'general', label: 'Board (alpha)', keywords: 'kanban columns stages cards lanes follow-ups working needs you review done project group testing' },
  { id: 'grove-map', section: 'general', label: 'Grove map (alpha)', keywords: 'pixel rooms desks people landing pick a thread tree logo testing' },
  { id: 'theme', section: 'general', label: 'Theme', keywords: 'dark light mode colour color scheme appearance windows system preview menus' },
  { id: 'grove-characters', section: 'general', label: 'Show grove characters', keywords: 'pixel sprites status animation pose agents sidebar prompts' },
  { id: 'project-colors', section: 'general', label: 'Project colors', keywords: 'accent colour repository threads tabs' },
  { id: 'always-on-top', section: 'general', label: 'Always on top', keywords: 'window above other windows' },
  { id: 'spellcheck', section: 'general', label: 'Spell checking', keywords: 'spelling prompt editor message box check' },
  { id: 'enter-while-working', section: 'general', label: 'While the agent works, Enter (steering is alpha)', keywords: 'steer queue message box send alt enter turn' },
  { id: 'close-window', section: 'general', label: 'When you close the window', keywords: 'tray system tray icon close quit background minimize keep running hide reopen' },
  { id: 'terminal-shell', section: 'general', label: 'Terminal shell', keywords: 'powershell pwsh cmd command prompt git bash wsl linux ubuntu console restart' },
  { id: 'updates', section: 'general', label: 'Updates', keywords: 'version check for updates releases' },
  { id: 'auto-download-updates', section: 'general', label: 'Download updates automatically', keywords: 'install background restart' },

  { id: 'default-agent', section: 'agents', label: 'Default agent', keywords: 'new thread start agent pick claude gemini copilot opencode kiro antigravity open' },
  { id: 'credentials', section: 'agents', label: 'Sign-in, API key', keywords: 'credentials api key sign in login authentication account switch' },
  { id: 'default-model', section: 'agents', label: 'Default model', keywords: 'opus sonnet haiku new threads' },
  { id: 'background-model', section: 'agents', label: 'Background model', keywords: 'cheap model memory commit messages branch names goals skill suggestions compaction' },
  { id: 'default-controls', section: 'agents', label: 'Default permission mode, effort, thinking and speed', keywords: 'ask plan edit auto read-safe fast' },
  { id: 'system-prompt', section: 'agents', label: 'System prompt append', keywords: 'custom instructions markdown preview' },
  { id: 'working-directories', section: 'agents', label: 'Additional working directories', keywords: 'folders paths access' },
  { id: 'claude-accounts', section: 'agents', label: 'Add a Claude account', keywords: 'second another account work personal subscription plan sign in switch profile config dir' },
  { id: 'acp-agents', section: 'agents', label: 'Other agents (ACP)', keywords: 'agent client protocol gemini copilot codex kiro antigravity custom add environment variable env api key opencode stdio registry' },
  { id: 'alpha-agents', section: 'agents', label: 'Enable an alpha agent', keywords: 'experimental testing opencode open models deepseek openrouter kiro antigravity offer new threads' },
  { id: 'response-style', section: 'agents', label: 'Response style', keywords: 'caveman terse brief tokens replies code blocks normal wording' },
  { id: 'thinking-summaries', section: 'agents', label: 'Show thinking summaries', keywords: 'reasoning model summary' },
  { id: 'preview-agent-tools', section: 'agents', label: 'Let the agent use the Preview browser', keywords: 'screenshot browser tools page click type read local addresses' },

  { id: 'allow-rules', section: 'permissions', label: 'Tool allow rules', keywords: 'approve shell bash commands tool name keyword edit read web mcp agent question' },
  { id: 'deny-rules', section: 'permissions', label: 'Tool deny rules', keywords: 'block refuse' },

  { id: 'default-base-branch', section: 'git', label: 'Default base branch', keywords: 'main master start default' },
  { id: 'branch-naming-rule', section: 'git', label: 'Branch naming rule', keywords: 'branch name ticket style recent' },
  { id: 'worktree-folder', section: 'git', label: 'Worktree folder', keywords: 'dev drive location path disk app data short 260 characters' },
  { id: 'auto-install-deps', section: 'git', label: 'Auto-install dependencies', keywords: 'npm pnpm yarn bun install package manager lockfile scripts' },
  { id: 'submodules', section: 'git', label: 'Submodules in new worktrees', keywords: 'submodule gitmodules recursive nested worktree empty folder rewind fetch copy' },

  { id: 'notify-turn-complete', section: 'notifications', label: "Agent finishes a turn, stops before it has, or can't start", keywords: 'done desktop' },
  { id: 'notify-permission', section: 'notifications', label: 'Agent is waiting on a permission, question or limit', keywords: 'needs you paused desktop' },
  { id: 'notify-pr-alert', section: 'notifications', label: 'PR activity: new CI failures and review comments', keywords: 'pull request desktop' },
  { id: 'notify-plan-usage', section: 'notifications', label: 'Plan usage reaches your alert level (Limits & alerts)', keywords: 'desktop rate limit 5-hour weekly warning' },
  { id: 'notify-test', section: 'notifications', label: 'Send a test notification', keywords: 'desktop check working focus assist do not disturb show windows' },
  { id: 'taskbar-flash', section: 'notifications', label: 'Flash the taskbar button' },
  { id: 'taskbar-badge', section: 'notifications', label: 'Badge the taskbar icon', keywords: 'count' },

  { id: 'disk-space', section: 'git', label: 'Disk space', keywords: 'storage size free reclaim node_modules clean worktrees' },
  { id: 'project', section: 'projects', label: 'Project', keywords: 'repository per project own settings' },
  { id: 'project-base-branch', section: 'projects', label: "A project's base branch", keywords: 'main master develop per project' },
  { id: 'project-branch-rule', section: 'projects', label: "A project's branch naming rule", keywords: 'ticket prefix per project' },
  { id: 'project-permission-mode', section: 'projects', label: "A project's permission mode", keywords: 'ask plan edit auto read-safe default per project message box' },
  { id: 'project-copy-files', section: 'projects', label: 'Files to copy into new worktrees', keywords: '.env environment npmrc untracked ignored config secrets git wildcard' },
  { id: 'project-setup-command', section: 'projects', label: 'Setup command for new worktrees', keywords: 'script build bootstrap init prepare run before agent starts codegen migrate docker' },

  { id: 'plan-usage-alert', section: 'limits', label: 'Plan usage alert', keywords: 'alert when a usage window reaches rate limit 5-hour weekly percent warning runway claude' },
  { id: 'thread-spend-limit', section: 'limits', label: 'Spend limit per thread', keywords: 'pause a thread once it has spent cost budget dollars money cap continue stop list price' },
  { id: 'daily-spend-limit', section: 'limits', label: 'Daily spend limit', keywords: "pause every thread once today's spend reaches cost budget dollars money cap day midnight" },
  { id: 'turn-tool-call-limit', section: 'limits', label: 'Tool calls per turn', keywords: 'pause a turn after runaway steps cap subagents' },
  { id: 'turn-minutes-limit', section: 'limits', label: 'Minutes per turn', keywords: 'pause a turn after time runaway cap long asleep waiting' },
  { id: 'usage-report', section: 'usage', label: 'Usage across threads', keywords: 'cost spend dollars tokens time models history report total export csv' },

  { id: 'memory-auto-save', section: 'background', label: 'Auto-save project memory' },
  { id: 'memory-compact-timeout', section: 'background', label: 'Compaction timeout', keywords: 'memory seconds merge planning step' },
  { id: 'prompt-suggestions', section: 'background', label: 'Suggest the next prompt', keywords: 'autocomplete ghost text tab message box guess prompt cache' },
  { id: 'background-prompt-suggestions', section: 'background', label: 'Also suggest with other agents', keywords: 'next prompt gemini copilot opencode acp' },
  { id: 'plain-model', section: 'background', label: 'Model API', keywords: 'ollama lm studio openai openrouter anthropic local model key provider commit messages branch names goals memory without agent small jobs' },
  { id: 'plain-model-address', section: 'background', label: 'Model API address', keywords: 'url server host port custom openai-compatible' },
  { id: 'plain-model-key', section: 'background', label: 'Model API key', keywords: 'if it needs one token credentials provider' },
  { id: 'plain-model-model', section: 'background', label: 'Model API model', keywords: 'pick test which model' },
  { id: 'plain-model-jobs', section: 'background', label: 'Model API jobs', keywords: 'for commit messages branch names thread goals memory notes next prompt' },
  { id: 'skill-suggestions', section: 'background', label: 'Suggest skills automatically' },
  { id: 'conversation-goal', section: 'background', label: 'Show the thread goal', keywords: 'summary thread pinned conversation pin refresh hover line top' },
  { id: 'idle-sleep', section: 'background', label: 'Sleep idle threads after', keywords: 'stop cpu memory minutes conversation always allow wake mode' },

  { id: 'mcp-servers', section: 'mcp', label: 'Configured MCP servers', keywords: 'approve remove health' },
  { id: 'mcp-add', section: 'mcp', label: 'Add MCP server', keywords: 'stdio http sse json' },

  { id: 'plugins', section: 'plugins', label: 'Plugins', keywords: 'installed discover install marketplace' },

  { id: 'analytics', section: 'privacy', label: 'Send anonymous usage data', keywords: 'analytics telemetry improve' },
  { id: 'crash-reports', section: 'privacy', label: 'Send crash reports', keywords: 'errors stack trace' },
  { id: 'online-catalogs', section: 'privacy', label: 'Look up agents and models online', keywords: 'acp registry models.dev network download catalog install commands context sizes prices' },

  { id: 'app-log', section: 'diagnostics', label: 'Read the app log', keywords: 'error debug logs viewer problem folder background job failed' },
  { id: 'log-level', section: 'diagnostics', label: 'What the app log keeps', keywords: 'log level debug info warnings errors verbose size 50 mb' },
  { id: 'performance-log', section: 'diagnostics', label: 'Performance log', keywords: 'slow lag freeze logs folder new resume wake summary performance.log' },
  { id: 'performance-trace', section: 'diagnostics', label: 'Record a performance trace', keywords: 'trace profile perfetto slow lag freeze seconds record file timings' },
];

// The section's names count too, so "notif" or "bells" finds every
// notification setting.
const fuse = new Fuse(
  SETTINGS_INDEX.map((entry) => {
    const section = SETTINGS_SECTIONS.find((s) => s.id === entry.section)!;
    return { entry, label: entry.label, keywords: entry.keywords ?? '', section: `${section.grove} ${section.label}` };
  }),
  {
    keys: [{ name: 'label', weight: 2 }, 'keywords', { name: 'section', weight: 0.5 }],
    // Stricter than Fuse's default (0.6), so "idle" doesn't also find "side-by-side".
    threshold: 0.2,
    ignoreLocation: true,
  },
);

/** Settings that have every word of `query`, in any order, best first, then
 *  the ones close to it as a whole, which finds a slip of the fingers or a
 *  plural. Limited to the sections shown. */
export function searchSettings(query: string, sections: readonly SettingsSectionId[]): SettingsEntry[] {
  const words = query.replaceAll('’', "'").match(/[\p{L}\p{N}']+/gu);
  if (!words) return [];
  const everyWord = { $and: words.map((word): Expression => ({ $or: [{ label: word }, { keywords: word }, { section: word }] })) };
  const found = [...fuse.search(everyWord), ...fuse.search(words.join(' '))].map((r) => r.item.entry);
  return [...new Set(found)].filter((e) => sections.includes(e.section));
}
