import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, nativeTheme } from 'electron';
import { NIGHT, PAPER } from '../shared/brand.js';
import { z } from 'zod';
import { CLOSE_WINDOW_ACTIONS, LOG_LEVELS, SUBMODULE_SETUPS, TERMINAL_SHELLS, type GroveBenchSettings, type SettingsLeftOut } from '../shared/types.js';
import { effectiveCompactTimeoutSeconds } from '../shared/compact-timeout.js';
import { isRecord, migrateRaw, stampSchemaVersion, type Migration, type RawRecord } from './persisted-state.js';
import { readJsonFile, writeFileAtomicSync } from './json-file.js';
import { logger, setLogLevel } from './logger.js';
import { withAgentIds } from './adapters/acp/agent-ids.js';
import { samePath } from '../shared/project-path.js';
import { settingsKey } from '../shared/project-settings.js';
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
  projectSettings: {},
  theme: 'system',
  alwaysOnTop: false,
  logLevel: 'debug',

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
 *  it in. One removed without a bump goes in RETIRED_SETTINGS. */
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

/** What the settings being checked hold that can't be read, in plain words,
 *  for the user (SettingsLeftOut). Never a value: it may be a key. */
let leftOut: string[] = [];

/** A list that keeps the entries it can read. One bad entry, in a file edited
 *  by hand or written by a newer version, is left out on its own. `lost` says
 *  what that means, when it isn't plain from the entry being gone. */
function listOf<T extends z.ZodType>(item: T, what: string, lost = '') {
  return z.unknown().transform((value): z.infer<T>[] => {
    if (!Array.isArray(value)) {
      if (value !== null && value !== undefined) leftOut.push(`every ${what}${lost}`);
      return [];
    }
    return value.flatMap((entry: unknown, i) => {
      const read = item.safeParse(entry);
      if (read.success) return [read.data];
      const name = isRecord(entry) && typeof entry.name === 'string' && entry.name ? ` (${entry.name})` : '';
      leftOut.push(`${what} ${i + 1}${name}${lost}`);
      return [];
    });
  });
}

/** The same for values saved by name (an agent's id, a project's folder). */
function recordOf<T extends z.ZodType>(item: T, what: string, all: string) {
  return z.unknown().transform((value): Record<string, z.infer<T>> => {
    if (!isRecord(value)) {
      if (value !== null && value !== undefined) leftOut.push(all);
      return {};
    }
    return Object.fromEntries(Object.entries(value).flatMap(([name, entry]) => {
      const read = item.safeParse(entry);
      if (read.success) return [[name, read.data]];
      leftOut.push(`${what} ${name}`);
      return [];
    }));
  });
}

/** Text, or a number or true/false written without quotes. */
const looseText = z.union([z.string(), z.number(), z.boolean()]).transform(String);

// Fields of an entry this version doesn't know are kept (looseObject), so a
// save here doesn't take away what a newer version wrote.
const toolRuleSchema = z.looseObject({ pattern: z.string() });
/** A deny rule written as plain text is read as its pattern: left out, it
 *  would let through what it refuses. An allow rule isn't, as that would
 *  allow more than before. */
const denyRuleSchema = z.preprocess((rule) => (typeof rule === 'string' ? { pattern: rule } : rule), toolRuleSchema);
const hexColor = z.string();

/** Field-level validation: an invalid value falls back to its default rather
 *  than rejecting the whole file (`.catch`), and SINGLE_SETTINGS names it for
 *  the user. Unknown keys are dropped. */
const settingsSchema = z.object({
  toolAllowRules: listOf(toolRuleSchema, 'tool allow rule'),
  toolDenyRules: listOf(denyRuleSchema, 'tool deny rule', ', so what it refused no longer is'),
  disabledSkills: listOf(z.string(), 'turned-off skill', ', so it may be on again'),
  autoSkillSuggestions: z.boolean().catch(DEFAULT_SETTINGS.autoSkillSuggestions),
  showConversationGoal: z.boolean().catch(DEFAULT_SETTINGS.showConversationGoal),
  promptSuggestions: z.boolean().catch(DEFAULT_SETTINGS.promptSuggestions),
  backgroundPromptSuggestions: z.boolean().catch(DEFAULT_SETTINGS.backgroundPromptSuggestions),

  defaultModels: recordOf(z.string(), 'default model for', 'all default models'),
  adapterDefaults: recordOf(recordOf(z.string(), "an agent's default", "an agent's defaults"), 'defaults for', "all agents' defaults"),
  showThinkingSummaries: z.boolean().catch(DEFAULT_SETTINGS.showThinkingSummaries),
  cavemanMode: z.enum(['off', 'lite', 'full', 'ultra']).catch(DEFAULT_SETTINGS.cavemanMode),
  workingDirectories: listOf(z.string(), 'folder outside the project'),
  defaultSystemPromptAppend: z.string().catch(DEFAULT_SETTINGS.defaultSystemPromptAppend),
  acpAgents: listOf(z.looseObject({
    id: z.string().catch(''),
    name: z.string().catch(''),
    command: z.string(),
    // Without all of its arguments an agent would run as something else.
    args: z.array(looseText).nullish().transform((args) => args ?? []),
    // The other variables may be keys, so one bad value doesn't take them.
    env: recordOf(looseText, "an agent's variable", "an agent's variables")
      .transform((env) => (Object.keys(env).length > 0 ? env : undefined)).optional(),
  }), 'agent'),
  claudeAccounts: listOf(z.looseObject({
    id: z.string().catch(''),
    name: z.string(),
    configDir: z.string().nullish().transform((dir) => dir ?? ''),
  }), 'Claude account'),
  enabledAlphaAgents: listOf(z.string(), 'turned-on alpha agent'),
  defaultAgent: z.string().catch(DEFAULT_SETTINGS.defaultAgent),

  memoryAutoSave: z.boolean().catch(DEFAULT_SETTINGS.memoryAutoSave),
  // Stored as compaction will use it, so Settings shows the value in use.
  memoryCompactTimeoutSeconds: z.number().transform(effectiveCompactTimeoutSeconds)
    .catch(DEFAULT_SETTINGS.memoryCompactTimeoutSeconds),
  backgroundModels: recordOf(z.string(), 'background model for', 'all background models'),
  plainModel: z.object({
    provider: z.enum(['', ...PLAIN_MODEL_PROVIDERS]),
    baseUrl: z.string().catch(''),
    model: z.string().catch(''),
    jobs: listOf(z.enum(PLAIN_MODEL_JOBS), 'job for the model API'),
  }).catch(DEFAULT_SETTINGS.plainModel),

  autoInstallDeps: z.boolean().catch(DEFAULT_SETTINGS.autoInstallDeps),
  submoduleSetup: z.enum(SUBMODULE_SETUPS).catch(DEFAULT_SETTINGS.submoduleSetup),
  worktreeFolder: z.string().trim().catch(DEFAULT_SETTINGS.worktreeFolder),

  previewAgentTools: z.boolean().catch(DEFAULT_SETTINGS.previewAgentTools),

  idleSleepMinutes: z.number().finite().nonnegative().catch(DEFAULT_SETTINGS.idleSleepMinutes),

  defaultBaseBranch: z.string().catch(DEFAULT_SETTINGS.defaultBaseBranch),
  branchNamingRule: z.string().catch(DEFAULT_SETTINGS.branchNamingRule),
  projectSettings: recordOf(z.looseObject({
    baseBranch: z.string().optional(),
    branchNamingRule: z.string().optional(),
    permissionModes: z.record(z.string(), z.string()).optional(),
    copyFiles: z.array(z.string()).optional(),
    setupCommand: z.string().optional(),
  }), 'settings of the project', "all projects' own settings"),
  theme: z.enum(['system', 'dark', 'light']).catch(DEFAULT_SETTINGS.theme),
  logLevel: z.enum(LOG_LEVELS).catch(DEFAULT_SETTINGS.logLevel),
  alwaysOnTop: z.boolean().catch(DEFAULT_SETTINGS.alwaysOnTop),

  autoDownloadUpdates: z.boolean().catch(DEFAULT_SETTINGS.autoDownloadUpdates),

  repoColors: recordOf(hexColor, 'colour for', 'all project colours'),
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

type Fields = typeof settingsSchema.shape;
type SingleSetting = { [K in keyof Fields]: Fields[K] extends z.ZodCatch ? K : never }[keyof Fields];

const NO_LIMIT = ', so there is no limit now';

/** What Settings calls each setting with one value, to say which went back
 *  to its default. */
const SINGLE_SETTINGS: Record<SingleSetting, string> = {
  autoSkillSuggestions: 'Suggest skills automatically',
  showConversationGoal: 'Show the thread goal',
  promptSuggestions: 'Suggest the next prompt',
  backgroundPromptSuggestions: 'Also suggest with other agents',
  showThinkingSummaries: 'Show thinking summaries',
  cavemanMode: 'Response style',
  defaultSystemPromptAppend: 'System prompt append',
  defaultAgent: 'Default agent',
  memoryAutoSave: 'Auto-save project memory',
  memoryCompactTimeoutSeconds: 'Compaction timeout',
  plainModel: 'Model API',
  autoInstallDeps: 'Auto-install dependencies',
  submoduleSetup: 'Submodules in new worktrees',
  worktreeFolder: 'Worktree folder',
  previewAgentTools: 'Let the agent use the Preview browser',
  idleSleepMinutes: 'Sleep idle threads',
  defaultBaseBranch: 'Default base branch',
  branchNamingRule: 'Branch naming rule',
  theme: 'Theme',
  alwaysOnTop: 'Always on top',
  logLevel: 'What the app log keeps',
  autoDownloadUpdates: 'Download updates automatically',
  groveCharacters: 'Show grove characters',
  boardView: 'Board',
  groveMap: 'Grove map',
  diffViewMode: 'Default diff view',
  defaultActivityView: 'Default thread view',
  spellcheck: 'Spell checking',
  steerOnEnter: 'While the agent works, Enter',
  closeWindow: 'When you close the window',
  terminalShell: 'Terminal shell',
  notifyOnTurnComplete: 'Notification when an agent finishes a turn',
  notifyOnPermission: 'Notification when an agent is waiting on you',
  notifyOnPrAlert: 'Notification of PR activity',
  notifyTaskbarFlash: 'Flash the taskbar button',
  notifyTaskbarBadge: 'Badge the taskbar icon',
  notifyOnPlanUsage: 'Notification when plan usage reaches your alert level',
  planUsageAlertPercent: 'Plan usage alert',
  threadSpendLimitUsd: `Spend limit per thread${NO_LIMIT}`,
  dailySpendLimitUsd: `Daily spend limit${NO_LIMIT}`,
  turnToolCallLimit: `Tool calls per turn${NO_LIMIT}`,
  turnMinutesLimit: `Minutes per turn${NO_LIMIT}`,
  analyticsEnabled: 'Send anonymous usage data',
  analyticsPrompted: 'Whether you were asked about usage data',
  crashReportsEnabled: 'Send crash reports',
  onlineCatalogs: 'Look up agents and models online',
};

/** Name the single settings in `input` whose value can't be read. */
function noteDefaulted(input: RawRecord): void {
  for (const key of Object.keys(SINGLE_SETTINGS) as SingleSetting[]) {
    if (input[key] === undefined || input[key] === null) continue;
    if (!settingsSchema.shape[key].unwrap().safeParse(input[key]).success) leftOut.push(SINGLE_SETTINGS[key]);
  }
}

/** Fields earlier versions wrote at this schema version, and gone since. */
const RETIRED_SETTINGS = new Set(['memoryAutoCompact']);

/** Fields in `input` that this version doesn't know, and so would drop. */
function noteUnknown(input: RawRecord): void {
  const unknown = Object.keys(input).filter((key) => !(key in settingsSchema.shape) && key !== 'leftOut' && !RETIRED_SETTINGS.has(key));
  if (unknown.length > 0) leftOut.push(`settings this version of Grove Bench doesn't have: ${unknown.join(', ')}`);
}

/**
 * Normalize an arbitrary object into a complete, valid settings object:
 * missing fields get their defaults, invalid values fall back to defaults,
 * unknown keys are dropped, and an agent saved without an id gets the one
 * it has had. Never throws.
 */
export function validateSettings(raw: unknown): GroveBenchSettings {
  leftOut = [];
  const input = isRecord(raw) ? raw : {};
  noteDefaulted(input);
  const result = settingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...input });
  if (!result.success) return { ...DEFAULT_SETTINGS };
  return { ...result.data, acpAgents: withAgentIds(result.data.acpAgents) };
}

/** Migrate + validate a parsed settings.json. `leftOut`: what in it couldn't
 *  be read, in plain words. Exported for tests. */
export function upgradeSettings(raw: unknown): { settings: GroveBenchSettings; migrated: boolean; fromVersion: number; newerThanApp: boolean; leftOut: string[] } {
  const { data, migrated, fromVersion, newerThanApp } = migrateRaw(raw, SETTINGS_MIGRATIONS, SETTINGS_SCHEMA_VERSION);
  if (newerThanApp) {
    console.warn(`[settings] settings.json is schema v${fromVersion}, newer than this app (v${SETTINGS_SCHEMA_VERSION}); unknown fields will be dropped on next save`);
  }
  const settings = validateSettings(data); // fills leftOut
  // An older file's fields are gone on purpose.
  if (fromVersion >= SETTINGS_SCHEMA_VERSION) noteUnknown(data);
  return { settings, migrated, fromVersion, newerThanApp, leftOut: [...new Set(leftOut)] };
}

let cached: GroveBenchSettings | null = null;
/** settings.json existed but couldn't be read, so defaults stood in for it.
 *  Saving is refused until the app restarts: the renderer's copy may have
 *  started from those defaults, and saving it would replace the user's real
 *  settings (their tool deny rules among them). */
let readFailed = false;

/** What was left out of the settings and not yet dismissed (settingsLeftOut).
 *  Kept in settings.json too, so a save or a restart before the user has seen
 *  it doesn't end in silence. */
let notice: { items: string[]; copies: string[] } | null = null;
/** The file on disk holds something the settings in memory don't, and there
 *  is no copy of it yet: it is copied before it is written over. */
let copyFirst = false;
/** The file on disk is a newer version's, with nothing saved over it yet. */
let newerFile = false;

/** `copy`: how a notice was first saved, with one path. */
const noticeSchema = z.object({
  items: z.array(z.string()).min(1),
  copies: z.array(z.string()).catch([]),
  copy: z.string().nullish().catch(null),
}).transform(({ items, copies, copy }) => ({ items, copies: copy ? [copy, ...copies] : copies }));

/** Copy settings.json beside itself, under a name its content gives: the same
 *  file read at several launches makes one copy. */
function keepCopy(): void {
  const file = getSettingsPath();
  const hash = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
  const copy = path.join(path.dirname(file), `settings-copy-${hash}.json`);
  fs.copyFileSync(file, copy);
  copyFirst = false;
  // Each holds what the ones before it no longer do.
  if (notice) notice = { ...notice, copies: [...new Set([...notice.copies, copy])] };
}

/** Copy it now, or, when that fails, before the first save. */
function copyBeforeSaving(): void {
  copyFirst = true;
  try { keepCopy(); } catch (err) { logger.warn('[settings] could not copy settings.json:', err); }
}

/** What the user should be told was left out of their settings, or null. */
export function settingsLeftOut(): SettingsLeftOut | null {
  return notice && { items: notice.items, copies: notice.copies.filter((copy) => fs.existsSync(copy)), notSaving: copyFirst };
}

/** The user has seen it. Saved, so it isn't said again; but closing a message
 *  is no reason to save over a newer version's file, which then says it again
 *  at the next start. */
export function dismissSettingsLeftOut(): void {
  const seen = notice;
  notice = null;
  if (newerFile) return;
  try {
    writeSettingsFile(getSettings());
  } catch (err) {
    notice = seen;
    throw err;
  }
}

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function writeSettingsFile(settings: GroveBenchSettings): void {
  if (copyFirst) {
    try {
      keepCopy();
    } catch (err) {
      logger.warn('[settings] could not copy settings.json:', err);
      throw new Error("Your settings file has something in it that can't be read, and it couldn't be copied, so nothing was saved over it. Check that there is free disk space, then try again.", { cause: err });
    }
  }
  const saved = notice ? { ...settings, leftOut: notice } : settings;
  writeFileAtomicSync(getSettingsPath(), JSON.stringify(stampSchemaVersion(saved, SETTINGS_SCHEMA_VERSION), null, 2));
  newerFile = false;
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
  notice = null;
  copyFirst = false;
  newerFile = false;
  if (read.kind !== 'ok' || !isRecord(read.value)) {
    cached = { ...DEFAULT_SETTINGS };
    if (read.kind !== 'missing') {
      notice = { items: ['all of them, as the file is damaged'], copies: [] };
      copyBeforeSaving();
    }
    return cached;
  }
  const { settings, migrated, newerThanApp, leftOut: lost } = upgradeSettings(read.value);
  cached = settings;
  // From a save made before the user dismissed it.
  const earlier = noticeSchema.safeParse(read.value.leftOut).data;
  if (lost.length > 0) logger.warn(`[settings] left out of settings.json: ${lost.join('; ')}`);
  if (earlier || lost.length > 0) notice = { items: [...new Set([...(earlier?.items ?? []), ...lost])], copies: earlier?.copies ?? [] };
  newerFile = newerThanApp;
  if (lost.length > 0 || newerThanApp) copyBeforeSaving();
  // Persist the upgraded shape so the migration only runs once. A newer
  // version's file is left as it is until something is changed.
  if (migrated && !newerThanApp) {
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

/** Drop a removed project's own settings, so that one added at the same
 *  folder later doesn't start with them (its permission mode, say). Returns
 *  what is left, or null when it had none. */
export function forgetProjectSettings(repoPath: string): GroveBenchSettings['projectSettings'] | null {
  const settings = getSettings();
  const kept = Object.entries(settings.projectSettings).filter(([p]) => !samePath(p, repoPath));
  if (kept.length === Object.keys(settings.projectSettings).length) return null;
  const rest = Object.fromEntries(kept);
  saveSettings({ ...settings, projectSettings: rest });
  return rest;
}

/** Give a project that moved its own settings back, unless it has some by
 *  now. Returns them all, or null when nothing moved. */
export function moveProjectSettings(from: string, to: string): void {
  const settings = getSettings();
  const { [settingsKey(settings.projectSettings, from)]: moving, ...rest } = settings.projectSettings;
  if (!moving || rest[settingsKey(rest, to)]) return;
  saveSettings({ ...settings, projectSettings: { ...rest, [to]: moving } });
}

/** Test hook: forget the cached settings and any earlier read failure. */
export function resetSettingsCache(): void {
  cached = null;
  readFailed = false;
  notice = null;
  copyFirst = false;
  newerFile = false;
}

export function applyImmediateEffects(win: BrowserWindow | null, settings: GroveBenchSettings): void {
  // Sets prefers-color-scheme, which picks the renderer's palette
  // (globals.css), along with native menus and Preview pages.
  nativeTheme.themeSource = settings.theme;
  setLogLevel(settings.logLevel);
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
