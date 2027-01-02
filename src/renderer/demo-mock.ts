/**
 * Demo harness (screenshots only — served via /demo.html, never bundled into
 * the app). Installs a mock window.groveBench IPC bridge and seeds the stores
 * with representative sessions so the renderer can run in a plain browser.
 */

import type { ThreadItems } from '../shared/thread-items.js';
import type { SkillSchedule, SkillScheduleInput } from '../shared/skill-schedules.js';
import type { FollowUp, FollowUpPriority, FollowUpsChange } from '../shared/follow-ups.js';
import { DEFAULT_VIEW_ID, starterViews } from '../shared/sidebar-views.js';
import { DEFAULT_BOARD_VIEW_ID, starterBoardViews } from '../shared/board-views.js';
import { localDay } from '../shared/limits.js';

// Capture uncaught errors (a template error can kill Svelte's effect loop).
const errs: string[] = [];
let demoCloneProgress: ((progress: import('../shared/new-project.js').CloneProgress) => void) | null = null;
let demoCloneStopped = false;
(window as never as Record<string, unknown>).__demoErrs = errs;
window.addEventListener('error', (e) => {
  errs.push(String((e.error && (e.error as Error).stack) || e.message).slice(0, 800));
});
window.addEventListener('unhandledrejection', (e) => {
  errs.push('rejection: ' + String((e.reason && (e.reason as Error).stack) || e.reason).slice(0, 800));
});

const now = Date.now();
const min = 60_000;

// The Claude Code adapter's mode options (PERMISSION_MODE_OPTIONS in
// src/main/adapters/claude-code.ts), for both the draft and the live
// conversation, so the two don't drift apart.
const CLAUDE_MODE_OPTIONS = [
  { value: 'default', label: 'Ask', tone: 'info', description: 'Check with you before each edit or command (reading files and read-only commands run freely)' },
  { value: 'plan', label: 'Plan', tone: 'warning', description: 'Explore and plan without editing files' },
  { value: 'acceptEdits', label: 'Edit', tone: 'accent', description: 'Auto-accept file edits inside the worktree; commands still ask' },
  { value: 'auto', label: 'Auto', tone: 'highlight', description: "Claude's classifier approves or blocks each action instead of asking" },
  { value: 'readSafe', label: 'Read-safe', tone: 'success', group: 'Grove Bench', description: 'Auto-accept edits and read-only commands; everything else asks. Uses an OS sandbox where one can start' },
];

const REPO_A = 'C:/dev/grove-bench';
const REPO_B = 'C:/dev/api-service';
/** The project thread s-oauth also works in, as prStore names it. */
const LINKED_OAUTH = `s-oauth::${REPO_A}`;

/** Work the demo threads' agents left for later threads. */
const demoFollowUps: FollowUp[] = [
  {
    id: '3fa2c1', repoPath: REPO_A, title: 'Collapse the sidebar footer into a menu below 260px',
    details: 'The footer icons wrap onto two rows when the sidebar is narrow (Sidebar.svelte, footerTools). '
      + 'Move everything but Settings into an overflow menu under 260px. Done when the footer stays one row at the narrowest width.',
    createdAt: now - 40 * min, fromSessionId: 's-sidebar', fromLabel: 'Sidebar revamp', fromBranch: 'claude/sidebar-revamp',
    priority: 'low',
  },
  {
    id: '8b10e4', repoPath: REPO_A, title: 'Add a test for the retry banner on a second 401',
    details: 'The banner hides after the first retry, but a second 401 should show it again. Cover it in SignInBanner.svelte.test.ts.',
    createdAt: now - 90 * min, fromSessionId: 's-oauth-ui', fromLabel: 'Sign-in retry banner', fromBranch: 'claude/fix-oauth-refresh',
    startedSessionIds: ['s-readme'],
  },
  {
    id: 'c2d9a7', repoPath: REPO_B, title: 'Expire refresh tokens that were issued before the key rotation',
    details: 'Found while fixing the refresh: tokens signed with the old key still pass verify() in auth/tokens.ts.',
    createdAt: now - 3 * 60 * min, fromSessionId: 's-oauth', fromLabel: 'claude/fix-oauth-refresh', fromBranch: 'claude/fix-oauth-refresh',
    priority: 'high',
  },
  {
    id: 'e7f310', repoPath: REPO_B, title: 'Find out why the login e2e test is flaky',
    details: 'It fails about one run in ten on CI, always on the redirect after sign-in. Done when it passes 50 runs in a row.',
    createdAt: now - 27 * 60 * min, fromSessionId: 's-perf', fromLabel: 'claude/perf-audit', fromBranch: 'claude/perf-audit',
    startedSessionIds: ['s-e2e'],
  },
  {
    id: '51ee02', repoPath: REPO_B, title: 'Drop the unused retry helper', details: '',
    createdAt: now - 2 * 24 * 60 * min, doneAt: now - 20 * 60 * min, doneBySessionId: 's-e2e', doneNote: 'Removed retryWithJitter and its test.',
    doneBranch: 'claude/flaky-e2e-retries',
  },
  {
    id: '9a04bd', repoPath: REPO_B, title: 'Cache the JWKS response between refreshes', details: '',
    createdAt: now - 3 * 24 * 60 * min, closedAt: now - 30 * 60 * min, closedBySessionId: 's-oauth', closedBranch: 'claude/fix-oauth-refresh',
    closeReason: 'The key rotation fix fetches the keys once per process, so there is nothing left to cache.',
  },
];

const followUpListeners = new Set<(change: FollowUpsChange) => void>();
function changeFollowUp(f: FollowUp): void {
  for (const listener of followUpListeners) listener({ upserted: [structuredClone(f)], removed: [] });
}

/** Branches checked out per project: main in each project folder, the
 *  threads' branches in their copies, and a worktree made outside Grove Bench. */
/** Threads whose packages the Disk space dialog deleted. */
const freedDemo = new Set<string>();

const CHECKED_OUT: Record<string, Record<string, string>> = {
  [REPO_A]: {
    main: REPO_A,
    'claude/sidebar-revamp': 'C:/Users/demo/.grove-bench/wt/a3/s-sidebar',
    'claude/fix-oauth-refresh': 'C:/Users/demo/.grove-bench/wt/a3/s-oauth-ui',
    'claude/update-readme': 'C:/Users/demo/.grove-bench/wt/a3/s-readme',
    'hotfix/token-expiry': 'C:/dev/grove-bench-hotfix',
  },
  [REPO_B]: {
    main: REPO_B,
    'claude/fix-oauth-refresh': 'C:/Users/demo/.grove-bench/wt/b7/s-oauth',
    'claude/flaky-e2e-retries': 'C:/Users/demo/.grove-bench/wt/b7/s-e2e',
  },
};

/** Scheduled skills, kept in memory: one that ran, one paused. */
let demoSchedules: SkillSchedule[] = [
  {
    id: 'sch-review', repoPath: REPO_A, agentId: 'claude-code', skill: 'code-review', start: 'new',
    note: 'Review the open PRs labelled agent-made and leave your findings as comments.',
    permissionMode: 'default', timing: { kind: 'every', hours: 2 }, maxOpen: 2, paused: false,
    scheduledFrom: now - 5 * 60 * min, checkedThrough: now - 60 * min,
    lastOutcome: { at: now - 60 * min, sessionId: 's-sidebar' }, sessionIds: ['s-sidebar'],
  },
  {
    id: 'sch-notes', repoPath: REPO_A, agentId: 'claude-code', skill: 'release-notes', start: 'folder', note: '',
    permissionMode: 'plan', timing: { kind: 'daily', time: '09:00', weekdaysOnly: true }, maxOpen: 1, paused: true,
    scheduledFrom: now - 3 * 24 * 60 * min, checkedThrough: now - 3 * 24 * 60 * min, sessionIds: [],
  },
];

const SETTINGS = {
  toolAllowRules: [],
  toolDenyRules: [],
  disabledSkills: ['legacy-deploy'] as string[],
  autoSkillSuggestions: false,
  // On here (off by default) so the demo shows the goal bar.
  showConversationGoal: true,
  promptSuggestions: true,
  backgroundPromptSuggestions: false,
  defaultModels: {},
  adapterDefaults: {},
  showThinkingSummaries: true,
  cavemanMode: 'off',
  workingDirectories: [],
  defaultSystemPromptAppend: '',
  acpAgents: [],
  claudeAccounts: [],
  enabledAlphaAgents: [],
  defaultAgent: '',
  memoryAutoSave: false,
  memoryCompactTimeoutSeconds: 300,
  backgroundModels: {},
  plainModel: { provider: '', baseUrl: '', model: '', jobs: [] },
  autoInstallDeps: false,
  worktreeFolder: '',
  previewAgentTools: true,
  idleSleepMinutes: 30,
  defaultBaseBranch: '',
  branchNamingRule: '',
  projectSettings: {},
  theme: 'dark',
  logLevel: 'debug',
  alwaysOnTop: false,
  autoDownloadUpdates: true,
  repoColors: {},
  groveCharacters: true,
  // On in the demo, so the board can be tried without opening Settings.
  boardView: true,
  groveMap: false,
  diffViewMode: 'unified',
  defaultActivityView: 'summary',
  spellcheck: true,
  notifyOnTurnComplete: true,
  notifyOnPermission: true,
  notifyOnPrAlert: true,
  notifyTaskbarFlash: true,
  notifyTaskbarBadge: true,
  notifyOnPlanUsage: true,
  planUsageAlertPercent: 80,
  threadSpendLimitUsd: 0,
  dailySpendLimitUsd: 0,
  turnToolCallLimit: 0,
  turnMinutesLimit: 0,
  analyticsEnabled: false,
  analyticsPrompted: true,
  crashReportsEnabled: false,
  onlineCatalogs: true,
};

const GOALS: Record<string, string> = {
  's-sidebar': 'Redesign the sidebar so threads group by project and show their status at a glance',
  's-oauth': 'Fix the OAuth refresh flow so sessions stop dropping after one hour',
};

function demoGoal(id: string) {
  const text = GOALS[id] ?? null;
  return { text, source: text ? 'auto' as const : null, hidden: false };
}

// The activity popup's Tasks and the Files tab for the working thread: a to-do list part
// done, and files of each kind (no images: grove-attachment:// doesn't load
// in a plain browser).
const THREAD_ITEMS: Record<string, ThreadItems> = {
  's-sidebar': {
    tasks: [
      { id: '0', content: 'Widen the sidebar and make room for a second line', status: 'completed' },
      { id: '1', content: 'Show live context under each thread name', status: 'completed' },
      { id: '2', content: 'Run the test suite', activeForm: 'Running the test suite', status: 'in_progress' },
      { id: '3', content: 'Add search across threads', status: 'pending' },
      { id: '4', content: 'Update the sidebar help page', status: 'pending' },
    ],
    tasksEventIndex: 12,
    files: [
      { kind: 'made', made: { path: 'out/sidebar-report.html', kind: 'html', size: 18_432 }, eventIndex: 14 },
      { kind: 'made', made: { path: 'out/row-heights.csv', kind: 'data', size: 2_310 }, eventIndex: 14 },
      { kind: 'file', file: { file: `${'a'.repeat(32)}.pdf`, name: 'sidebar-spec.pdf', mediaType: 'application/pdf', size: 248_000 }, eventIndex: 0 },
      { kind: 'text', name: 'src/renderer/components/Sidebar.svelte', size: 41_200, place: 0, eventIndex: 0 },
    ],
  },
};

const PREVIEWS: Record<string, { firstPrompt: string; lastText: string }> = {
  's-readme': {
    firstPrompt: 'Update the README with the new worktree setup steps and screenshots',
    lastText: 'README updated — added the quick-start section and two screenshots',
  },
  's-perf': {
    firstPrompt: 'Audit the request pipeline for N+1 queries and add caching where it pays off',
    lastText: 'Found 3 N+1 spots; fixed two, the third needs a schema change (see notes)',
  },
};

const DEMO_COMMITS = [
  { sha: '9c1f3a7e'.repeat(5), shortSha: '9c1f3a7', subject: 'Rotate the refresh token once per request' },
  { sha: '4be20d61'.repeat(5), shortSha: '4be20d6', subject: 'Store when a token expires' },
  { sha: 'e07a95c2'.repeat(5), shortSha: 'e07a95c', subject: 'Test two refreshes at the same time' },
];

const GIT_STATUS: Record<string, { entries: { filePath: string; status: string; staged: boolean; additions?: number; deletions?: number }[] }> = {
  's-sidebar': { entries: [
    { filePath: 'src/renderer/components/Sidebar.svelte', status: 'modified', staged: false, additions: 96, deletions: 14 },
    { filePath: 'src/renderer/lib/session-subtitle.ts', status: 'added', staged: false, additions: 88, deletions: 0 },
    { filePath: 'src/shared/types.ts', status: 'modified', staged: false, additions: 27, deletions: 0 },
    { filePath: 'src/main/ipc.ts', status: 'modified', staged: false, additions: 31, deletions: 1 },
  ] },
  's-oauth': { entries: [
    { filePath: 'src/auth/refresh.ts', status: 'modified', staged: false, additions: 12, deletions: 7 },
    { filePath: 'src/auth/refresh.test.ts', status: 'added', staged: false, additions: 41, deletions: 0 },
  ] },
  's-e2e': { entries: [{ filePath: 'e2e/retry-helper.ts', status: 'modified', staged: false, additions: 9, deletions: 4 }] },
  // Stopped session with uncommitted work — exercises the clean-up dialog's dirty flag
  's-perf': { entries: [
    { filePath: 'src/middleware/cache.ts', status: 'modified', staged: false, additions: 22, deletions: 3 },
    { filePath: 'src/db/query-plan.md', status: 'added', staged: false, additions: 54, deletions: 0 },
  ] },
};

const DEMO_SKILLS = [
  { name: 'code-review', description: 'Review the current diff for correctness bugs and cleanups at a given effort level', source: 'project', path: 'C:/dev/grove-bench/.claude/skills/code-review/SKILL.md' },
  { name: 'deploy-preview', description: 'Build the app and publish a preview channel for this branch', source: 'project', path: 'C:/dev/grove-bench/.claude/skills/deploy-preview/SKILL.md' },
  { name: 'legacy-deploy', description: 'Old NSIS deploy pipeline — superseded by deploy-preview', source: 'project', path: 'C:/dev/grove-bench/.claude/skills/legacy-deploy/SKILL.md' },
  { name: 'release-notes', description: 'Draft release notes from merged PRs since the last tag', source: 'user', path: 'C:/Users/demo/.claude/skills/release-notes/SKILL.md' },
  { name: 'worktree-doctor', description: 'Diagnose and repair broken git worktrees and stale locks', source: 'user', path: 'C:/Users/demo/.claude/skills/worktree-doctor/SKILL.md' },
];

/** SKILL.md text saved in the demo's skill editor, by path. */
const demoSkillFiles: Record<string, string> = {};

/** Two project skills only Claude Code can see, and a shared one it can't
 *  see yet, so the drawer shows Share and Link. */
let DEMO_SHARING = {
  toShare: DEMO_SKILLS.filter((s) => s.name === 'code-review' || s.name === 'deploy-preview'),
};
/** A shared skill Claude Agent sees once its link is made (linkSkills). */
let DEMO_UNLINKED = [{ name: 'triage-issue', description: 'Pick the top agent-ready issue and move it to In Progress', source: 'project' as const, path: 'C:/dev/grove-bench/.claude/skills/triage-issue/SKILL.md' }];

let DEMO_SUGGESTIONS = [
  {
    id: 'a1b2c3',
    name: 'nsis-smoke-test',
    description: 'Use after packaging changes to build the NSIS installer and smoke-test it',
    draftInstructions: 'This command ran in 5 sessions (11 times total):\n\n```\nnpm run dist && start dist/grove-bench-setup.exe /S\n```\n\nDocument when to run it, what to check first, and how to verify the result.',
    rationale: 'Same command run in 5 sessions (11 times)',
    evidence: ['npm run dist && start dist/grove-bench-setup.exe /S'],
    sessionCount: 5,
  },
  {
    id: 'd4e5f6',
    name: 'changelog-update',
    description: 'Use when asked to update the changelog from merged PRs since the last tag',
    draftInstructions: 'Recurring request across 4 sessions. Examples:\n- Update CHANGELOG.md with everything merged since v0.3\n- Add the worktree fixes to the changelog\n\nDocument the proven steps for this task here.',
    rationale: 'Similar requests in 4 sessions (6 prompts)',
    evidence: ['Update CHANGELOG.md with everything merged since v0.3', 'Add the worktree fixes to the changelog'],
    sessionCount: 4,
  },
];

const CONTENT_HITS = [
  { sessionId: 's-oauth', eventIndex: 14, kind: 'assistant', snippet: '…the OAuth refresh token was being rotated twice per request, which invalidated the second…' },
  { sessionId: 's-oauth', eventIndex: 6, kind: 'user', snippet: 'Fix the OAuth refresh flow — sessions drop after exactly one hour…' },
  { sessionId: 's-perf', eventIndex: 41, kind: 'tool', snippet: 'Grep: pattern "refreshOAuthToken" — 7 matches across src/auth and src/middleware…' },
  { sessionId: 's-readme', eventIndex: 3, kind: 'assistant', snippet: '…documented the OAuth setup env vars in the README configuration table…' },
];

// ─── Memory demo data (stateful, so panel actions visibly work) ───

const day = 24 * 60 * min;

function memFile(relativePath: string, title: string, ageMs: number | null, body: string) {
  const updatedAt = ageMs === null ? '' : new Date(now - ageMs).toISOString();
  return {
    relativePath,
    title,
    updatedAt,
    touchedAt: updatedAt,
    folder: relativePath.split('/').slice(0, -1).join('/') || '.',
    content: `---\ntitle: "${title}"\nupdatedAt: "${updatedAt}"\n---\n\n${body}\n`,
  };
}

let memoryFiles = [
  memFile('repo/overview.md', 'Project Overview', 2 * 60 * min,
    'Electron 45 desktop app orchestrating multiple Claude Code sessions, each in an isolated git worktree with a dedicated PTY terminal.\n\n- UI: Svelte 5 + Tailwind v4 (renderer)\n- Main process: Node, node-pty, execa git wrapper\n- Windows-native (NSIS installer), no cross-platform support in v1'),
  memFile('repo/tech-stack.md', 'Tech Stack', 9 * day,
    'Uses Electron with a Svelte UI. Terminals via xterm.js. Git operations shell out to the git CLI via execa (not simple-git). Tests run on Vitest.'),
  memFile('conventions/naming.md', 'Naming Conventions', 6 * day,
    '- Svelte stores live in `src/renderer/stores/*.svelte.ts` and export a singleton instance\n- IPC channels are namespaced strings, e.g. `memory:list`\n- Main-process modules are flat files under `src/main/`'),
  memFile('architecture/ipc-flow.md', 'IPC Flow', 4 * day,
    'Renderer calls `window.groveBench.*` (exposed by preload contextBridge) → `ipcMain.handle` in `ipc.ts` → main-process module. Events stream back via `webContents.send`.'),
  memFile('sessions/sidebar-revamp.md', 'Session: sidebar-revamp', 60 * min,
    'Widened sidebar, two-line session cards, cross-chat search. Tests green.'),
  memFile('sessions/fix-oauth-refresh.md', 'Session: fix-oauth-refresh', 2 * day,
    'Root cause: refresh token rotated twice per request. Patched refresh.ts to reuse rotation result.'),
  memFile('sessions/perf-audit.md', 'Session: perf-audit', 5 * day,
    'Found 3 N+1 query spots; fixed two, third needs a schema change.'),
  memFile('sessions/fix-oauth-token-refresh-race-on-startup.md', 'Session: fix-oauth-token-refresh-race-on-startup', 9 * day,
    'Two windows refreshed the token at once on startup. The second now waits for the first.'),
  memFile('sessions/spike-notes.md', 'Session: spike notes', null,
    'Scratch notes from an early spike. No timestamp recorded.'),
];

const memoryBackups = [
  { id: '2026-08-29T09-15-02-541Z', createdAt: new Date(now - 7 * 60 * min).toISOString(), fileCount: 4 },
  { id: '2026-08-27T18-40-11-102Z', createdAt: new Date(now - 2 * day).toISOString(), fileCount: 5 },
];

const compactListeners = new Set<(e: unknown) => void>();
let compactCancelled = false;
/** What the demo's compaction removed, for its Undo. */
let compactedAway: typeof memoryFiles = [];

// Update pill and Settings > Updates: start in a state with
// ?update=available|downloading|downloaded|error|up-to-date, or send more
// from the console with __demoUpdate({ state: ... }).
const DEMO_UPDATE_INFO = { version: '0.0.0-alpha.3' };
const DEMO_UPDATES: Record<string, unknown> = {
  available: { state: 'available', info: DEMO_UPDATE_INFO },
  downloading: { state: 'downloading', info: DEMO_UPDATE_INFO, percent: 42, manual: true },
  downloaded: { state: 'downloaded', info: DEMO_UPDATE_INFO },
  error: { state: 'error', message: 'net::ERR_INTERNET_DISCONNECTED', during: 'download', manual: false },
  'up-to-date': { state: 'not-available', manual: true },
};
/** Claude Agent's sign-in, picked with ?signin= (Settings > Agents and the
 *  new-thread screen show it). Signed in by default. */
const DEMO_CLAUDE_CLI_SIGN_IN = {
  accountLabel: 'Claude plan', accountDetail: 'Pro, Max, Team or Enterprise', cliName: 'Claude Code',
  command: 'claude auth login', setupUrl: 'https://code.claude.com/docs/en/setup',
};
const DEMO_ANTHROPIC_KEY = {
  label: 'Anthropic API key', helpUrl: 'https://platform.claude.com/', canStore: true,
  billingNote: 'Billed per use by Anthropic, separately from any Claude plan.',
};
const DEMO_SIGN_INS: Record<string, unknown> = {
  in: { available: true, authenticated: true, authMethod: 'claude.ai', email: 'demo@example.com', cliSignIn: DEMO_CLAUDE_CLI_SIGN_IN, apiKey: { ...DEMO_ANTHROPIC_KEY, saved: false } },
  out: { available: true, authenticated: false, authMethod: 'none', cliSignIn: DEMO_CLAUDE_CLI_SIGN_IN, apiKey: { ...DEMO_ANTHROPIC_KEY, saved: false } },
  key: { available: true, authenticated: true, cliSignIn: DEMO_CLAUDE_CLI_SIGN_IN, apiKey: { ...DEMO_ANTHROPIC_KEY, saved: true } },
  'key-refused': { available: true, authenticated: false, cliSignIn: DEMO_CLAUDE_CLI_SIGN_IN, apiKey: { ...DEMO_ANTHROPIC_KEY, saved: true, rejected: true } },
  unchecked: { available: true, authenticated: true, authUnchecked: true, cliSignIn: DEMO_CLAUDE_CLI_SIGN_IN, apiKey: { ...DEMO_ANTHROPIC_KEY, saved: false } },
  'not-installed': { available: false, authenticated: false, installCommand: {
    cmd: 'curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd',
    powershell: 'irm https://claude.ai/install.ps1 | iex',
    'git-bash': 'powershell.exe -NoProfile -Command "irm https://claude.ai/install.ps1 | iex"',
    wsl: 'powershell.exe -NoProfile -Command "irm https://claude.ai/install.ps1 | iex"',
  }, cliSignIn: DEMO_CLAUDE_CLI_SIGN_IN, apiKey: { ...DEMO_ANTHROPIC_KEY, saved: false } },
};
/** ?local=1: the projects have no remote, for Publish to GitHub. */
const DEMO_LOCAL = new URLSearchParams(location.search).has('local');
let demoPublished: 'no-remote' | 'empty' | undefined = DEMO_LOCAL ? 'no-remote' : undefined;
const DEMO_SIGN_IN_PICKED = new URLSearchParams(location.search).get('signin') ?? '';
const DEMO_CLAUDE_SIGN_IN = Object.hasOwn(DEMO_SIGN_INS, DEMO_SIGN_IN_PICKED)
  ? DEMO_SIGN_INS[DEMO_SIGN_IN_PICKED]
  : { available: true, authenticated: true, authMethod: 'claude.ai', email: 'demo@example.com' };

let demoUpdateStatus: unknown = DEMO_UPDATES[new URLSearchParams(location.search).get('update') ?? ''] ?? null;
const updateListeners = new Set<(status: unknown) => void>();
(window as never as Record<string, unknown>).__demoUpdate = (status: unknown) => {
  demoUpdateStatus = status;
  updateListeners.forEach((l) => l(status));
};

/** Thread notes archived after 30 days: the Memory panel's Archived folder. */
let archivedNotes = [
  {
    relativePath: '_pruned-sessions/1775001600000-sessions__fix-ipc-timeout.md',
    originalPath: 'sessions/fix-ipc-timeout.md',
    title: 'Fix IPC timeout',
    description: 'Preload waited on a handler that never answered',
    updatedAt: '2026-03-02T10:00:00.000Z',
    archivedAt: '2026-04-01T00:00:00.000Z',
    content: '---\ntitle: "Fix IPC timeout"\ndescription: "Preload waited on a handler that never answered"\nupdatedAt: "2026-03-02T10:00:00.000Z"\n---\n\nThe timeout came from the preload waiting on a handler that threw before answering.\n',
  },
  archivedNote('sessions/update-readme.md', 'Session: update-readme', 45 * day, 'Added quick-start section and screenshots to README.'),
  archivedNote('sessions/legacy-migration.md', 'Session: legacy-migration', 120 * day, 'Migrated settings storage from JSON blobs to per-key files. Obsolete now.'),
];

/** A thread note archived 30 days after it was last changed, as main does. */
function archivedNote(originalPath: string, title: string, ageMs: number, body: string) {
  const { content, updatedAt } = memFile(originalPath, title, ageMs, body);
  const archivedAt = now - ageMs + 30 * day;
  return {
    relativePath: `_pruned-sessions/${archivedAt}-${originalPath.replace('/', '__')}`,
    originalPath, title, description: '', updatedAt, archivedAt: new Date(archivedAt).toISOString(), content,
  };
}

const api: Record<string, unknown> = {
  memoryList: async () => memoryFiles.map(({ content: _c, ...entry }) => entry),
  memoryRead: async (_repo: string, p: string) =>
    memoryFiles.find(f => f.relativePath === p)?.content ?? archivedNotes.find(n => n.relativePath === p)?.content ?? null,
  memoryListArchived: async () => archivedNotes.map(({ content: _c, ...note }) => note),
  memoryDeleteArchived: async (_repo: string, p: string) => {
    const before = archivedNotes.length;
    archivedNotes = archivedNotes.filter(n => n.relativePath !== p);
    return archivedNotes.length < before;
  },
  // Only this window changes the demo's memory, and it knows when it does.
  onMemoryChanged: () => () => {},
  memoryWrite: async (_repo: string, p: string, content: string, before?: string | null) => {
    const existing = memoryFiles.find(f => f.relativePath === p);
    if (before !== undefined && (existing?.content ?? null) !== before) return false;
    if (existing) existing.content = content;
    else memoryFiles.push({ ...memFile(p, p.split('/').pop()!.replace('.md', ''), 0, ''), content });
    const entry = memoryFiles.find(f => f.relativePath === p)!;
    entry.updatedAt = entry.touchedAt = new Date().toISOString();
    return true;
  },
  memoryDelete: async (_repo: string, p: string) => {
    const before = memoryFiles.length;
    memoryFiles = memoryFiles.filter(f => f.relativePath !== p);
    return memoryFiles.length < before;
  },
  memoryCompactPreview: async () => {
    const files = memoryFiles.filter(f => !f.folder.startsWith('sessions'));
    return {
      agentId: 'claude-code', agentName: 'Claude Agent', model: 'claude-haiku-4-5-20251001',
      fileCount: files.length, totalBytes: files.reduce((sum, f) => sum + f.content.length, 0),
      maxGroups: 6, parallelMerges: 3, planDigest: 'demo-digest',
      plan: {
        systemPrompt: `You are planning a clean-up of a project's memory files. Each file below is shown by its path, size, title, description and opening text, not in full.\n\n## Files\n${files.map(f => `### ${f.relativePath}\ntitle: ${f.title}`).join('\n\n')}\n\n## Instructions\n1. Find groups of files that overlap...`,
        userMessage: 'Plan the clean-up. Respond with JSON only.',
      },
    };
  },
  memoryCompact: async (repoPath: string, options?: { model?: string }) => {
    // Simulate a real pass: staged progress events and steps, cancellable,
    // then the merge
    compactCancelled = false;
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
    const stage = (s: string, done?: number, total?: number) =>
      compactListeners.forEach(l => l({ kind: 'stage', repoPath, stage: s, ...(total ? { done, total } : {}) }));
    const step = (index: number, label: string, state: string, extra: Record<string, unknown> = {}) =>
      compactListeners.forEach(l => l({ kind: 'step', repoPath, step: {
        index, label, state, model: options?.model ?? 'claude-haiku-4-5-20251001',
        systemPrompt: index === 0 ? 'You are planning a clean-up of a project\'s memory files...' : `You are a memory compaction assistant. The project memory files below were picked for clean-up...\n\n## Files\n### ${label.replace(/^Merge \d+: /, '')}\n...`,
        userMessage: index === 0 ? 'Plan the clean-up. Respond with JSON only.' : 'Compact the memory files above. Respond with JSON only.',
        startedAt: Date.now(), inputBytes: 9000 + index * 4000, ...extra,
      } }));
    const finish = (status: Record<string, unknown>) => {
      compactListeners.forEach(l => l({ kind: 'done', repoPath, status }));
      return status;
    };

    stage('pruning');
    await sleep(600);
    stage('planning');
    step(0, 'Planning', 'running');
    for (let i = 0; i < 4; i++) {
      await sleep(500);
      if (compactCancelled) {
        step(0, 'Planning', 'cancelled', { durationMs: (i + 1) * 500 });
        return finish({ compacted: false, skippedReason: 'cancelled', filesChanged: [] });
      }
    }
    step(0, 'Planning', 'done', { startupMs: 900, durationMs: 2000, outputBytes: 1400, detail: '5 groups to merge, 2 descriptions to add' });
    // A bounded run: 3 merge steps side by side, with more groups left for the next run
    const merges = ['Merge 1: repo/overview.md, repo/tech-stack.md', 'Merge 2: conventions/naming.md', 'Merge 3: architecture/ipc-flow.md'];
    stage('merging', 0, merges.length);
    merges.forEach((label, i) => step(i + 1, label, 'running'));
    for (let i = 0; i < 6; i++) {
      await sleep(500);
      if (compactCancelled) {
        merges.forEach((label, m) => step(m + 1, label, 'cancelled', { durationMs: (i + 1) * 500 }));
        return finish({ compacted: false, skippedReason: 'cancelled', filesChanged: [] });
      }
      if (i >= 3) {
        step(i - 2, merges[i - 3], 'done', { startupMs: 1100, durationMs: (i + 1) * 500, outputBytes: 6000, detail: '1 file changed' });
        stage('merging', i - 2, merges.length);
      }
    }

    // Merge the duplicated tech-stack file into the overview
    compactedAway = memoryFiles.filter(f => f.relativePath === 'repo/tech-stack.md');
    memoryFiles = memoryFiles.filter(f => f.relativePath !== 'repo/tech-stack.md');
    return finish({
      compacted: true,
      filesChanged: ['repo/overview.md', 'repo/tech-stack.md', 'conventions/naming.md', 'architecture/ipc-flow.md', 'sessions/spike-notes.md'],
      changes: [
        { action: 'update', path: 'repo/overview.md', reason: 'Merged the tech stack details in; dropped the duplicated Electron/Svelte facts' },
        { action: 'delete', path: 'repo/tech-stack.md', reason: 'Fully covered by repo/overview.md after the merge' },
      ],
      descriptionsAdded: 2,
      describedFiles: ['conventions/naming.md', 'architecture/ipc-flow.md'],
      archivedNotes: ['sessions/spike-notes.md'],
      rejectedMerges: 1,
      tooLarge: ['architecture/event-log.md'],
      remainingGroups: 2,
      backupId: memoryBackups[0].id,
    });
  },
  memoryCompactCancel: async () => {
    compactCancelled = true;
    return true;
  },
  onMemoryCompactEvent: (cb: (e: unknown) => void) => {
    compactListeners.add(cb);
    return () => compactListeners.delete(cb);
  },
  memoryListBackups: async () => memoryBackups,
  memoryRestoreBackup: async () => ({ restored: true, filesChanged: ['repo/overview.md', 'repo/tech-stack.md'] }),
  memoryUndoCompaction: async () => {
    memoryFiles = [...memoryFiles, ...compactedAway];
    compactedAway = [];
    return { restored: true, filesChanged: ['repo/overview.md', 'repo/tech-stack.md', 'conventions/naming.md'], keptNewer: ['architecture/ipc-flow.md'] };
  },
  memoryStats: async () => {
    const nonSession = memoryFiles.filter(f => !f.folder.startsWith('sessions'));
    const conventions = nonSession.filter(f => f.folder === 'conventions');
    // Conventions in full plus an index line per other file, as main counts it
    const promptBytes = conventions.reduce((sum, f) => sum + f.content.length, 0)
      + (memoryFiles.length - conventions.length) * 90;
    return {
      promptBytes,
      budgetBytes: 16 * 1024,
      fileCount: nonSession.length,
      sessionNoteCount: memoryFiles.length - nonSession.length,
      fullFiles: conventions.map(f => f.relativePath),
      unloadedConventions: [],
      unlistedFiles: ['sessions/spike-notes.md', 'sessions/perf-audit.md'],
      lastCompactedAt: new Date(now - 7 * 60 * min).toISOString(),
      lastFilesChanged: 2,
    };
  },
  memoryBackupPreview: async (_repo: string, id: string) =>
    memoryFiles
      .filter(f => !f.folder.startsWith('sessions'))
      .map(f => ({ path: f.relativePath, bytes: f.content.length }))
      .concat(id === memoryBackups[1].id ? [{ path: 'repo/tech-stack.md', bytes: 212 }] : []),
  memoryReadBackupFile: async (_repo: string, _id: string, p: string) =>
    memoryFiles.find(f => f.relativePath === p)?.content
      ?? `---\ntitle: "Tech Stack"\n---\n\nArchived copy from before the last compaction.\n`,
  getSettings: async () => SETTINGS,
  getSettingsLeftOut: async () => null,
  saveSettings: async (next: typeof SETTINGS) => {
    Object.assign(SETTINGS, next);
  },
  dismissCutOff: async () => true,
  onSettingsChanged: () => () => {},
  listSkills: async () => DEMO_SKILLS,
  listAgentSkills: async () => DEMO_SKILLS,
  skillMissing: async () => null,
  addSkill: async (_sid: string, _fallback: string, def: { name: string; description: string; scope: string }) => {
    const root = def.scope === 'project' ? 'C:/dev/grove-bench' : 'C:/Users/demo';
    const skill = {
      name: def.name,
      description: def.description,
      source: def.scope,
      path: `${root}/.agents/skills/${def.name}/SKILL.md`,
    };
    DEMO_SKILLS.push(skill);
    return skill;
  },
  readSkill: async (_sid: string, _fallback: string, skillPath: string) => {
    const skill = DEMO_SKILLS.find((s) => s.path === skillPath);
    if (!skill) throw new Error("That skill isn't in this thread's skill folders any more");
    return {
      path: skill.path,
      content: demoSkillFiles[skill.path]
        ?? `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\nDescribe the steps for ${skill.name} here.\n`,
    };
  },
  saveSkill: async (_sid: string, _fallback: string, skillPath: string, _expected: string, content: string) => {
    const skill = DEMO_SKILLS.find((s) => s.path === skillPath);
    if (!skill) throw new Error("That skill isn't in this thread's skill folders any more");
    demoSkillFiles[skillPath] = content;
    skill.description = content.match(/^description:\s*(.*)$/m)?.[1] ?? skill.description;
    return skill;
  },
  setSkillReach: async (_sid: string, _fallback: string, skillPath: string, reach: { agents: string; projects: string }) => {
    const skill = DEMO_SKILLS.find((s) => s.path === skillPath);
    if (!skill) throw new Error("That skill isn't in this thread's skill folders any more");
    if (skill.source === 'project' && reach.projects === 'all') {
      // Claude Code runs the personal copy, so it's listed in the project's place.
      DEMO_SKILLS.splice(DEMO_SKILLS.indexOf(skill), 1, { ...skill, source: 'user', path: `C:/Users/demo/.claude/skills/${skill.name}/SKILL.md` });
      return;
    }
    const others = DEMO_SHARING.toShare.filter((s) => s.path !== skillPath);
    DEMO_SHARING = { ...DEMO_SHARING, toShare: reach.agents === 'all' ? others : [...others, skill] };
  },
  showSkillFolder: async () => {},
  openSkillInEditor: async () => {},
  getSkillSharing: async () => DEMO_SHARING,
  linkSkills: async () => {
    DEMO_SKILLS.push(...DEMO_UNLINKED);
    const done = DEMO_UNLINKED.map((s) => s.name);
    DEMO_UNLINKED = [];
    return { done, skipped: [] };
  },
  getSkillSuggestions: async () => DEMO_SUGGESTIONS,
  analyzeSkillSuggestions: async () => DEMO_SUGGESTIONS,
  dismissSkillSuggestion: async (_repo: string, id: string) => {
    DEMO_SUGGESTIONS = DEMO_SUGGESTIONS.filter((s) => s.id !== id);
  },
  checkPrerequisites: async () => ({
    git: { available: true, version: '2.47.0', meetsMinimum: true },
    gh: { available: true, version: '2.65.0', authenticated: true },
    agents: {
      'claude-code': DEMO_CLAUDE_SIGN_IN,
      codex: { available: true, authenticated: true },
    },
  }),
  checkGhPrerequisite: async () => ({ available: true, version: '2.65.0', authenticated: true }),
  checkAgentSignIn: async () => ({ git: { available: true, version: '2.47.1', meetsMinimum: true }, agents: {} }),
  listRepos: async () => [],
  // Those seedSessions adds: what is kept for any other thread is dropped.
  listThreadIds: async () => ['s-sidebar', 's-oauth', 's-oauth-ui', 's-e2e', 's-readme', 's-perf'],
  // Adding a project picks a folder without git.
  addRepo: async () => ({ kind: 'folder', path: 'C:\\Users\\sam\\notes' }),
  // A clone counts up, then is added.
  cloneProject: async ({ parent, name }: import('../shared/types.js').CloneProjectOpts) => {
    demoCloneStopped = false;
    for (let percent = 0; percent <= 100 && !demoCloneStopped; percent += 2) {
      demoCloneProgress?.({ text: `Receiving objects: ${percent}%, ${(percent * 0.84).toFixed(2)} MiB, 9.40 MiB/s`, percent });
      await new Promise((r) => setTimeout(r, 150));
    }
    return demoCloneStopped ? null : { kind: 'git', path: `${parent}\\${name}` };
  },
  stopClone: async () => { demoCloneStopped = true; },
  onCloneProgress: (callback: typeof demoCloneProgress) => { demoCloneProgress = callback; return () => {}; },
  createProject: async ({ parent, name }: import('../shared/types.js').NewProjectOpts) => ({ kind: 'git', path: `${parent}\\${name}` }),
  newProjectParent: async () => 'C:\\Users\\sam\\code',
  pickProjectParent: async () => 'D:\\work',
  repoKind: async (p: string) => (p.endsWith('notes') ? 'folder' : 'git'),
  // The added one was elsewhere before, so the question shows.
  leftBehind: async (p: string) => (!p.endsWith('notes') ? null : { from: 'C:\\Users\\sam\\Documents\\old laptop\\notes', settings: true, notes: 12, followUps: 3 }),
  bringOver: async () => {},
  hasGitIdentity: async () => true,
  listSessions: async () => [],
  hasThread: async () => true,
  resumeSession: async (id: string) => ({ id, branch: '' }),
  // Refuses a branch that's checked out already, as main does; otherwise starts.
  createSession: async (opts: { id?: string; repoPath: string; branchName: string; useExisting?: boolean; adapterType?: string }) => {
    const holder = opts.useExisting ? CHECKED_OUT[opts.repoPath]?.[opts.branchName] : undefined;
    if (holder) {
      throw new Error(`Error invoking remote method 'session:create': Error: ${holder === opts.repoPath
        ? `${opts.branchName} is checked out in the project folder. Pick Project folder to work there, or pick another branch.`
        : `${opts.branchName} is checked out at ${holder}. A branch can only be checked out in one place, so pick another branch.`}`);
    }
    return { id: opts.id ?? 'demo', branch: opts.branchName || 'claude/new-thread', agentType: opts.adapterType ?? 'claude-code' };
  },
  // Main reports a woken conversation 'running' straight away.
  wakeSession: async (id: string) => {
    const { store } = await import('./stores/sessions.svelte.js');
    store.updateStatus(id, 'running');
  },
  listWorktrees: async () => [],
  listFiles: async () => [],
  // restoreApp's last IPC call. Seed only after it, so the restore pass can't
  // stop the seeded sessions (it stops "running" sessions it doesn't
  // recognize as open tabs).
  notifyRestoreComplete: () => {
    setTimeout(() => void seedSessions(), 150);
  },
  listBookmarks: async () => [],
  listFollowUps: async () => structuredClone(demoFollowUps),
  getFollowUpsCopies: async () => [],
  // Enough of follow-ups to try the drawer and the board's column: adding
  // one, starting a thread from one and marking one done show at once.
  onFollowUpsChanged: (callback: (change: FollowUpsChange) => void) => {
    followUpListeners.add(callback);
    return () => followUpListeners.delete(callback);
  },
  addFollowUp: async (repoPath: string, title: string, details: string, priority?: FollowUpPriority) => {
    const same = demoFollowUps.find((f) => f.repoPath === repoPath && f.doneAt === undefined && f.closedAt === undefined && f.title.toLowerCase() === title.trim().toLowerCase());
    if (same) return { followUp: structuredClone(same), existing: true };
    const followUp: FollowUp = {
      id: Math.random().toString(16).slice(2, 8), repoPath, title: title.trim(), details: details.trim(), createdAt: Date.now(), priority: priority ?? 'normal',
    };
    demoFollowUps.push(followUp);
    changeFollowUp(followUp);
    return { followUp: structuredClone(followUp), existing: false };
  },
  setFollowUpDone: async (id: string, done: boolean) => {
    const f = demoFollowUps.find((x) => x.id === id);
    if (!f) return;
    // As main does: done replaces closed, and reopening drops both.
    delete f.closedAt;
    delete f.closedBySessionId;
    delete f.closeReason;
    delete f.closedBranch;
    if (done) {
      f.doneAt = Date.now();
    } else {
      delete f.doneAt;
      delete f.doneBySessionId;
      delete f.doneNote;
      delete f.doneBranch;
    }
    changeFollowUp(f);
  },
  closeFollowUp: async (id: string) => {
    const f = demoFollowUps.find((x) => x.id === id);
    if (!f || f.doneAt !== undefined || f.closedAt !== undefined) return;
    f.closedAt = Date.now();
    changeFollowUp(f);
  },
  setFollowUpPriority: async (id: string, priority: FollowUpPriority) => {
    const f = demoFollowUps.find((x) => x.id === id);
    if (!f) return;
    f.priority = priority;
    changeFollowUp(f);
  },
  followUpStarted: async (id: string, sessionId: string) => {
    const f = demoFollowUps.find((x) => x.id === id);
    if (!f) return;
    f.startedSessionIds = [...(f.startedSessionIds ?? []), sessionId];
    changeFollowUp(f);
  },
  getOpenTabs: async () => [],
  getSessionSort: async () => ({ key: 'age', dir: 'desc' }),
  getBoardViews: async () => ({ views: starterBoardViews(), activeId: DEFAULT_BOARD_VIEW_ID }),
  setBoardViews: () => {},
  getSidebarViews: async () => ({ views: starterViews({ order: 'lastActive', dir: 'desc' }), activeId: DEFAULT_VIEW_ID }),
  setSidebarViews: () => {},
  getSidebarViewFolds: async () => ({ projects: { [REPO_A]: false, [REPO_B]: false } }),
  setSidebarViewFolds: () => {},
  getSidebarWidth: async () => 320,
  getCollapsedPanels: async () => ({}),
  getCollapsedFollowUpProjects: async () => [],
  // One piece of work across both projects: the API fix and the sign-in UI that uses it.
  getConversationGroups: async () => [
    { id: 'g-oauth', name: 'OAuth refresh', sessionIds: ['s-oauth', 's-oauth-ui'] },
  ],
  getUnreadSessions: async () => [],
  setUnreadSessions: () => {},
  getTodoSessions: async () => [],
  setTodoSessions: () => {},
  getPinnedSessions: async () => [],
  setPinnedSessions: () => {},
  getSnoozedSessions: async () => ({}),
  setSnoozedSessions: () => {},
  listSkillSchedules: async () => structuredClone(demoSchedules),
  saveSkillSchedule: async (input: SkillScheduleInput) => {
    const old = demoSchedules.find((s) => s.id === input.id);
    const schedule: SkillSchedule = { ...input, id: old?.id ?? `sch-${Date.now()}`, scheduledFrom: Date.now(), checkedThrough: Date.now(), sessionIds: old?.sessionIds ?? [] };
    demoSchedules = old ? demoSchedules.map((s) => (s.id === schedule.id ? schedule : s)) : [...demoSchedules, schedule];
    return structuredClone(schedule);
  },
  deleteSkillSchedule: async (id: string) => { demoSchedules = demoSchedules.filter((s) => s.id !== id); },
  recordSkillScheduleRun: async () => null,
  onSkillScheduleDue: () => () => {},
  onSkillSchedulesChanged: () => () => {},
  onAppError: () => () => {},
  reportError: () => {},
  reportFreeze: () => {},
  reportTiming: () => {},
  logIdle: () => {},
  recordPerformanceTrace: () => new Promise((resolve) => setTimeout(() => resolve({ name: 'trace-2026-10-01T12-00-00-000Z.pftrace', sizeBytes: 12_582_912, seconds: 10 }), 10_000)),
  setAttentionBadge: () => {},
  getEventHistoryPage: async () => ({ events: [], totalCount: 0, startIndex: 0, turn: { midTurn: false, pendingPromptIds: [], agentLive: false } }),
  getEventHistoryCount: async () => 0,
  getThreadItems: async (id: string) => THREAD_ITEMS[id] ?? { tasks: [], tasksEventIndex: null, files: [] },
  searchEventHistory: async () => [],
  searchAllEventHistory: async (_ids: string[], q: string) =>
    q.toLowerCase().includes('oauth') ? CONTENT_HITS : [],
  getSessionPreviews: async (ids: string[]) =>
    Object.fromEntries(ids.filter((id) => PREVIEWS[id]).map((id) => [id, PREVIEWS[id]])),
  // The goal pinned at the top of the Thread tab.
  getConversationGoal: async (id: string) => demoGoal(id),
  getConversationGoals: async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, demoGoal(id)])),
  getDefaultBranch: async () => 'main',
  getKnownDefaultBranch: async () => 'main',
  projectCopyFiles: async (_repo: string, patterns: string[] | null) => ({ patterns: patterns ?? ['.env', '.env.local', '.env.development', '.npmrc', '.nvmrc'], files: ['.env', ...(patterns?.some((p) => p.includes('*')) ? ['apps/web/.env', 'apps/api/.env'] : [])], tracked: 1, more: false, unignored: patterns?.some((p) => p.includes('*')) ? ['apps/api/.env'] : [] }),
  readAppLog: async () => {
    const t = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
    return { more: true, text: [
      `[${t(90_000)}] [INFO] Grove Bench started`,
      `[${t(3000)}] [DEBUG] [idle] s-perf: kept awake, a turn is running`,
      `[${t(1800)}] [INFO] [token-usage] commit-message: 1,204 in, 46 out`,
      `[${t(620)}] [WARN] Background worktree sweep failed: Error: EBUSY: resource busy or locked, rmdir 'C:\\wt\\a1b2' [code EBUSY]`,
      `[${t(60)}] [ERROR] Could not read the PR's checks: Error: gh exited with code 1`,
      '    at readChecks (main.js:41210:15)',
      '    at async PrStore.refresh (main.js:41388:9)',
      `[${t(5)}] [DEBUG] [idle] s-perf: asleep after 30 minutes`,
      '',
    ].join('\n') };
  },
  threadDiskUsage: async (id: string) => {
    await new Promise((r) => setTimeout(r, 300));
    const mb = 1024 * 1024;
    const packages = freedDemo.has(id) ? 0 : 380 + (id.length * 97) % 900;
    return {
      bytes: (24 + packages * 1.2) * mb,
      partial: false,
      sharers: [],
      refilled: packages ? [{ path: 'node_modules', bytes: packages * mb }, { path: 'apps/web/node_modules', bytes: packages * 0.15 * mb }, { path: 'apps/web/.next', bytes: packages * 0.05 * mb }] : [],
    };
  },
  freeThreadSpace: async (id: string) => {
    await new Promise((r) => setTimeout(r, 800));
    freedDemo.add(id);
    return { inUse: [], pending: [] };
  },
  // Branch picker: `main` is checked out in the project folder, so picking it
  // from a worktree conversation shows the refusal.
  listBranches: async (repoPath: string) => repoPath === REPO_B
    ? ['main', 'develop', 'claude/fix-oauth-refresh', 'claude/flaky-e2e-retries', 'claude/perf-audit', 'feat/checkout-v2', 'release/1.4']
    : ['main', 'claude/sidebar-revamp', 'claude/update-readme', 'feat/branch-picker', 'fix/login-loop', 'hotfix/token-expiry'],
  listCheckedOutBranches: async (repoPath: string) => CHECKED_OUT[repoPath] ?? {},
  switchBranch: async (id: string, branch: string) => branch === 'main'
    ? { success: false, error: `"main" is already checked out in ${REPO_B}. A branch can only be checked out in one place.` }
    : { success: true, branch, sessionIds: [id] },
  syncBranch: async () => null,
  autoNameBranch: async () => null,
  // Existing-branch picker in the New Conversation dialog.
  listOpenPrs: async (repoPath: string) => repoPath === REPO_B
    ? [
      { number: 51, title: 'Checkout v2: split payment step', headRefName: 'feat/checkout-v2', author: 'jo-dev', isDraft: false, isCrossRepository: false, url: '' },
      { number: 50, title: 'Bump node to 22', headRefName: 'patch-1', author: 'outside-contributor', isDraft: false, isCrossRepository: true, url: '' },
    ]
    : [
      { number: 12, title: 'Branch picker in the message box', headRefName: 'feat/branch-picker', author: 'sam-k', isDraft: true, isCrossRepository: false, url: '' },
    ],
  // The sidebar's Waiting for my review.
  listReviewRequests: async (repoPath: string) => repoPath === REPO_B
    ? [
      { number: 51, title: 'Checkout v2: split payment step', headRefName: 'feat/checkout-v2', author: 'jo-dev', isDraft: false, isCrossRepository: false, url: '' },
      { number: 50, title: 'Bump node to 22', headRefName: 'patch-1', author: 'outside-contributor', isDraft: false, isCrossRepository: true, url: '' },
    ]
    : [],
  gitLogCommits: async () => [
    { sha: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0', shortSha: 'a1b2c3d', subject: 'Add OAuth callback route' },
    { sha: 'b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1', shortSha: 'b2c3d4e', subject: 'Wire token refresh' },
  ],
  gitRebase: async () => ({ success: true }),
  gitCherryPick: async () => ({ success: false, conflicts: ['src/auth/session.ts'] }),
  gitSquash: async () => ({ success: true }),
  // Read as the window opens, by the notice about threads in the trash.
  getTrashedThreads: async () => [],
  getSaveTrouble: async () => null,
  trashedThreadsShown: async () => [],
  takeKeptBranches: async () => [],
  // Read by the delete dialogs and Create PR; the Proxy's undefined isn't a result.
  getBranchCommits: async () => ({ commits: [] }),
  // The last file is uncommitted, the ones before it committed.
  getGitStatus: async (id: string, opts?: { scope?: string; commit?: string }) => {
    const files = GIT_STATUS[id]?.entries ?? [];
    const committed = files.slice(0, -1);
    const uncommitted = files.slice(-1);
    return {
      entries: opts?.scope !== 'branch' ? uncommitted : opts.commit ? committed.slice(0, 1) : committed,
      ...(opts?.scope === 'branch' ? { commits: DEMO_COMMITS, ...(opts.commit ? { commit: opts.commit } : {}) } : {}),
      changed: [...committed.map((f) => ({ filePath: f.filePath, committed: true })), ...uncommitted.map((f) => ({ filePath: f.filePath, uncommitted: true }))],
      committed: committed.length,
      uncommitted: uncommitted.length,
      baseRef: 'main',
    };
  },
  getFileDiff: async (_id: string, filePath: string) => ({
    kind: 'text',
    patch: [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      '@@ -10,6 +10,8 @@ export async function refreshToken(session: Session) {',
      '   const stored = await tokenStore.get(session.id);',
      '   if (!stored) return null;',
      '-  const fresh = await oauth.refresh(stored.refreshToken);',
      '-  await tokenStore.set(session.id, fresh);',
      '+  // Rotate once per request: a second rotation invalidates the first.',
      '+  const fresh = await refreshOnce(session.id, () => oauth.refresh(stored.refreshToken));',
      '+  await tokenStore.set(session.id, fresh, { expiresIn: fresh.expiresIn });',
      '+  metrics.increment(\'oauth.refresh\');',
      '   return fresh;',
      ' }',
    ].join('\n'),
  }),
  replyToPrComment: async (_id: string, _pr: unknown, commentId: string, body: string) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return { id: `comment-${Date.now()}`, author: 'demo', authorAssociation: 'OWNER', mine: true as const, replyTo: commentId, createdAt: new Date().toISOString(), body };
  },
  setPrThreadResolved: async () => { await new Promise((resolve) => setTimeout(resolve, 600)); },
  submitPrReview: async (_id: string, review: { comments: unknown[] }) => ({
    url: 'https://github.com/example/api-service/pull/42#pullrequestreview-1',
    inline: review.comments.length,
    quoted: 0,
  }),
  getPrJobLog: async () => ({
    text: [
      '> api-service@1.4.0 test:e2e',
      'FAIL tests/oauth.e2e.ts',
      '  ● refresh › renews an expired token',
      '    Expected status 200, received 401',
      '##[error]Process completed with exit code 1.',
    ].join('\n'),
    errorLine: 5,
  }),
  rerunPrFailedJobs: async () => {},
  // Branch stack states: s-oauth has an open PR with a failing check plus an
  // earlier, merged PR on the same branch; the others show the "Create PR"
  // link (s-sidebar with unpushed commits).
  // PR actions: the demo account may bypass the rules, so every action shows.
  getPrActionOptions: async () => ({ methods: ['squash', 'merge'], deleteBranchOnMerge: false, autoMergeAllowed: true, mergeQueue: false, canMergeAsAdmin: true, canEnableAutoMerge: true, canDisableAutoMerge: true, canUpdateBranch: true, canDeleteBranch: true, stackedPrs: 0 }),
  mergePr: async () => ({ merged: true, branchDeleted: true }),
  deletePrBranch: async () => ({ branchDeleted: true }),
  setPrAutoMerge: async () => {},
  setPrDraft: async () => {},
  setPrOpen: async () => {},
  updatePrBranch: async () => ({ pulled: true }),
  getPrs: async (id: string) => id === 's-oauth'
    ? [
      { number: 42, url: 'https://github.com/example/api-service/pull/42', state: 'OPEN', title: 'Fix OAuth token refresh', reviewDecision: 'REVIEW_REQUIRED', checks: { total: 3, passed: 2, failed: 1, pending: 0 }, failingChecks: ['e2e'], failingRuns: [{ repo: 'example/api-service', runId: '9120', workflow: 'CI', jobs: [{ id: '30111', name: 'e2e', seconds: 252 }] }], passedChecks: [{ name: 'lint', seconds: 22 }, { name: 'unit', seconds: 100 }], reviewers: [{ login: 'maya', state: 'commented' }], requestedReviewers: ['sam'], commentSignature: ['r:1', 'c:2'], mergeState: 'blocked', headSha: 'b2c3d4e', headRefName: 'claude/fix-oauth-refresh', baseRefName: 'main' },
      { number: 38, url: 'https://github.com/example/api-service/pull/38', state: 'MERGED', title: 'OAuth: add refresh token storage', reviewDecision: 'APPROVED', checks: { total: 3, passed: 3, failed: 0, pending: 0 }, failingChecks: [], headSha: 'a1b2c3d', headRefName: 'claude/fix-oauth-refresh', baseRefName: 'main' },
    ]
    : id === LINKED_OAUTH ? [
      { number: 17, url: 'https://github.com/example/grove-bench/pull/17', state: 'OPEN', title: 'Show a banner while a dropped session signs in again', reviewDecision: 'APPROVED', checks: { total: 2, passed: 2, failed: 0, pending: 0 }, failingChecks: [], passedChecks: [{ name: 'lint', seconds: 31 }, { name: 'test', seconds: 140 }], reviewers: [{ login: 'sam', state: 'approved' }], commentSignature: ['c:1'], mergeState: 'clean', headSha: 'c3d4e5f', headRefName: 'claude/fix-oauth-refresh', baseRefName: 'main' },
    ]
    : [],
  getPrReviewComments: async (id: string) => ({ more: false, list: id === LINKED_OAUTH ? [
    { id: 'discussion-1', author: 'sam', authorAssociation: 'MEMBER', createdAt: new Date(now - 20 * min).toISOString(), url: 'https://github.com/example/grove-bench/pull/17', body: 'Works for me. Could the banner go away by itself once the session is back?' },
  ] : [
    { id: 'review-1', author: 'maya', authorAssociation: 'MEMBER', createdAt: new Date(now - 50 * min).toISOString(), url: 'https://github.com/example/api-service/pull/42', body: 'Good find. Two things before this goes in, both on the lines below.' },
    { id: 'comment-2', author: 'maya', thread: { id: 'T2', canReply: true as const, canResolve: true as const }, authorAssociation: 'MEMBER', path: 'src/auth/refresh.ts', line: 42, hunk: '   const current = await store.read(sessionId);\n-  return rotate(current);\n+  if (current.expiresAt > Date.now()) return current;\n+  return rotate(current);', createdAt: new Date(now - 48 * min).toISOString(), url: 'https://github.com/example/api-service/pull/42', body: 'This can still rotate twice if two requests land together. Could the second one wait on the first?\n\n```ts\nif (inFlight) return inFlight;\n```' },
    { id: 'comment-3', author: 'demo', authorAssociation: 'OWNER', mine: true as const, replyTo: 'comment-2', path: 'src/auth/refresh.ts', line: 42, createdAt: new Date(now - 30 * min).toISOString(), url: 'https://github.com/example/api-service/pull/42', body: 'Good point, will do.' },
    { id: 'comment-4', author: 'maya', thread: { id: 'T4', canReply: true as const, canResolve: true as const }, authorAssociation: 'MEMBER', path: 'src/auth/session.ts', line: 18, hunk: '+  const expriy = token.expiresAt;', resolved: true as const, createdAt: new Date(now - 47 * min).toISOString(), url: 'https://github.com/example/api-service/pull/42', body: 'Typo: `expriy`.' },
  ] }),
  getLinkedStatus: async (id: string) => id !== 's-oauth' ? [] : [{
    repoPath: REPO_A, path: 'C:/Users/demo/.grove-bench/wt/a3/s-oauth', branch: 'claude/fix-oauth-refresh', uncommitted: 1,
    sync: { ahead: 0, behind: 0, upstream: 'origin/claude/fix-oauth-refresh' }, base: 'main', unmerged: 2, loose: 0,
  }],
  linkProject: async (_sessionId: string, repoPath: string) => ({ link: { repoPath, path: repoPath, branch: 'main' } }),
  unlinkProject: async () => {},
  onLinksChanged: () => () => {},
  getGitSyncStatus: async (id: string) => ({ upstream: id === 's-readme' ? null : 'origin/demo', ahead: id === 's-sidebar' ? 3 : id === 's-oauth' ? 1 : 0, behind: 0, ...(demoPublished ? { upstream: null, ahead: 0, unpublished: demoPublished } : {}) }),
  getPublishChoices: async () => ({ accounts: ['demo', 'acme'], base: 'main' }),
  publishProject: async () => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    demoPublished = 'empty';
  },
  stopPush: async () => false,
  pushBaseBranch: async () => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    demoPublished = undefined;
  },
  listCheckpoints: async () => [],
  getCheckpointDiff: async () => [
    'diff --git a/src/renderer/components/Sidebar.svelte b/src/renderer/components/Sidebar.svelte',
    '--- a/src/renderer/components/Sidebar.svelte',
    '+++ b/src/renderer/components/Sidebar.svelte',
    '@@ -12,7 +12,9 @@',
    '-  <div class="w-56 flex flex-col">',
    '+  <div class="w-72 flex flex-col">',
    '+    <SessionSearch />',
  ].join('\n'),
  listMcpServers: async () => [],
  // A second agent so screenshots can show agent choice. Only Claude Code is
  // registered in the app itself.
  listRegistryAgents: async () => [],
  getRegistryIcon: async () => null,
  refreshCatalogs: async () => ({ fetchedAt: null }),
  listAdapters: async () => [{
    id: 'claude-code', displayName: 'Claude Agent', capabilities: { mcpConfig: true, plugins: true, permissionModes: true }, isDefault: true, backgroundModel: 'claude-haiku-4-5-20251001',
    // The MCP drawer only offers controls the agent declares.
    mcp: {
      controls: { list: true, reconnect: true, toggle: true, signIn: true, contextCost: true },
      disconnectHint: 'Disconnect this server in this project. New threads here also start without it until you connect it again.',
    },
  }, {
    id: 'codex', displayName: 'Codex', capabilities: { permissionModes: true }, noCheapModel: true,
  }],
  previewClaudeAccount: async ({ name }: { name: string }) => name.trim()
    ? { ok: true as const, configDir: `C:\\Users\\demo\\.claude-${name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-')}` }
    : { ok: false as const, error: 'Enter a name for the account, such as Work.' },
  sealSecret: async () => 'enc:demo',
  plainModelKeyState: async () => ({ saved: false, canStore: true }),
  savePlainModelKey: async () => ({ saved: true, canStore: true }),
  clearPlainModelKey: async () => ({ saved: false, canStore: true }),
  listPlainModels: async () => ['gemma3:12b', 'llama3.2:3b', 'qwen3:8b'],
  testPlainModel: async () => 840,
  addClaudeAccount: async (): Promise<never> => { throw new Error('Adding accounts is not available in the demo.'); },
  getAdapterControls: async (adapterType?: string) => adapterType === 'codex' ? [
    { id: 'permissionMode', label: 'Mode', default: 'default', options: [
      { value: 'default', label: 'Ask', tone: 'info' }, { value: 'acceptEdits', label: 'Auto edit', tone: 'accent' },
    ] },
  ] : [
    { id: 'permissionMode', label: 'Mode', default: 'default', options: [
      ...CLAUDE_MODE_OPTIONS,
    ] },
    { id: 'effort', label: 'Effort', default: 'medium', options: [
      { value: 'low', label: 'Low', description: 'Fastest and cheapest; brief reasoning' },
      { value: 'medium', label: 'Medium', description: 'Balanced speed and depth' },
      { value: 'high', label: 'High', description: 'Deep reasoning' },
      { value: 'xhigh', label: 'Extra', description: 'Deeper than High; suits long coding and agentic work' },
      { value: 'max', label: 'Max', description: 'Uncapped reasoning; slow and token-hungry, for the hardest tasks' },
    ] },
  ],
  getModels: async (adapterType?: string) => adapterType === 'codex' ? [
    { id: 'codex-default', label: 'Default model', contextWindow: 400_000 },
  ] : [
    { id: 'claude-opus-5-6', label: 'Opus 5.6', contextWindow: 1_000_000 },
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', contextWindow: 1_000_000 },
    { id: 'claude-opus-5-5', label: 'Opus 5.5', contextWindow: 1_000_000 },
    { id: 'claude-opus-5', label: 'Opus 5', contextWindow: 1_000_000 },
    { id: 'claude-fable-5', label: 'Fable 5', contextWindow: 1_000_000 },
    { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', contextWindow: 1_000_000 },
    { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', contextWindow: 200_000 },
  ],
  setModel: async () => {},
  setMode: async () => {},
  getUsage: async () => ({
    available: true,
    plan: 'max',
    fetchedAt: now,
    windows: [
      { id: 'five_hour', label: '5-hour', utilization: 0.42, resetsAt: Math.round((now + 95 * min) / 1000) },
      { id: 'seven_day', label: 'Weekly', utilization: 0.18, resetsAt: Math.round((now + 3 * 24 * 60 * min) / 1000) },
      { id: 'seven_day_opus', label: 'Weekly · Opus', utilization: 0.71, resetsAt: Math.round((now + 3 * 24 * 60 * min) / 1000) },
    ],
  }),
  getCachedUsage: async () => null,
  getDailySpend: async () => 3.42,
  getThreadUsage: async () => ({ spendUsd: 1.84, tokens: { input: 1_240_000, output: 45_300 } }),
  getUsageSummary: async (since: number | null) => {
    // A week's figures, scaled down for shorter ranges.
    const share = since === null ? 1.6 : now - since < 26 * 60 * min ? 0.2 : now - since < 8 * 24 * 60 * min ? 1 : 1.4;
    const t = (usd: number, input: number, output: number, ms: number, turns: number) => ({
      usd: usd * share, input: Math.round(input * share), output: Math.round(output * share), ms: Math.round(ms * share), turns: turns === 0 ? 0 : Math.max(1, Math.round(turns * share)),
    });
    const total = t(14.62, 9_800_000, 312_000, 4.1 * 60 * 60 * 1000, 96);
    const undated = since === null ? t(2.1, 1_400_000, 41_000, 0.5 * 60 * 60 * 1000, 12) : t(0, 0, 0, 0, 0);
    // The dated turns, shared out over the range's days (11 weeks for all
    // time) with two days off in seven. Each day takes the difference of two
    // rounded running totals, so the days add up exactly.
    const dayCount = since === null ? 77 : Math.ceil((now - since) / (24 * 60 * min));
    const weights = Array.from({ length: dayCount }, (_, ago) => (ago % 7 === 3 || ago % 7 === 4 ? 0 : 3 + ((ago * 5) % 8))).reverse();
    const allWeights = weights.reduce((a, b) => a + b, 0);
    let before = 0;
    const byDay = weights.flatMap((weight, i) => {
      const from = before / allWeights;
      const to = (before += weight) / allWeights;
      if (weight === 0) return [];
      const part = (key: keyof typeof total) => {
        const dated = total[key] - undated[key];
        return key === 'usd' ? dated * (to - from) : Math.round(dated * to) - Math.round(dated * from);
      };
      const date = new Date(now);
      date.setDate(date.getDate() - (dayCount - 1 - i));
      return [{ day: localDay(date.getTime()), usd: part('usd'), input: part('input'), output: part('output'), ms: part('ms'), turns: part('turns') }];
    });
    return {
      total,
      byModel: [
        { model: 'claude-opus-5-5', agent: 'claude-code', ...t(12.9, 8_100_000, 270_000, 3.5 * 60 * 60 * 1000, 78) },
        { model: 'claude-haiku-5-5', agent: 'claude-code', ...t(0.42, 1_100_000, 22_000, 0, 0) },
        { model: 'gpt-5.5-codex', agent: 'codex', ...t(1.3, 600_000, 20_000, 0.6 * 60 * 60 * 1000, 18) },
      ],
      byThread: [
        { thread: 's-sidebar', title: 'Sidebar revamp', repoPath: REPO_A, agent: 'claude-code', removed: false, lastAt: now - 20 * min, ...t(6.1, 4_200_000, 130_000, 1.7 * 60 * 60 * 1000, 40) },
        { thread: 's-e2e', title: 'Flaky e2e retries', repoPath: REPO_B, agent: 'claude-code', removed: false, lastAt: now - 3 * 60 * min, ...t(4.4, 3_000_000, 98_000, 1.2 * 60 * 60 * 1000, 30) },
        { thread: 's-old-parser', title: 'Try the new parser', repoPath: REPO_A, agent: 'codex', removed: true, lastAt: now - 2 * 24 * 60 * min, ...t(1.3, 600_000, 20_000, 0.6 * 60 * 60 * 1000, 18) },
      ],
      byDay,
      undated,
      recordingSince: now - 9 * 24 * 60 * min,
      backfilling: false,
    };
  },
  exportThread: async () => null,
  getThreadReference: async (sessionId: string) => ({ title: 'Demo thread', text: `What was said in ${sessionId}` }),
  getPrReference: async (_repoPath: string, prNumber: number) => ({
    pr: { number: prNumber, title: 'Branch picker in the message box', body: 'Why', author: 'sam', state: 'OPEN', isDraft: false, url: '', baseRefName: 'main', headRefName: 'x', additions: 1, deletions: 0, changedFiles: 0, files: [] },
    comments: { list: [], more: false },
  }),
  exportUsage: async () => null,
  // A thread image's Download and Open file location (no disk in a browser).
  // The demo's worktrees: <anything>\wt\<id>\<file>, or a relative path.
  locateChangedFile: async (_sessionId: string, filePath: string) => {
    const p = filePath.replace(/\\/g, '/');
    const inWorktree = /\/wt\/[^/]+\/(.+)$/i.exec(p);
    return inWorktree ? { path: inWorktree[1] } : /^([a-z]:)?\//i.test(p) ? null : { path: p };
  },
  downloadImage: async (_sessionId: string, _source: unknown, name?: string) => name?.split(/[\\/]/).pop() || 'image.png',
  showImageInFolder: async () => true,
  showAttachedFileInFolder: async () => true,
  showWorktreeFileInFolder: async () => true,
  switchAgent: async () => {},
  canReturnToAgent: async () => false,
  // Mirrors the Claude Code adapter's declared controls (for Opus 5.6, the
  // default model) so the status bar
  // renders its badges in the browser demo.
  getControls: async () => ({
    descriptors: [
      { id: 'permissionMode', label: 'Mode', default: 'default', options: [
        ...CLAUDE_MODE_OPTIONS,
      ] },
      { id: 'effort', label: 'Effort', default: 'medium', options: [
        { value: 'low', label: 'Low', tone: 'muted' }, { value: 'medium', label: 'Medium', tone: 'accent-soft' },
        { value: 'high', label: 'High', tone: 'accent' }, { value: 'xhigh', label: 'Extra', tone: 'accent' },
        { value: 'max', label: 'Max', tone: 'highlight' },
      ] },
    ],
    values: { effort: 'medium' },
  }),
  setControl: async () => {},
  pluginList: async () => ({ installed: [], available: [] }),
  checkForUpdate: async () => demoUpdateStatus,
  getUpdateState: async () => ({ currentVersion: '0.0.0-alpha.2', enabled: true, status: demoUpdateStatus }),
  onUpdateStatus: (cb: (status: unknown) => void) => {
    updateListeners.add(cb);
    return () => updateListeners.delete(cb);
  },
  ptyIsAlive: async () => false,
  ptySpawn: async () => ({ ok: true }),
  ptyReplay: () => {},
  ptyClear: () => {},
  windowsBuild: () => null,
  terminalShells: async () => ['cmd', 'powershell', 'pwsh', 'git-bash', 'wsl'],
  winIsMaximized: async () => false,
  // The MCP settings tab reads `.length` of this list.
  mcpConfigList: async () => ({ servers: [] }),
  testNotification: async () => 'sent',
};

(window as unknown as { groveBench: unknown }).groveBench = new Proxy(api, {
  get(target, prop) {
    if (typeof prop !== 'string') return undefined;
    if (prop in target) return target[prop];
    // Event subscriptions return an unsubscribe fn; everything else resolves quietly.
    if (/^on[A-Z]/.test(prop)) return () => () => {};
    return () => Promise.resolve(undefined);
  },
});

// ─── Phase 1: seed sessions once the app has mounted and restored (empty) state ───
async function seedSessions() {
  const { store } = await import('./stores/sessions.svelte.js');
  (window as never as Record<string, unknown>).__demoStore = store;

  store.addSession({ id: 's-sidebar', branch: 'claude/sidebar-revamp', repoPath: REPO_A, status: 'running', displayName: 'Sidebar revamp', createdAt: now - 52 * min, lastActiveAt: now - 1 * min }, false);
  store.addSession({ id: 's-oauth', branch: 'claude/fix-oauth-refresh', repoPath: REPO_B, linkedRepos: [REPO_A], status: 'running', createdAt: now - 3 * 60 * min, lastActiveAt: now - 4 * min }, false);
  store.addSession({ id: 's-oauth-ui', branch: 'claude/fix-oauth-refresh', repoPath: REPO_A, status: 'running', displayName: 'Sign-in retry banner', createdAt: now - 2 * 60 * min, lastActiveAt: now - 9 * min }, false);
  store.addSession({ id: 's-e2e', branch: 'claude/flaky-e2e-retries', repoPath: REPO_B, status: 'running', displayName: 'Flaky e2e retries', createdAt: now - 26 * 60 * min, lastActiveAt: now - 38 * min }, false);
  store.addSession({ id: 's-readme', branch: 'claude/update-readme', repoPath: REPO_A, status: 'stopped', createdAt: now - 2 * 24 * 60 * min, lastActiveAt: now - 26 * 60 * min }, false);
  store.addSession({ id: 's-perf', branch: 'claude/perf-audit', repoPath: REPO_B, status: 'stopped', createdAt: now - 5 * 24 * 60 * min, lastActiveAt: now - 3 * 24 * 60 * min }, false);
  store.activeSessionId = 's-sidebar';
  // Phase 2 after the panes have mounted and replayed (their onMount clears messages).
  setTimeout(() => void seedConversations(), 650);
}

// ─── Phase 2: seed conversations after the panes have mounted and replayed ───
async function seedConversations() {
  const { messageStore } = await import('./stores/messages.svelte.js');

  // Full-object reassignment: key-level mutations on $state<Record> proxies
  // can silently fail to propagate (see the store's own setIsRunning note).
  messageStore.messagesBySession = {
    ...messageStore.messagesBySession,
    // Working: mid-turn, running a test command
    's-sidebar': [
      { kind: 'user', id: 'd1', text: 'Improve the left menu — richer context per agent, search across chats, and more space like the Grok side panel', uuid: 'demo-uuid-1' },
      { kind: 'text', id: 'd2', text: 'I\'ve widened the sidebar and turned each session row into a two-line card: name on top, live context underneath. Running the test suite now to verify the new subtitle logic.', uuid: '' },
      { kind: 'tool_call', id: 'd3', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'dt1', uuid: '', pending: true },
    ],
    // Waiting: blocked on a Write approval
    's-oauth': [
      { kind: 'user', id: 'd4', text: 'Fix the OAuth refresh flow — sessions drop after exactly one hour' },
      { kind: 'text', id: 'd5', text: 'Found it: the refresh token is rotated twice per request. I need to patch src/auth/refresh.ts to reuse the rotation result.', uuid: '' },
      { kind: 'permission', id: 'd6', requestId: 'dr1', toolName: 'Write', toolInput: { file_path: 'src/auth/refresh.ts' }, toolUseId: 'dt2', toolCategory: 'edit', resolved: false },
    ],
    // Idle: finished its turn with a document-style report (exercises the
    // markdown preview affordance in screenshots)
    's-e2e': [
      { kind: 'user', id: 'd7', text: 'The checkout e2e suite is flaky on CI — investigate and stabilize' },
      { kind: 'text', id: 'd8', text: [
        '## Investigation summary',
        '',
        'The flakiness came from two independent causes, both timing-related:',
        '',
        '| Test | Failure rate | Root cause |',
        '| --- | --- | --- |',
        '| checkout-guest.spec | 18% | fixed 500ms wait races the cart API |',
        '| checkout-saved-card.spec | 7% | stale session cookie between retries |',
        '',
        '## Changes made',
        '',
        '1. Replaced the fixed 500ms wait in `retry-helper.ts` with a network-idle wait',
        '2. Cleared the session cookie jar between retry attempts',
        '3. Added a `flake-report` CI step that uploads per-test retry counts',
        '',
        '## Verification',
        '',
        '40 consecutive green runs on CI, and the flake-report step shows zero retries for both specs.',
      ].join('\n'), uuid: '' },
    ],
  } as never;
  messageStore.activityBySession = {
    ...messageStore.activityBySession,
    's-sidebar': { activity: 'tool_starting', toolName: 'Bash', toolSummary: 'npm test' },
  };
  messageStore.modelBySession = { ...messageStore.modelBySession, 's-sidebar': 'claude-fable-5' };
  // System init snapshot for the active session — includes a plugin-provided
  // skill the on-disk scan can't see, so the Skills popover shows all sources.
  messageStore.systemInfoBySession = {
    ...messageStore.systemInfoBySession,
    's-sidebar': {
      tools: ['Bash', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Agent', 'WebFetch'],
      agents: ['Explore', 'Plan', 'general-purpose'],
      skills: ['code-review', 'deploy-preview', 'release-notes', 'worktree-doctor', 'changelog-bot'],
      slashCommands: ['compact', 'clear', 'code-review', 'release-notes'],
      mcpServers: [{ name: 'grove-memory', status: 'connected' }],
    },
  };
  messageStore.usageBySession = {
    ...messageStore.usageBySession,
    's-sidebar': { inputTokens: 24_312, cacheReadTokens: 210_450, cacheCreationTokens: 12_300 },
  };
  messageStore.contextWindowBySession = { ...messageStore.contextWindowBySession, 's-sidebar': 1_000_000 };
  messageStore.setIsRunning('s-sidebar', true);
  messageStore.setIsReady('s-sidebar', true);
  messageStore.setIsRunning('s-oauth', true);
  messageStore.setIsReady('s-oauth', true);
  messageStore.setIsRunning('s-e2e', false);
  messageStore.setIsReady('s-e2e', true);
}

export {};
