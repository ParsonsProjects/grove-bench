import path from 'node:path';
import { app, BrowserWindow, nativeTheme } from 'electron';
import { NIGHT, PAPER } from '../shared/brand.js';
import { z } from 'zod';
import { CLOSE_WINDOW_ACTIONS, SUBMODULE_SETUPS, TERMINAL_SHELLS, type GroveBenchSettings } from '../shared/types.js';
import { effectiveCompactTimeoutSeconds } from '../shared/compact-timeout.js';
import { migrateRaw, stampSchemaVersion, type Migration } from './persisted-state.js';
import { readJsonFile, writeFileAtomicSync } from './json-file.js';
import { logger } from './logger.js';
import { PLAIN_MODEL_JOBS, PLAIN_MODEL_PROVIDERS } from '../shared/plain-model.js';

const DEFAULT_SETTINGS: GroveBenchSettings = {
  // Permission & Security
  toolAllowRules: [],
  toolDenyRules: [],
  disabledSkills: [],
  autoSkillSuggestions: false,
  showConversationGoal: false,
  promptSuggestions: true,
  backgroundPromptSuggestions: false,

  // Agent Defaults
  defaultModels: {},
  adapterDefaults: {},
  showThinkingSummaries: true,
  cavemanMode: 'off',
  workingDirectories: [],
  defaultSystemPromptAppend: '',
  acpAgents: [],
  claudeAccounts: [],
  enabledAlphaAgents: [],
  defaultAgent: '', // empty = the open thread's agent, else Claude Code

  // Memory
  memoryAutoSave: false, // off: each save is a model call the user pays for
  memoryCompactTimeoutSeconds: 300,
  backgroundModels: {},
  plainModel: { provider: '', baseUrl: '', model: '', jobs: [] },

  // Worktree
  autoInstallDeps: false,
  submoduleSetup: 'off',
  worktreeFolder: '', // empty = the app's data folder

  // Preview
  previewAgentTools: true,

  // Sessions
  idleSleepMinutes: 30,

  // General
  defaultBaseBranch: '', // empty = auto-detect the repo's default branch
  branchNamingRule: '', // empty = copy the repo's recent branch names
  theme: 'system',
  alwaysOnTop: false,

  // Updates
  autoDownloadUpdates: true,

  // Appearance
  repoColors: {},
  groveCharacters: true,
  boardView: false,
  groveMap: false,

  // Editor
  diffViewMode: 'unified',
  defaultActivityView: 'summary',
  spellcheck: true,
  steerOnEnter: false,
  closeWindow: 'quit',
  terminalShell: 'cmd',

  // Notifications
  notifyOnTurnComplete: true,
  notifyOnPermission: true,
  notifyOnPrAlert: true,
  notifyTaskbarFlash: true,
  notifyTaskbarBadge: true,
  notifyOnPlanUsage: true,

  // Limits and alerts (0 = off)
  planUsageAlertPercent: 80,
  threadSpendLimitUsd: 0,
  dailySpendLimitUsd: 0,
  turnToolCallLimit: 0,
  turnMinutesLimit: 0,

  // Privacy
  analyticsEnabled: false,
  analyticsPrompted: false,
  crashReportsEnabled: false,
  onlineCatalogs: true,
};

// ─── Schema versioning ───

/** Bump when a saved field changes meaning or shape, and add a migration
 *  below. Adding a new field with a default needs no bump — validation fills
 *  it in. */
export const SETTINGS_SCHEMA_VERSION = 8;

/** `SETTINGS_MIGRATIONS[n]` upgrades a version-n settings object to n+1. */
export const SETTINGS_MIGRATIONS: readonly Migration[] = [
  // 0 → 1: everything written before schema versioning.
  //  - `extendedThinking` (boolean) was replaced by `defaultThinkingLevel`.
  //  - `devCommand` belonged to the removed host-managed dev server feature.
  //  - `skillSuggestions` was renamed to `autoSkillSuggestions` when the
  //    default flipped to off; the old saved `true` was the shipped default,
  //    not an opt-in, so it is not carried over.
  //  - 'main' was the old shipped default for `defaultBaseBranch`; the field is
  //    now an explicit override (empty = auto-detect the repo's default
  //    branch), so the legacy default value means unset. Auto-detect still
  //    resolves to main wherever main really is the default branch.
  (raw) => {
    const { extendedThinking: _legacy, devCommand: _devCommand, skillSuggestions: _skillSuggestions, ...rest } = raw;
    if (rest.defaultBaseBranch === 'main') rest.defaultBaseBranch = '';
    return rest;
  },
  // 1 → 2: `defaultThinkingLevel` (Claude's thinking levels, hand-written)
  // became `adapterDefaults`, keyed by adapter id then control id, so each
  // adapter's own control descriptors drive the Settings UI. The saved level
  // moves under the Claude Code adapter's `thinking` control.
  (raw) => {
    const { defaultThinkingLevel, ...rest } = raw;
    const existing = (typeof rest.adapterDefaults === 'object' && rest.adapterDefaults !== null)
      ? (rest.adapterDefaults as Record<string, Record<string, string>>)
      : {};
    if (typeof defaultThinkingLevel === 'string' && defaultThinkingLevel) {
      rest.adapterDefaults = {
        ...existing,
        'claude-code': { ...(existing['claude-code'] ?? {}), thinking: defaultThinkingLevel },
      };
    } else {
      rest.adapterDefaults = existing;
    }
    return rest;
  },
  // 2 → 3: the app-level "auto-accept edits + read-only commands" mode was
  // renamed from 'auto' to 'readSafe' so that 'auto' can mean the provider's
  // native auto mode (Claude Code's classifier). A saved 'auto' predates the
  // native mode, so it keeps its old meaning.
  (raw) => {
    if (raw.defaultPermissionMode === 'auto') raw.defaultPermissionMode = 'readSafe';
    return raw;
  },
  // 3 → 4: Claude's thinking budgets gave way to the Effort control. On
  // adaptive-thinking models Claude Code ignored the Low/Medium/High budgets,
  // and those models now offer Thinking as On/Off only, so a saved budget
  // default is dropped. 'off' and 'adaptive' keep their meaning.
  (raw) => {
    const defaults = raw.adapterDefaults as Record<string, Record<string, string>> | undefined;
    const claude = defaults?.['claude-code'];
    if (claude && ['low', 'medium', 'high'].includes(claude.thinking)) {
      const { thinking: _budget, ...rest } = claude;
      raw.adapterDefaults = { ...defaults, 'claude-code': rest };
    }
    return raw;
  },
  // 4 → 5: `defaultModel` was one string for every agent, so a Claude model
  // would have been handed to any other agent. It became `defaultModels`,
  // keyed by adapter id. Claude Code was the only agent before this, so a
  // saved model moves under it.
  (raw) => {
    const { defaultModel, ...rest } = raw;
    const existing = (typeof rest.defaultModels === 'object' && rest.defaultModels !== null)
      ? (rest.defaultModels as Record<string, string>)
      : {};
    rest.defaultModels = typeof defaultModel === 'string' && defaultModel
      ? { ...existing, 'claude-code': defaultModel }
      : existing;
    return rest;
  },
  // 5 → 6: `memoryModel` was one model for every agent's background calls,
  // so a Claude model would have been handed to any other agent. It became
  // `backgroundModels`, keyed by adapter id, and each adapter declares its own
  // cheap default. The old shipped default ('claude-haiku-4-5') is dropped:
  // the Claude adapter's own default is the same model. Any other saved model
  // moves under Claude Code, the only agent before this. An empty value
  // ("provider default") has no per-agent equivalent and is dropped too.
  (raw) => {
    const { memoryModel, ...rest } = raw;
    const existing = (typeof rest.backgroundModels === 'object' && rest.backgroundModels !== null)
      ? (rest.backgroundModels as Record<string, string>)
      : {};
    rest.backgroundModels = typeof memoryModel === 'string' && memoryModel && memoryModel !== 'claude-haiku-4-5'
      ? { ...existing, 'claude-code': memoryModel }
      : existing;
    return rest;
  },
  // 6 → 7: `defaultPermissionMode` was one mode for every agent, but which
  // modes exist depends on the agent and model. It became the
  // `permissionMode` entry in `adapterDefaults`, set per agent like the other
  // controls. Claude Code was the only agent before this, so a saved mode
  // moves under it. 'default' is the adapter's own default and is not stored.
  // Bypass Permissions was removed: new conversations never started in it,
  // so a saved 'bypassPermissions' is dropped, along with the setting that
  // hid it (`disableBypassMode`).
  (raw) => {
    const { defaultPermissionMode, disableBypassMode: _disableBypassMode, ...rest } = raw;
    const existing = (typeof rest.adapterDefaults === 'object' && rest.adapterDefaults !== null)
      ? (rest.adapterDefaults as Record<string, Record<string, string>>)
      : {};
    if (typeof defaultPermissionMode === 'string' && defaultPermissionMode
      && defaultPermissionMode !== 'default' && defaultPermissionMode !== 'bypassPermissions') {
      rest.adapterDefaults = {
        ...existing,
        'claude-code': { ...(existing['claude-code'] ?? {}), permissionMode: defaultPermissionMode },
      };
    }
    return rest;
  },
  // 7 → 8: idle conversations now go to sleep (agent process shut down, the
  // conversation stays open) instead of being stopped and closed, so
  // `idleAutoStopMinutes` became `idleSleepMinutes`. The saved number of
  // minutes, including 0 for off, carries over.
  (raw) => {
    const { idleAutoStopMinutes, ...rest } = raw;
    if (idleAutoStopMinutes !== undefined && rest.idleSleepMinutes === undefined) {
      rest.idleSleepMinutes = idleAutoStopMinutes;
    }
    return rest;
  },
];

// ─── Validation ───

const toolRuleSchema = z.object({ pattern: z.string() });
const hexColor = z.string();

/** An agent's variables. One bad value, in a file edited by hand, is left out
 *  on its own: the others may be keys, which the next save would lose. */
const agentEnvSchema = z.record(z.string(), z.unknown()).transform((env) => {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') kept[name] = String(value);
    else logger.warn(`[settings] Left out an agent's variable ${name}: its value isn't text`);
  }
  return kept;
});

/** Field-level validation: an invalid value falls back to its default rather
 *  than rejecting the whole file (`.catch`). Unknown keys are dropped. */
const settingsSchema = z.object({
  toolAllowRules: z.array(toolRuleSchema).catch(DEFAULT_SETTINGS.toolAllowRules),
  toolDenyRules: z.array(toolRuleSchema).catch(DEFAULT_SETTINGS.toolDenyRules),
  disabledSkills: z.array(z.string()).catch(DEFAULT_SETTINGS.disabledSkills),
  autoSkillSuggestions: z.boolean().catch(DEFAULT_SETTINGS.autoSkillSuggestions),
  showConversationGoal: z.boolean().catch(DEFAULT_SETTINGS.showConversationGoal),
  promptSuggestions: z.boolean().catch(DEFAULT_SETTINGS.promptSuggestions),
  backgroundPromptSuggestions: z.boolean().catch(DEFAULT_SETTINGS.backgroundPromptSuggestions),

  defaultModels: z.record(z.string(), z.string()).catch(DEFAULT_SETTINGS.defaultModels),
  adapterDefaults: z.record(z.string(), z.record(z.string(), z.string())).catch(DEFAULT_SETTINGS.adapterDefaults),
  showThinkingSummaries: z.boolean().catch(DEFAULT_SETTINGS.showThinkingSummaries),
  cavemanMode: z.enum(['off', 'lite', 'full', 'ultra']).catch(DEFAULT_SETTINGS.cavemanMode),
  workingDirectories: z.array(z.string()).catch(DEFAULT_SETTINGS.workingDirectories),
  defaultSystemPromptAppend: z.string().catch(DEFAULT_SETTINGS.defaultSystemPromptAppend),
  acpAgents: z.array(z.object({
    id: z.string().catch(''),
    name: z.string().catch(''),
    command: z.string(),
    args: z.array(z.string()).catch([]),
    env: agentEnvSchema.optional().catch(undefined),
  })).catch(DEFAULT_SETTINGS.acpAgents),
  claudeAccounts: z.array(z.object({
    id: z.string().catch(''),
    name: z.string(),
    configDir: z.string().catch(''),
  })).catch(DEFAULT_SETTINGS.claudeAccounts),
  enabledAlphaAgents: z.array(z.string()).catch(DEFAULT_SETTINGS.enabledAlphaAgents),
  defaultAgent: z.string().catch(DEFAULT_SETTINGS.defaultAgent),

  memoryAutoSave: z.boolean().catch(DEFAULT_SETTINGS.memoryAutoSave),
  // Stored as compaction will use it, so Settings shows the value in use.
  memoryCompactTimeoutSeconds: z.number().transform(effectiveCompactTimeoutSeconds)
    .catch(DEFAULT_SETTINGS.memoryCompactTimeoutSeconds),
  backgroundModels: z.record(z.string(), z.string()).catch(DEFAULT_SETTINGS.backgroundModels),
  plainModel: z.object({
    provider: z.enum(['', ...PLAIN_MODEL_PROVIDERS]),
    baseUrl: z.string().catch(''),
    model: z.string().catch(''),
    jobs: z.array(z.enum(PLAIN_MODEL_JOBS)).catch([]),
  }).catch(DEFAULT_SETTINGS.plainModel),

  autoInstallDeps: z.boolean().catch(DEFAULT_SETTINGS.autoInstallDeps),
  submoduleSetup: z.enum(SUBMODULE_SETUPS).catch(DEFAULT_SETTINGS.submoduleSetup),
  worktreeFolder: z.string().trim().catch(DEFAULT_SETTINGS.worktreeFolder),

  previewAgentTools: z.boolean().catch(DEFAULT_SETTINGS.previewAgentTools),

  idleSleepMinutes: z.number().finite().nonnegative().catch(DEFAULT_SETTINGS.idleSleepMinutes),

  defaultBaseBranch: z.string().catch(DEFAULT_SETTINGS.defaultBaseBranch),
  branchNamingRule: z.string().catch(DEFAULT_SETTINGS.branchNamingRule),
  theme: z.enum(['system', 'dark', 'light']).catch(DEFAULT_SETTINGS.theme),
  alwaysOnTop: z.boolean().catch(DEFAULT_SETTINGS.alwaysOnTop),

  autoDownloadUpdates: z.boolean().catch(DEFAULT_SETTINGS.autoDownloadUpdates),

  repoColors: z.record(z.string(), hexColor).catch(DEFAULT_SETTINGS.repoColors),
  groveCharacters: z.boolean().catch(DEFAULT_SETTINGS.groveCharacters),
  boardView: z.boolean().catch(DEFAULT_SETTINGS.boardView),
  groveMap: z.boolean().catch(DEFAULT_SETTINGS.groveMap),

  diffViewMode: z.enum(['unified', 'side-by-side']).catch(DEFAULT_SETTINGS.diffViewMode),
  defaultActivityView: z.enum(['detailed', 'summary', 'focus']).catch(DEFAULT_SETTINGS.defaultActivityView),
  spellcheck: z.boolean().catch(DEFAULT_SETTINGS.spellcheck),
  steerOnEnter: z.boolean().catch(DEFAULT_SETTINGS.steerOnEnter),
  closeWindow: z.enum(CLOSE_WINDOW_ACTIONS).catch(DEFAULT_SETTINGS.closeWindow),
  terminalShell: z.enum(TERMINAL_SHELLS).catch(DEFAULT_SETTINGS.terminalShell),

  notifyOnTurnComplete: z.boolean().catch(DEFAULT_SETTINGS.notifyOnTurnComplete),
  notifyOnPermission: z.boolean().catch(DEFAULT_SETTINGS.notifyOnPermission),
  notifyOnPrAlert: z.boolean().catch(DEFAULT_SETTINGS.notifyOnPrAlert),
  notifyTaskbarFlash: z.boolean().catch(DEFAULT_SETTINGS.notifyTaskbarFlash),
  notifyTaskbarBadge: z.boolean().catch(DEFAULT_SETTINGS.notifyTaskbarBadge),
  notifyOnPlanUsage: z.boolean().catch(DEFAULT_SETTINGS.notifyOnPlanUsage),

  planUsageAlertPercent: z.number().finite().min(0).max(100).catch(DEFAULT_SETTINGS.planUsageAlertPercent),
  threadSpendLimitUsd: z.number().finite().nonnegative().catch(DEFAULT_SETTINGS.threadSpendLimitUsd),
  dailySpendLimitUsd: z.number().finite().nonnegative().catch(DEFAULT_SETTINGS.dailySpendLimitUsd),
  turnToolCallLimit: z.number().int().nonnegative().catch(DEFAULT_SETTINGS.turnToolCallLimit),
  turnMinutesLimit: z.number().finite().nonnegative().catch(DEFAULT_SETTINGS.turnMinutesLimit),

  analyticsEnabled: z.boolean().catch(DEFAULT_SETTINGS.analyticsEnabled),
  analyticsPrompted: z.boolean().catch(DEFAULT_SETTINGS.analyticsPrompted),
  crashReportsEnabled: z.boolean().catch(DEFAULT_SETTINGS.crashReportsEnabled),
  onlineCatalogs: z.boolean().catch(DEFAULT_SETTINGS.onlineCatalogs),
}) satisfies z.ZodType<GroveBenchSettings, unknown>;

/**
 * Normalize an arbitrary object into a complete, valid settings object:
 * missing fields get their defaults, invalid values fall back to defaults,
 * unknown keys are dropped. Never throws.
 */
export function validateSettings(raw: unknown): GroveBenchSettings {
  const input = typeof raw === 'object' && raw !== null ? raw : {};
  const result = settingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...input });
  return result.success ? result.data : { ...DEFAULT_SETTINGS };
}

/** Migrate + validate a parsed settings.json. Exported for tests. */
export function upgradeSettings(raw: unknown): { settings: GroveBenchSettings; migrated: boolean; fromVersion: number } {
  const { data, migrated, fromVersion, newerThanApp } = migrateRaw(raw, SETTINGS_MIGRATIONS, SETTINGS_SCHEMA_VERSION);
  if (newerThanApp) {
    console.warn(`[settings] settings.json is schema v${fromVersion}, newer than this app (v${SETTINGS_SCHEMA_VERSION}); unknown fields will be dropped on next save`);
  }
  return { settings: validateSettings(data), migrated, fromVersion };
}

let cached: GroveBenchSettings | null = null;
/** settings.json existed but couldn't be read, so defaults stood in for it.
 *  Saving is refused until the app restarts: the renderer's copy may have
 *  started from those defaults, and saving it would replace the user's real
 *  settings (their tool deny rules among them). */
let readFailed = false;

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function writeSettingsFile(settings: GroveBenchSettings): void {
  writeFileAtomicSync(getSettingsPath(), JSON.stringify(stampSchemaVersion(settings, SETTINGS_SCHEMA_VERSION), null, 2));
}

export function loadSettings(): GroveBenchSettings {
  const read = readJsonFile(getSettingsPath());
  if (read.kind === 'unreadable') {
    // Keep what was read before. With nothing yet, use defaults without
    // caching them, so the next call reads the file again.
    if (cached) return cached;
    readFailed = true;
    return { ...DEFAULT_SETTINGS };
  }
  if (read.kind !== 'ok') {
    // Missing, or damaged (a copy is kept beside it).
    cached = { ...DEFAULT_SETTINGS };
    return cached;
  }
  const { settings, migrated } = upgradeSettings(read.value);
  cached = settings;
  // Persist the upgraded shape so the migration only runs once.
  if (migrated) {
    try { writeSettingsFile(settings); } catch (err) { logger.warn('[settings] could not save migrated settings:', err); }
  }
  return cached;
}

export function getSettings(): GroveBenchSettings {
  if (!cached) return loadSettings();
  return cached;
}

export function saveSettings(settings: GroveBenchSettings): void {
  if (readFailed) {
    throw new Error("Your settings file couldn't be read, so the settings shown may be defaults and saving could replace your real ones. Restart Grove Bench and try again.");
  }
  const clean = validateSettings(settings);
  writeSettingsFile(clean);
  cached = clean;
}

/** Test hook: forget the cached settings and any earlier read failure. */
export function resetSettingsCache(): void {
  cached = null;
  readFailed = false;
}

export function applyImmediateEffects(win: BrowserWindow | null, settings: GroveBenchSettings): void {
  // Sets prefers-color-scheme, which picks the renderer's palette
  // (globals.css), along with native menus and Preview pages.
  nativeTheme.themeSource = settings.theme;
  if (win && !win.isDestroyed()) {
    win.setAlwaysOnTop(settings.alwaysOnTop);
    win.setBackgroundColor(windowBackground());
  }
}

/** The theme's background (brand.ts), for the window behind the page: what
 *  shows while it first paints or a resize uncovers new space, which would
 *  otherwise flash white in the dark theme. */
export function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? NIGHT.background : PAPER.background;
}
