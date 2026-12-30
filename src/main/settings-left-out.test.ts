import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';

const { logger } = vi.hoisted(() => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./logger.js', () => ({ logger }));

import {
  dismissSettingsLeftOut, getSettings, loadSettings, resetSettingsCache, saveSettings, settingsLeftOut, SETTINGS_SCHEMA_VERSION,
} from './settings.js';

let dir: string;
let file: string;

beforeEach(() => {
  vi.clearAllMocks();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-settings-'));
  file = path.join(dir, 'settings.json');
  vi.spyOn(app, 'getPath').mockReturnValue(dir);
  resetSettingsCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetSettingsCache();
  fs.rmSync(dir, { recursive: true, force: true });
});

const write = (settings: object) => {
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION, ...settings }));
  return fs.readFileSync(file, 'utf8');
};
/** The app starts again. */
const relaunch = () => { resetSettingsCache(); return loadSettings(); };

describe('settings.json with entries that can\'t be read', () => {
  it('keeps the good entries of every list', () => {
    const agent = { id: 'kiro', name: 'Kiro', command: 'kiro-cli', args: ['acp'] };
    write({
      toolAllowRules: [{ pattern: 'shell(git status)' }, 'shell(*)', { pattern: 1 }],
      toolDenyRules: [{ pattern: 'shell(rm *)' }, { pattern: 1 }],
      disabledSkills: ['one', 2],
      workingDirectories: ['C:\\a', null],
      acpAgents: [{ name: 'Broken' }, agent, { ...agent, id: 'other', args: ['acp', { a: 1 }] }],
      claudeAccounts: [{ configDir: 'C:\\x' }, { id: 'work', name: 'Work', configDir: 'C:\\w' }],
      enabledAlphaAgents: [{}, 'opencode'],
      plainModel: { provider: 'openai', baseUrl: '', model: 'm', jobs: ['goals', 'newJob'] },
      defaultModels: { 'claude-code': 'opus', 'gemini-cli': 5 },
      adapterDefaults: { 'claude-code': { thinking: 'off', effort: {} }, 'gemini-cli': 'x' },
      backgroundModels: { a: 'b', c: null },
      repoColors: { 'C:\\a': '#fff', 'C:\\b': 3 },
    });
    const s = relaunch();
    expect(s.toolAllowRules).toEqual([{ pattern: 'shell(git status)' }]);
    expect(s.toolDenyRules).toEqual([{ pattern: 'shell(rm *)' }]);
    expect(s.disabledSkills).toEqual(['one']);
    expect(s.workingDirectories).toEqual(['C:\\a']);
    expect(s.acpAgents).toEqual([agent]);
    expect(s.claudeAccounts).toEqual([{ id: 'work', name: 'Work', configDir: 'C:\\w' }]);
    expect(s.enabledAlphaAgents).toEqual(['opencode']);
    expect(s.plainModel).toEqual({ provider: 'openai', baseUrl: '', model: 'm', jobs: ['goals'] });
    expect(s.defaultModels).toEqual({ 'claude-code': 'opus' });
    expect(s.adapterDefaults).toEqual({ 'claude-code': { thinking: 'off' }, 'gemini-cli': {} });
    expect(s.backgroundModels).toEqual({ a: 'b' });
    expect(s.repoColors).toEqual({ 'C:\\a': '#fff' });
    expect(settingsLeftOut()?.items).toEqual(expect.arrayContaining([
      'tool allow rule 2', 'tool deny rule 2, so what it refused no longer is', 'agent 1 (Broken)', 'agent 3 (Kiro)',
      'Claude account 1', 'job for the model API 2', 'default model for gemini-cli',
    ]));
  });

  it('reads a deny rule written as plain text, and says so when one is lost', () => {
    write({ toolDenyRules: ['shell(rm *)', { pattern: 'web(*)' }] });
    expect(relaunch().toolDenyRules).toEqual([{ pattern: 'shell(rm *)' }, { pattern: 'web(*)' }]);
    expect(settingsLeftOut()).toBeNull();

    write({ toolDenyRules: { pattern: 'web(*)' } });
    expect(relaunch().toolDenyRules).toEqual([]);
    expect(settingsLeftOut()?.items).toEqual(['every tool deny rule, so what it refused no longer is']);
  });

  it('copies the file before a save drops anything, and tells the user until they close it', () => {
    const before = write({ theme: 'dark', toolDenyRules: [{ pattern: 'web(*)' }, 7] });
    relaunch();
    const copy = settingsLeftOut()!.copy!;
    expect(fs.readFileSync(copy, 'utf8')).toBe(before);
    expect(fs.readFileSync(file, 'utf8')).toBe(before); // nothing saved yet

    saveSettings({ ...getSettings(), alwaysOnTop: true });
    expect(relaunch().alwaysOnTop).toBe(true);
    // Saved without the bad rule, and not yet seen by the user.
    expect(settingsLeftOut()).toEqual({ items: ['tool deny rule 2, so what it refused no longer is'], copy });

    dismissSettingsLeftOut();
    expect(settingsLeftOut()).toBeNull();
    relaunch();
    expect(settingsLeftOut()).toBeNull();
    expect(getSettings()).toMatchObject({ alwaysOnTop: true, toolDenyRules: [{ pattern: 'web(*)' }] });
    expect(fs.readFileSync(copy, 'utf8')).toBe(before);
  });

  it('is said once for good when closed before anything else is saved', () => {
    write({ disabledSkills: [1] });
    relaunch();
    dismissSettingsLeftOut();
    relaunch();
    expect(settingsLeftOut()).toBeNull();
  });

  it('saves nothing over the file while it can\'t be copied', () => {
    const before = write({ toolDenyRules: [7] });
    const copying = vi.spyOn(fs, 'copyFileSync').mockImplementation(() => { throw new Error('ENOSPC'); });
    relaunch();
    expect(settingsLeftOut()).toMatchObject({ copy: null });
    expect(() => saveSettings({ ...getSettings(), alwaysOnTop: true })).toThrow(/couldn't be copied/);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);

    copying.mockRestore();
    saveSettings({ ...getSettings(), alwaysOnTop: true });
    expect(fs.readFileSync(settingsLeftOut()!.copy!, 'utf8')).toBe(before);
  });

  it('never says or logs a value, which may be a key', () => {
    write({ acpAgents: [{ command: 'x', env: { A_KEY: { v: 'made-up-key' }, B: 'made-up-key' } }, { name: 'Y', env: { K: 'made-up-key' } }] });
    expect(relaunch().acpAgents[0].env).toEqual({ B: 'made-up-key' });
    expect(settingsLeftOut()?.items).toEqual(["an agent's variable A_KEY", 'agent 2 (Y)']);
    expect(JSON.stringify([settingsLeftOut(), ...logger.warn.mock.calls])).not.toContain('made-up-key');
  });

  it('leaves a newer version\'s file as it is, with a copy, until something changes', () => {
    const before = write({ schemaVersion: SETTINGS_SCHEMA_VERSION + 1, theme: 'dark', fromLater: { a: 1 } });
    expect(relaunch().theme).toBe('dark');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    const copies = fs.readdirSync(dir).filter((f) => f.startsWith('settings-copy-'));
    expect(copies.map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))).toEqual([before]);
  });

  it('keeps what a newer version added to an entry', () => {
    write({ acpAgents: [{ id: 'a', name: 'A', command: 'a', args: [], later: true }] });
    relaunch();
    saveSettings(getSettings());
    expect((JSON.parse(fs.readFileSync(file, 'utf8')) as { acpAgents: unknown[] }).acpAgents).toEqual([{ id: 'a', name: 'A', command: 'a', args: [], later: true }]);
  });

  it('says so when the whole file is damaged', () => {
    fs.writeFileSync(file, '{"toolDenyRules": [');
    relaunch();
    expect(settingsLeftOut()).toEqual({ items: ['all of them, as the file is damaged'], copy: `${file}.corrupt` });
  });
});
