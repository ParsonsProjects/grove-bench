import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { store } from './sessions.svelte.js';
import { prerequisitesStore } from './prerequisites.svelte.js';
import type { PrerequisiteStatus } from '../../shared/types.js';

const signedOut: PrerequisiteStatus = {
  git: { available: true, meetsMinimum: true },
  agents: { 'claude-code': { available: true, authenticated: false } },
};
const signedIn: PrerequisiteStatus = {
  git: { available: true, meetsMinimum: true },
  agents: { 'claude-code': { available: true, authenticated: true } },
};

beforeEach(() => {
  store.prerequisites = null;
  vi.clearAllMocks();
  mockGroveBench.getCachedPrerequisites.mockResolvedValue(null);
  mockGroveBench.checkPrerequisites.mockResolvedValue(signedIn);
  mockGroveBench.checkGhPrerequisite.mockResolvedValue({ available: false });
});

describe('prerequisitesStore', () => {
  it('shows the cached result first, then replaces it with a fresh check', async () => {
    mockGroveBench.getCachedPrerequisites.mockResolvedValue(signedOut);
    let resolveCheck!: (s: PrerequisiteStatus) => void;
    mockGroveBench.checkPrerequisites.mockReturnValue(new Promise((r) => { resolveCheck = r; }));

    const done = prerequisitesStore.init();
    await vi.waitFor(() => expect(store.prerequisites?.agents['claude-code'].authenticated).toBe(false));
    expect(prerequisitesStore.checking).toBe(true);

    resolveCheck(signedIn);
    await done;
    expect(store.prerequisites?.agents['claude-code'].authenticated).toBe(true);
    expect(prerequisitesStore.checking).toBe(false);
  });

  it('shares one check between concurrent callers', async () => {
    await Promise.all([prerequisitesStore.refresh(), prerequisitesStore.refresh()]);
    expect(mockGroveBench.checkPrerequisites).toHaveBeenCalledTimes(1);
  });

  it('keeps the last result and stops checking when the check fails', async () => {
    store.prerequisites = signedOut;
    mockGroveBench.checkPrerequisites.mockRejectedValue(new Error('IPC down'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await prerequisitesStore.refresh();

    expect(store.prerequisites).toEqual(signedOut);
    expect(prerequisitesStore.checking).toBe(false);
    consoleError.mockRestore();
  });

  it('keeps the gh status, which the core check does not return', async () => {
    store.prerequisites = { ...signedOut, gh: { available: true, authenticated: true } };
    await prerequisitesStore.refresh();
    expect(store.prerequisites?.gh).toEqual({ available: true, authenticated: true });
  });

  it('applies the status returned after saving a key', async () => {
    await prerequisitesStore.saveApiKey('claude-code', 'sk-test');
    expect(mockGroveBench.setApiKey).toHaveBeenCalledWith('claude-code', 'sk-test');
    expect(store.prerequisites?.agents['claude-code'].apiKey?.saved).toBe(true);
  });

  it('drops a check that started before a key was saved and answers after it', async () => {
    let resolveCheck!: (s: PrerequisiteStatus) => void;
    mockGroveBench.checkPrerequisites.mockReturnValueOnce(new Promise((r) => { resolveCheck = r; }));
    const checking = prerequisitesStore.refresh();

    const withKey = { ...signedOut, agents: { 'claude-code': { available: true, authenticated: false, apiKey: { label: 'Key', helpUrl: '', saved: true, canStore: true } } } };
    mockGroveBench.setApiKey.mockResolvedValueOnce(withKey);
    await prerequisitesStore.saveApiKey('claude-code', 'sk-test');
    // The check read the state before the key: its answer mustn't undo it.
    resolveCheck(signedOut);
    await checking;
    expect(store.prerequisites?.agents['claude-code'].apiKey?.saved).toBe(true);

    // A check started after the key landed is applied as usual.
    mockGroveBench.checkPrerequisites.mockResolvedValueOnce(signedIn);
    await prerequisitesStore.refresh();
    expect(store.prerequisites?.agents['claude-code'].authenticated).toBe(true);
  });

  it('stays checking while a sign-in check runs, even if a core check ends meanwhile', async () => {
    let resolveSignIn!: (s: PrerequisiteStatus) => void;
    mockGroveBench.checkAgentSignIn.mockReturnValueOnce(new Promise((r) => { resolveSignIn = r; }));
    const signInCheck = prerequisitesStore.checkSignIn('gemini');
    await prerequisitesStore.refresh();
    expect(prerequisitesStore.checking).toBe(true);

    resolveSignIn(signedIn);
    await signInCheck;
    expect(prerequisitesStore.checking).toBe(false);
  });

  it('says why a check couldn\'t run, and null when it did', async () => {
    expect(await prerequisitesStore.refresh()).toBeNull();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockGroveBench.checkPrerequisites.mockRejectedValueOnce(new Error("Error invoking remote method 'prerequisites:check': Error: The process host stopped."));
    expect(await prerequisitesStore.refresh()).toBe('The process host stopped.');
    consoleError.mockRestore();
  });

  it('strips the Electron IPC wrapper from save errors', async () => {
    mockGroveBench.setApiKey.mockRejectedValueOnce(
      new Error("Error invoking remote method 'credentials:setApiKey': Error: An API key cannot contain spaces."),
    );
    await expect(prerequisitesStore.saveApiKey('claude-code', 'bad key')).rejects.toThrow(/^An API key cannot contain spaces\.$/);
  });
});
