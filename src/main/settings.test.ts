import { describe, it, expect, vi, beforeEach } from 'vitest';

// vi.hoisted ensures these are available when the factory runs
const { mockReadFileSync, mockWriteFileSync, mockRenameSync } = vi.hoisted(() => ({
  mockReadFileSync: vi.fn(),
  mockWriteFileSync: vi.fn(),
  mockRenameSync: vi.fn(),
}));

vi.mock('node:fs', () => ({
  default: {
    readFileSync: mockReadFileSync,
    writeFileSync: mockWriteFileSync,
    renameSync: mockRenameSync,
    copyFileSync: vi.fn(),
    rmSync: vi.fn(),
  },
}));

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  setLogLevel: vi.fn(),
}));

import { setLogLevel } from './logger.js';
import { loadSettings, saveSettings, getSettings, applyImmediateEffects, windowBackground, upgradeSettings, validateSettings, resetSettingsCache, forgetProjectSettings, SETTINGS_SCHEMA_VERSION } from './settings.js';
import { NIGHT, PAPER } from '../shared/brand.js';
import { nativeTheme, type BrowserWindow } from 'electron';

const enoent = () => Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });

beforeEach(() => {
  vi.clearAllMocks();
  // Reset cached settings by loading fresh with defaults
  resetSettingsCache();
  mockReadFileSync.mockImplementation(() => { throw enoent(); });
  loadSettings();
});

describe('loadSettings', () => {
  it('returns defaults when file does not exist', () => {
    mockReadFileSync.mockImplementation(() => { throw enoent(); });
    const s = loadSettings();
    expect(s.adapterDefaults).toEqual({});
    expect(s.theme).toBe('system');
    expect(s.defaultBaseBranch).toBe(''); // empty = auto-detect
    expect(s.alwaysOnTop).toBe(false);
  });

  it('treats the legacy defaultBaseBranch default of "main" as unset', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ defaultBaseBranch: 'main' }));
    const s = loadSettings();
    expect(s.defaultBaseBranch).toBe('');
  });

  it('keeps a non-legacy defaultBaseBranch override', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ defaultBaseBranch: 'develop' }));
    const s = loadSettings();
    expect(s.defaultBaseBranch).toBe('develop');
  });

  it('merges saved data with defaults so new fields are present', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({
      theme: 'dark',
    }));
    const s = loadSettings();
    expect(s.theme).toBe('dark');
    expect(s.adapterDefaults).toEqual({});
  });

  it('starts with memory auto-save off, and keeps it on for a file that has it on', () => {
    expect(validateSettings({}).memoryAutoSave).toBe(false);
    expect(validateSettings({ memoryAutoSave: true }).memoryAutoSave).toBe(true);
  });

  it('starts with no alpha agents turned on, and drops a malformed list', () => {
    mockReadFileSync.mockImplementation(() => { throw enoent(); });
    expect(loadSettings().enabledAlphaAgents).toEqual([]);
    mockReadFileSync.mockReturnValue(JSON.stringify({ enabledAlphaAgents: ['opencode'] }));
    expect(loadSettings().enabledAlphaAgents).toEqual(['opencode']);
    mockReadFileSync.mockReturnValue(JSON.stringify({ enabledAlphaAgents: 'opencode' }));
    expect(loadSettings().enabledAlphaAgents).toEqual([]);
  });

  it("reads an ACP agent's variables, and keeps the agent without ones it can't read", () => {
    const agent = { id: 'kiro', name: 'Kiro', command: 'kiro-cli', args: ['acp'] };
    mockReadFileSync.mockReturnValue(JSON.stringify({ acpAgents: [{ ...agent, env: { KIRO_API_KEY: 'enc:abc' } }, { ...agent, id: 'b', env: 'x' }, { ...agent, id: 'c' }] }));
    expect(loadSettings().acpAgents).toEqual([{ ...agent, env: { KIRO_API_KEY: 'enc:abc' } }, { ...agent, id: 'b' }, { ...agent, id: 'c' }]);
    // One bad value doesn't take the key with it.
    mockReadFileSync.mockReturnValue(JSON.stringify({ acpAgents: [{ ...agent, env: { KIRO_API_KEY: 'enc:abc', DEBUG: 1, BAD: { a: 1 } } }] }));
    expect(loadSettings().acpAgents[0].env).toEqual({ KIRO_API_KEY: 'enc:abc', DEBUG: '1' });
  });

  it('writes down the id an agent has had from its name, so renaming or removing one moves no thread', () => {
    const agent = (name: string, id = '') => ({ id, name, command: 'codex-acp', args: [] });
    mockReadFileSync.mockReturnValue(JSON.stringify({ acpAgents: [agent('Codex (ACP)'), agent('codex-acp'), agent('Kiro', 'mine')] }));
    const { acpAgents } = loadSettings();
    // The first has had this id; the second had none, as it was skipped.
    expect(acpAgents.map((a) => a.id)).toEqual(['codex-acp', 'codex-acp-2', 'mine']);
    // The first is gone and the second renamed: its id stays.
    saveSettings({ ...getSettings(), acpAgents: [{ ...acpAgents[1], name: 'Other' }] });
    const written = JSON.parse(mockWriteFileSync.mock.calls.at(-1)![1] as string) as { acpAgents: unknown };
    expect(written.acpAgents).toEqual([agent('Other', 'codex-acp-2')]);
  });

  it('starts with no other Claude accounts, fills a missing id or folder, and drops a malformed list', () => {
    mockReadFileSync.mockImplementation(() => { throw enoent(); });
    expect(loadSettings().claudeAccounts).toEqual([]);
    mockReadFileSync.mockReturnValue(JSON.stringify({ claudeAccounts: [{ name: 'Work' }] }));
    expect(loadSettings().claudeAccounts).toEqual([{ id: '', name: 'Work', configDir: '' }]);
    mockReadFileSync.mockReturnValue(JSON.stringify({ claudeAccounts: [{ configDir: 'C:\\x' }] }));
    expect(loadSettings().claudeAccounts).toEqual([]);
  });

  it('handles corrupt JSON gracefully', () => {
    mockReadFileSync.mockReturnValue('not valid json {{{');
    const s = loadSettings();
    expect(s.theme).toBe('system');
  });

  describe('when the file exists but can\'t be read', () => {
    const locked = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });

    it('uses defaults without remembering them, so a later read gets the real file', () => {
      resetSettingsCache(); // as at app start
      mockReadFileSync.mockImplementation(() => { throw locked(); });
      expect(loadSettings().theme).toBe('system');

      mockReadFileSync.mockReset();
      mockReadFileSync.mockReturnValue(JSON.stringify({ theme: 'dark' }));
      expect(getSettings().theme).toBe('dark');
    });

    it('refuses to save over it, even once it reads again', () => {
      resetSettingsCache();
      mockReadFileSync.mockImplementation(() => { throw locked(); });
      const shown = loadSettings();
      mockReadFileSync.mockReset();
      mockReadFileSync.mockReturnValue(JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION, theme: 'dark', toolDenyRules: [{ pattern: 'Bash(rm *)' }] }));
      getSettings();

      expect(() => saveSettings({ ...shown, alwaysOnTop: true })).toThrow(/Restart Grove Bench/);
      expect(mockWriteFileSync).not.toHaveBeenCalled();
    });

    it('keeps the settings it already has', () => {
      mockReadFileSync.mockReturnValue(JSON.stringify({ theme: 'dark' }));
      loadSettings();
      mockReadFileSync.mockImplementation(() => { throw locked(); });
      expect(loadSettings().theme).toBe('dark');
      expect(() => saveSettings({ ...getSettings(), alwaysOnTop: true })).not.toThrow();
    });

    it('rides out a brief lock', () => {
      mockReadFileSync
        .mockImplementationOnce(() => { throw locked(); })
        .mockReturnValue(JSON.stringify({ theme: 'light' }));
      expect(loadSettings().theme).toBe('light');
    });
  });
});

describe('getSettings', () => {
  it('returns cached settings without re-reading file', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ theme: 'light' }));
    loadSettings();
    mockReadFileSync.mockClear();

    const s = getSettings();
    expect(s.theme).toBe('light');
    expect(mockReadFileSync).not.toHaveBeenCalled();
  });
});

describe('saveSettings', () => {
  it('writes a temp file and renames it over settings.json', () => {
    saveSettings({ ...loadSettings(), theme: 'dark' });
    const [tmp, data] = mockWriteFileSync.mock.calls[0];
    expect(tmp).toMatch(/settings\.json\.\d+\.\d+\.\d+\.tmp$/);
    expect(JSON.parse(data as string).theme).toBe('dark');
    expect(mockRenameSync).toHaveBeenCalledWith(tmp, expect.stringMatching(/settings\.json$/));
  });

  it('reports a failed write instead of pretending it saved', () => {
    const before = getSettings();
    mockRenameSync.mockImplementationOnce(() => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); });
    expect(() => saveSettings({ ...before, theme: 'dark' })).toThrow('ENOSPC');
    expect(getSettings().theme).toBe(before.theme);
  });

  it('saves valid settings', () => {
    const s = loadSettings();
    expect(() => saveSettings(s)).not.toThrow();
    expect(mockWriteFileSync).toHaveBeenCalled();
  });
});

describe('applyImmediateEffects', () => {
  it('sets alwaysOnTop on the window', () => {
    const win = { isDestroyed: vi.fn(() => false), setAlwaysOnTop: vi.fn(), setBackgroundColor: vi.fn() } as unknown as BrowserWindow;
    const s = loadSettings();
    s.alwaysOnTop = true;
    applyImmediateEffects(win, s);
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true);
  });

  it('applies the theme to nativeTheme, which sets prefers-color-scheme', () => {
    const win = { isDestroyed: vi.fn(() => false), setAlwaysOnTop: vi.fn(), setBackgroundColor: vi.fn() } as unknown as BrowserWindow;
    nativeTheme.themeSource = 'system';
    const s = loadSettings();
    for (const theme of ['light', 'dark', 'system'] as const) {
      s.theme = theme;
      applyImmediateEffects(win, s);
      expect(nativeTheme.themeSource).toBe(theme);
    }
  });

  it('paints the window behind the page in the theme\'s background', () => {
    const win = { isDestroyed: vi.fn(() => false), setAlwaysOnTop: vi.fn(), setBackgroundColor: vi.fn() } as unknown as BrowserWindow;
    const s = loadSettings();
    // Read-only in Electron's types; a plain field on the mock
    const theme = nativeTheme as { shouldUseDarkColors: boolean };
    theme.shouldUseDarkColors = true;
    applyImmediateEffects(win, s);
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(NIGHT.background);
    theme.shouldUseDarkColors = false;
    applyImmediateEffects(win, s);
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(PAPER.background);
    expect(windowBackground()).toBe(PAPER.background);
  });

  it('has the app log keep what the setting says', () => {
    applyImmediateEffects(null, { ...loadSettings(), logLevel: 'warn' });
    expect(setLogLevel).toHaveBeenLastCalledWith('warn');
  });

  it('applies the theme even without a window', () => {
    nativeTheme.themeSource = 'system';
    const s = loadSettings();
    s.theme = 'light';
    applyImmediateEffects(null, s);
    expect(nativeTheme.themeSource).toBe('light');
  });

  it('handles null window', () => {
    const s = loadSettings();
    expect(() => applyImmediateEffects(null, s)).not.toThrow();
  });

  it('handles destroyed window', () => {
    const win = { isDestroyed: vi.fn(() => true), setAlwaysOnTop: vi.fn() } as unknown as BrowserWindow;
    const s = loadSettings();
    applyImmediateEffects(win, s);
    expect(win.setAlwaysOnTop).not.toHaveBeenCalled();
  });
});

describe('schema versioning', () => {
  it('migrates an unversioned file and stamps the current version on write', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ defaultBaseBranch: 'main', extendedThinking: true, devCommand: 'npm start', theme: 'dark' }));
    const s = loadSettings();
    expect(s.defaultBaseBranch).toBe('');
    expect(s.theme).toBe('dark');
    expect((s as any).extendedThinking).toBeUndefined();
    expect((s as any).devCommand).toBeUndefined();
    // Migrated files are rewritten once so the migration does not rerun
    expect(mockWriteFileSync).toHaveBeenCalledTimes(1);
    const written = JSON.parse(mockWriteFileSync.mock.calls[0][1] as string) as Record<string, unknown>;
    expect(written.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(written.defaultBaseBranch).toBe('');
  });

  it('moves defaultThinkingLevel under the Claude Code adapter defaults (v1 → v2)', () => {
    const { settings } = upgradeSettings({ schemaVersion: 1, defaultThinkingLevel: 'off' });
    expect(settings.adapterDefaults).toEqual({ 'claude-code': { thinking: 'off' } });
    expect((settings as any).defaultThinkingLevel).toBeUndefined();
    // An unversioned file goes through both migrations
    const { settings: fromV0 } = upgradeSettings({ defaultThinkingLevel: 'adaptive', devCommand: 'x' });
    expect(fromV0.adapterDefaults).toEqual({ 'claude-code': { thinking: 'adaptive' } });
    // Nothing saved → empty map, no phantom Claude entry
    expect(upgradeSettings({ schemaVersion: 1 }).settings.adapterDefaults).toEqual({});
  });

  it('renames a saved auto default mode to readSafe (2 → 3)', () => {
    // 'auto' meant Grove's read-only auto-approval before the provider's
    // native auto mode took the name; a v2 file keeps its old behaviour.
    // (6 → 7 then moves the mode under the Claude agent.)
    const modeOf = (raw: Record<string, unknown>) => upgradeSettings(raw).settings.adapterDefaults['claude-code']?.permissionMode;
    const { migrated } = upgradeSettings({ schemaVersion: 2, defaultPermissionMode: 'auto' });
    expect(modeOf({ schemaVersion: 2, defaultPermissionMode: 'auto' })).toBe('readSafe');
    expect(migrated).toBe(true);
    // A v3 'auto' is the native mode and stays as is.
    expect(modeOf({ schemaVersion: 3, defaultPermissionMode: 'auto' })).toBe('auto');
    // Other modes pass through the migration untouched.
    expect(modeOf({ schemaVersion: 2, defaultPermissionMode: 'plan' })).toBe('plan');
  });

  it('carries the idle auto-stop minutes over to idle sleep (7 → 8)', () => {
    const { settings } = upgradeSettings({ schemaVersion: 7, idleAutoStopMinutes: 45 });
    expect(settings.idleSleepMinutes).toBe(45);
    expect(settings).not.toHaveProperty('idleAutoStopMinutes');
    // 0 (off) stays off.
    expect(upgradeSettings({ schemaVersion: 7, idleAutoStopMinutes: 0 }).settings.idleSleepMinutes).toBe(0);
    // Never set: the default applies.
    expect(upgradeSettings({ schemaVersion: 7 }).settings.idleSleepMinutes).toBe(30);
  });

  it('moves the default permission mode under the Claude agent and drops Bypass Permissions (6 → 7)', () => {
    const { settings } = upgradeSettings({
      schemaVersion: 6,
      defaultPermissionMode: 'acceptEdits',
      disableBypassMode: true,
      adapterDefaults: { 'claude-code': { effort: 'high' }, other: { speed: 'fast' } },
    });
    expect(settings.adapterDefaults).toEqual({
      'claude-code': { effort: 'high', permissionMode: 'acceptEdits' },
      other: { speed: 'fast' },
    });
    expect(settings).not.toHaveProperty('defaultPermissionMode');
    expect(settings).not.toHaveProperty('disableBypassMode');
    // 'default' is the agent's own default, so nothing is stored.
    expect(upgradeSettings({ schemaVersion: 6, defaultPermissionMode: 'default' }).settings.adapterDefaults).toEqual({});
    // New conversations never started in Bypass Permissions, so it is dropped.
    expect(upgradeSettings({ schemaVersion: 6, defaultPermissionMode: 'bypassPermissions' }).settings.adapterDefaults).toEqual({});
    expect(upgradeSettings({ schemaVersion: 6 }).settings.adapterDefaults).toEqual({});
  });

  it('turns the global memory model into per-agent background models (5 → 6)', () => {
    const custom = upgradeSettings({ schemaVersion: 5, memoryModel: 'claude-sonnet-4-6' }).settings;
    expect(custom.backgroundModels).toEqual({ 'claude-code': 'claude-sonnet-4-6' });
    expect(custom).not.toHaveProperty('memoryModel');
    // The old shipped default and "provider default" both mean: use the agent's own default.
    expect(upgradeSettings({ schemaVersion: 5, memoryModel: 'claude-haiku-4-5' }).settings.backgroundModels).toEqual({});
    expect(upgradeSettings({ schemaVersion: 5, memoryModel: '' }).settings.backgroundModels).toEqual({});
  });

  it('moves a saved default model under the Claude agent (4 → 5)', () => {
    const { settings } = upgradeSettings({ schemaVersion: 4, defaultModel: 'claude-sonnet-4-6' });
    expect(settings.defaultModels).toEqual({ 'claude-code': 'claude-sonnet-4-6' });
    expect(settings).not.toHaveProperty('defaultModel');
    expect(upgradeSettings({ schemaVersion: 4, defaultModel: '' }).settings.defaultModels).toEqual({});
    expect(upgradeSettings({ schemaVersion: 4 }).settings.defaultModels).toEqual({});
  });

  it('drops a saved Claude thinking budget, keeping Off/adaptive and other controls (3 → 4)', () => {
    const { settings } = upgradeSettings({
      schemaVersion: 3,
      adapterDefaults: { 'claude-code': { thinking: 'low', speed: 'fast' }, other: { thinking: 'low' } },
    });
    expect(settings.adapterDefaults).toEqual({ 'claude-code': { speed: 'fast' }, other: { thinking: 'low' } });
    for (const kept of ['off', 'adaptive']) {
      const { settings: s } = upgradeSettings({ schemaVersion: 3, adapterDefaults: { 'claude-code': { thinking: kept } } });
      expect(s.adapterDefaults).toEqual({ 'claude-code': { thinking: kept } });
    }
    // The v1 → v2 path lands a budget in the same place, so it is dropped too.
    expect(upgradeSettings({ schemaVersion: 1, defaultThinkingLevel: 'medium' }).settings.adapterDefaults).toEqual({ 'claude-code': {} });
  });

  it('does not rewrite or re-migrate a current-version file', () => {
    mockReadFileSync.mockReturnValue(JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION, defaultBaseBranch: 'main' }));
    const s = loadSettings();
    // 'main' is an explicit override once the file is versioned
    expect(s.defaultBaseBranch).toBe('main');
    expect(mockWriteFileSync).not.toHaveBeenCalled();
  });

  it('keeps known fields from a file newer than the app', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { settings, migrated } = upgradeSettings({ schemaVersion: SETTINGS_SCHEMA_VERSION + 5, theme: 'light', futureField: 1 });
    expect(settings.theme).toBe('light');
    expect((settings as any).futureField).toBeUndefined();
    expect(migrated).toBe(true);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('saveSettings stamps the schema version', () => {
    saveSettings(loadSettings());
    const written = JSON.parse(mockWriteFileSync.mock.calls.at(-1)![1] as string) as Record<string, unknown>;
    expect(Object.keys(written)[0]).toBe('schemaVersion');
    expect(written.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
  });
});

describe('validateSettings', () => {
  it('stores the compaction timeout as compaction will use it', () => {
    const timeout = (v: unknown) => validateSettings({ memoryCompactTimeoutSeconds: v }).memoryCompactTimeoutSeconds;
    expect(timeout(5)).toBe(30);
    expect(timeout(45)).toBe(45);
    expect(timeout(45.5)).toBe(46);
    expect(timeout(3_000_000)).toBe(3600);
    expect(timeout(0)).toBe(300);
    expect(timeout(-1)).toBe(300);
    expect(timeout('soon')).toBe(300);
  });

  it('stores the worktree folder trimmed, and empty (the data folder) when missing or not text', () => {
    const folder = (v: unknown) => validateSettings({ worktreeFolder: v }).worktreeFolder;
    expect(folder('  D:\\wt  ')).toBe('D:\\wt');
    expect(folder(undefined)).toBe('');
    expect(folder(42)).toBe('');
  });

  it('falls back per field on invalid values instead of discarding the file', () => {
    const s = validateSettings({
      theme: 'neon',
      adapterDefaults: 'ultra',
      idleSleepMinutes: 'soon',
      toolAllowRules: [{ pattern: 'Bash(*)' }],
      toolDenyRules: 'nope',
      repoColors: { '/repo': '#fff' },
      notifyOnPermission: 'yes',
      defaultActivityView: 'everything',
    });
    expect(s.theme).toBe('system');
    expect(s.defaultActivityView).toBe('summary');
    expect(s.adapterDefaults).toEqual({});
    expect(s.idleSleepMinutes).toBe(30);
    expect(s.toolAllowRules).toEqual([{ pattern: 'Bash(*)' }]);
    expect(s.toolDenyRules).toEqual([]);
    expect(s.repoColors).toEqual({ '/repo': '#fff' });
    expect(s.notifyOnPermission).toBe(true);
  });

  it('drops unknown keys and fills in missing ones', () => {
    const s = validateSettings({ bogus: 1 });
    expect((s as any).bogus).toBeUndefined();
    expect(s.crashReportsEnabled).toBe(false);
    expect(s.notifyTaskbarBadge).toBe(true);
    expect(s.defaultActivityView).toBe('summary');
  });

  it('starts with the plan usage alert at 80% and every limit off', () => {
    const s = validateSettings({});
    expect(s.planUsageAlertPercent).toBe(80);
    expect(s.notifyOnPlanUsage).toBe(true);
    expect(s.threadSpendLimitUsd).toBe(0);
    expect(s.dailySpendLimitUsd).toBe(0);
    expect(s.turnToolCallLimit).toBe(0);
    expect(s.turnMinutesLimit).toBe(0);
  });

  it('keeps valid limits and drops ones out of range', () => {
    const kept = validateSettings({ planUsageAlertPercent: 90, threadSpendLimitUsd: 2.5, dailySpendLimitUsd: 20, turnToolCallLimit: 150, turnMinutesLimit: 45 });
    expect(kept).toMatchObject({ planUsageAlertPercent: 90, threadSpendLimitUsd: 2.5, dailySpendLimitUsd: 20, turnToolCallLimit: 150, turnMinutesLimit: 45 });
    const dropped = validateSettings({ planUsageAlertPercent: 150, threadSpendLimitUsd: -1, dailySpendLimitUsd: 'lots', turnToolCallLimit: 2.5, turnMinutesLimit: Infinity });
    expect(dropped).toMatchObject({ planUsageAlertPercent: 80, threadSpendLimitUsd: 0, dailySpendLimitUsd: 0, turnToolCallLimit: 0, turnMinutesLimit: 0 });
  });

  it('shows thinking summaries unless turned off', () => {
    expect(validateSettings({}).showThinkingSummaries).toBe(true);
    expect(validateSettings({ showThinkingSummaries: false }).showThinkingSummaries).toBe(false);
    expect(validateSettings({ showThinkingSummaries: 'no' }).showThinkingSummaries).toBe(true);
  });

  it('keeps a valid defaultActivityView', () => {
    expect(validateSettings({ defaultActivityView: 'focus' }).defaultActivityView).toBe('focus');
  });

  it('returns defaults for non-object input', () => {
    expect(validateSettings(null).theme).toBe('system');
    expect(validateSettings('x').analyticsEnabled).toBe(false);
  });

  it('saveSettings normalizes what it caches', () => {
    saveSettings({ ...loadSettings(), theme: 'bogus' as any });
    expect(getSettings().theme).toBe('system');
  });
});

describe("a project's own settings", () => {
  it('are kept with what a newer version added, and one that is damaged is left out alone and named', () => {
    const good = { baseBranch: 'dev', permissionModes: { 'claude-code': 'plan' }, copyFiles: [], setupCommand: 'npm ci', later: 1 };
    const { settings, leftOut } = upgradeSettings({ schemaVersion: SETTINGS_SCHEMA_VERSION, projectSettings: { '/a': good, '/b': { copyFiles: '.env' } } });
    expect(settings.projectSettings).toEqual({ '/a': good });
    expect(leftOut).toEqual(['settings of the project /b']);
  });

  it('go with a removed project', () => {
    saveSettings({ ...getSettings(), projectSettings: { '/a': { baseBranch: 'dev' }, '/b': { baseBranch: 'main' } } });
    expect(forgetProjectSettings('/a')).toEqual({ '/b': { baseBranch: 'main' } });
    expect(getSettings().projectSettings).toEqual({ '/b': { baseBranch: 'main' } });
    expect(forgetProjectSettings('/a')).toBeNull();
  });

  it('go with it however its folder was spelled when they were saved', () => {
    saveSettings({ ...getSettings(), projectSettings: { 'c:\\code\\a': { baseBranch: 'dev' }, 'C:\\code\\b': {} } });
    expect(forgetProjectSettings('C:\\Code\\a')).toEqual({ 'C:\\code\\b': {} });
  });
});
