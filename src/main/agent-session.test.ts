import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AdapterEvent, AgentAdapter, AgentQueryHandle, AdapterConfig, PermissionResponse } from './adapters/types.js';
import { SETUP_QUIT, type ManagedSession } from './session-types.js';
import type { PermissionMode } from '../shared/types.js';
import { IPC, PERMISSION_TIMEOUT_MINUTES, type AgentEvent, type AgentSystemInfo, type McpServerInfo } from '../shared/types.js';
import { TRANSIENT_EVENT_TYPES } from '../shared/live-events.js';
import * as fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { getCavemanPrompt } from './caveman.js';
import { perfSteps } from './perf-steps.js';
import { worktreeManager } from './worktree-manager.js';
import { openCutOff } from '../shared/cut-off.js';
import { STREAM_FLUSH_MS } from './session-stream.js';
import { turnElapsedMs } from './session-limits.js';

// ─── Mock infrastructure ───

// Mock electron
vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  app: { getPath: () => '/fake/userData', quit: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}));

// Mock node:fs
const files = vi.hoisted(() => ({
  promises: {
    /** An event log being appended to. */
    open: vi.fn(async () => ({ stat: async () => ({ size: 0 }), appendFile: async () => {}, close: async () => {} })),
    writeFile: vi.fn(async () => {}),
    rename: vi.fn(async () => {}),
    rm: vi.fn(async () => {}),
  },
}));
vi.mock('node:fs', () => ({
  ...files,
  default: {
    ...files,
    readFileSync: vi.fn(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }),
    statSync: vi.fn(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }),
    existsSync: vi.fn(() => false),
    writeFileSync: vi.fn(),
    appendFileSync: vi.fn(),
    mkdirSync: vi.fn(),
  },
  existsSync: vi.fn(() => false),
  readFileSync: vi.fn(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }),
  statSync: vi.fn(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

/** What the usage ledger was given, kept in memory instead of on disk. */
const usageLedger = vi.hoisted(() => ({ records: [] as unknown[], settled: vi.fn(() => Promise.resolve()) }));
vi.mock('./usage-ledger.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./usage-ledger.js')>();
  return {
    ...real,
    UsageLedger: class {
      record(r: unknown) { usageLedger.records.push(r); }
      read() { return Promise.resolve({ records: usageLedger.records, backfilling: false }); }
      settled() { return usageLedger.settled(); }
    },
  };
});

// Mock dependencies
vi.mock('./logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), close: vi.fn() },
}));
vi.mock('./worktree-manager.js', () => ({
  worktreeManager: {
    isInWorktreeFolder: vi.fn(async (dir: string) => dir.includes('grove-worktrees')),
    saveProviderSessionId: vi.fn().mockResolvedValue(undefined),
    saveRewoundSession: vi.fn().mockResolvedValue(undefined),
    updateLastActive: vi.fn().mockResolvedValue(undefined),
    getProviderSessionId: vi.fn().mockResolvedValue(undefined),
    saveModel: vi.fn().mockResolvedValue(undefined),
    savePermissionMode: vi.fn().mockResolvedValue(undefined),
    getModel: vi.fn().mockResolvedValue(undefined),
    getAdapterType: vi.fn().mockResolvedValue(undefined),
    getAgentAndModel: vi.fn().mockResolvedValue({}),
    saveAdapterType: vi.fn().mockResolvedValue(undefined),
    saveThreadLimits: vi.fn().mockResolvedValue(undefined),
    getThreadLimits: vi.fn().mockResolvedValue(undefined),
    saveContextUsage: vi.fn().mockResolvedValue(undefined),
    getContextUsage: vi.fn().mockResolvedValue(undefined),
    saveToldConventions: vi.fn().mockResolvedValue(undefined),
    getToldConventions: vi.fn().mockResolvedValue(undefined),
    saveLinkNote: vi.fn().mockResolvedValue(undefined),
    getLinkNote: vi.fn().mockResolvedValue(undefined),
    saveRefusedProjects: vi.fn().mockResolvedValue(undefined),
    getRefusedProjects: vi.fn().mockResolvedValue([]),
    saveSettingUp: vi.fn().mockResolvedValue(undefined),
    getSettingUp: vi.fn().mockResolvedValue([]),
    writeAgentSettings: vi.fn().mockResolvedValue(undefined),
    list: vi.fn().mockResolvedValue([]),
    getWorktreeOrManifest: vi.fn().mockResolvedValue(undefined),
    threadLabels: vi.fn().mockResolvedValue(new Map()),
  },
}));
/** The agent host killing a mock agent's process tree (killProcessTree). */
const agentTree = vi.hoisted(() => ({
  kill: vi.fn(async (_pid: number) => {}),
}));
vi.mock('./settings.js', () => ({
  getSettings: vi.fn(() => ({
    defaultSystemPromptAppend: null,
    toolAllowRules: [],
    toolDenyRules: [], workingDirectories: [],
    cavemanMode: 'off',
  })),
  loadSettings: vi.fn(() => ({ alwaysOnTop: false, theme: 'system' })),
}));
vi.mock('./memory.js', () => ({
  getMemoryForSystemPrompt: vi.fn(() => ''),
  ensureRepoMemory: vi.fn(),
  listMemoryFiles: vi.fn(() => []),
  memoryPathKey: vi.fn((p: string) => p.replace(/\\/g, '/').toLowerCase()),
  checkMemoryPath: vi.fn(),
  readMemoryFile: vi.fn(() => null),
  writeMemoryFile: vi.fn(),
  conventionsDigest: vi.fn(() => ''),
  conventionsNote: vi.fn(() => ''),
}));
vi.mock('./memory-compact.js', () => ({
  expireSessionNotes: vi.fn(() => []),
}));
vi.mock('./memory-autosave.js', () => ({
  memoryFilesTouched: vi.fn(() => []),
  triggerAutoSave: vi.fn(),
  triggerTurnAutoSave: vi.fn().mockResolvedValue(undefined),
  cancelAutoSave: vi.fn(),
  saveAfterSwitch: vi.fn(),
  deleteEmptyNotes: vi.fn(),
}));

vi.mock('./git.js', () => ({
  getGitIdentity: vi.fn().mockResolvedValue({ name: 'Test User', email: 'test@example.com' }),
  isGitRepo: vi.fn().mockResolvedValue(true),
}));

/** What the next opened threads' checkpoints say of a restore the app quit during. */
const leftRestore = vi.hoisted(() => ({ value: null as { copy: string; at: number } | null }));
vi.mock('./checkpoints.js', () => {
  class MockCheckpointManager {
    static instances: MockCheckpointManager[] = [];
    constructor() { MockCheckpointManager.instances.push(this); }
    capture = vi.fn().mockResolvedValue(true);
    captureBaseline = vi.fn().mockResolvedValue(true);
    restore = vi.fn().mockResolvedValue('kept-copy');
    checkRestore = vi.fn().mockResolvedValue(undefined);
    restoreKept = vi.fn().mockResolvedValue('kept-copy-2');
    restoreNoted = vi.fn().mockResolvedValue(undefined);
    unfinishedRestore = vi.fn(async () => leftRestore.value);
    pruneAfter = vi.fn().mockResolvedValue(undefined);
    resume = vi.fn().mockResolvedValue(undefined);
    cleanup = vi.fn().mockResolvedValue(undefined);
    markCleared = vi.fn().mockResolvedValue(undefined);
    list = vi.fn().mockResolvedValue([]);
    diff = vi.fn().mockResolvedValue('');
  }
  return { CheckpointManager: MockCheckpointManager, someOf: (files: readonly string[]) => files.join(', ') };
});

// Mock the adapter registry with a controllable mock adapter
let mockAdapter: MockAdapter;

/** Other agents a test registers alongside the mock adapter. */
let extraAdapters: Record<string, AgentAdapter> = {};
vi.mock('./adapters/index.js', () => ({
  adapterRegistry: {
    get: (id: string) => id === 'mock' ? mockAdapter : extraAdapters[id],
    getDefault: () => mockAdapter,
    list: () => [mockAdapter, ...Object.values(extraAdapters)],
    register: vi.fn(),
  },
}));
vi.mock('./skill-suggestions.js', () => ({
  analyzeRepo: vi.fn(async () => [{ id: 'analyzed' }]),
  getCachedSuggestions: vi.fn(() => [{ id: 'cached' }]),
}));

// Images and files are saved by content hash in real use; here each gets a fixed name.
const attachments = vi.hoisted(() => ({
  saveImages: vi.fn(async (_id: string, images: { name?: string }[]) =>
    images.map((img, i) => ({ file: `img${i}.png`, ...(img.name ? { name: img.name } : {}) }))),
  saveFiles: vi.fn(async (id: string, files: { name: string; mediaType: string; data: string }[]) =>
    files.map((f, i) => ({
      stored: { file: `file${i}`, name: f.name, mediaType: f.mediaType, size: 3 },
      path: `/attachments/${id}/file${i}`,
      data: f.data,
    }))),
  attachmentsFolder: vi.fn((id: string) => `/attachments/${id}`),
  imagePath: vi.fn((id: string, file: string) => ({ path: `/attachments/${id}/${file}`, mediaType: 'image/png' })),
  removeAttachments: vi.fn(async () => {}),
  pruneAttachments: vi.fn(async () => {}),
  storeToolImages: vi.fn(async (_id: string, event: any) => {
    const { imageData, ...rest } = event;
    return { ...rest, images: imageData.map((_: unknown, i: number) => ({ file: `tool${i}.png` })) };
  }),
  storeMadeFiles: vi.fn(async (_id: string, found: { path: string; kind: string; size: number }[]) =>
    found.map(({ path, kind, size }) => ({ path, kind, size }))),
}));
vi.mock('./attachments.js', () => attachments);

// The worktree watch for the files a turn makes: each test sets what a turn finds.
const turnFiles = vi.hoisted(() => ({
  found: [] as { path: string; absPath: string; kind: string; size: number }[],
  incomplete: false,
  instances: [] as { root: string; closed: boolean; toList: boolean; finished: boolean; edited: string[] }[],
  /** When set, listing a turn's files waits on it (a slow disk). */
  listing: null as Promise<void> | null,
  /** When set, a watch stopping waits on it (the watcher thread busy). */
  stopping: null as Promise<void> | null,
}));
vi.mock('./turn-files.js', () => ({
  TurnFiles: class {
    closed = false;
    /** What the first stop said: later ones change nothing. */
    toList = false;
    finished = false;
    edited: string[] = [];
    constructor(public root: string) { turnFiles.instances.push(this); }
    noteEdited(p: string) { this.edited.push(p); }
    close(list = false) {
      if (!this.closed) this.toList = list;
      this.closed = true;
      return turnFiles.stopping ?? Promise.resolve();
    }
    async finish() {
      this.finished = true;
      await this.close();
      await turnFiles.listing;
      return { files: turnFiles.found, more: 0, incomplete: turnFiles.incomplete };
    }
  },
}));
vi.mock('./credentials.js', () => ({ markApiKeyRejected: vi.fn(), apiKeyVersion: vi.fn(() => 0) }));
// The disk is a stand-in here, so app state can't be saved.
vi.mock('./app-state.js', async (importOriginal) => {
  const saved: Record<string, Record<string, 'use' | 'without'>> = {};
  return {
    ...(await importOriginal<object>()),
    loadProjectTrust: (key: string) => saved[key] ?? {},
    saveProjectTrust: (key: string, answers: Record<string, 'use' | 'without'>) => { if (!('unsaved' in answers)) saved[key] = { ...saved[key], ...answers }; },
    forgetProjectTrust: (key: string, ids: string[]) => { for (const id of ids) delete saved[key]?.[id]; },
  };
});

// ─── Mock Adapter ───

const linkProject = vi.hoisted(() => ({ others: null as string[] | null, make: vi.fn(), stop: vi.fn(async (_id: string) => {}), close: vi.fn(async (_id: string) => {}), underway: [] as { threadId: string; project: string }[], stopAll: vi.fn(async (): Promise<unknown[]> => []) }));
vi.mock('./link-project.js', () => ({
  folderKey: (p: string) => path.resolve(p),
  otherGitProjects: async () => linkProject.others,
  linkProject: linkProject.make,
  isLinking: () => false,
  stopLinking: linkProject.stop,
  closeLinking: linkProject.close,
  linksUnderway: () => linkProject.underway,
  stopAllLinking: linkProject.stopAll,
}));

interface MockQueryControl {
  emitEvent: (event: AdapterEvent) => void;
  finish: () => void;
  error: (err: Error) => void;
  permissionHandler: ((req: any, signal?: AbortSignal) => Promise<PermissionResponse>) | null;
}

class MockAdapter implements AgentAdapter {
  readonly id = 'mock';
  readonly displayName = 'Mock Agent';
  readonly authErrorMessage = 'Auth failed. Please configure mock credentials.';
  readonly capabilities = {
    permissions: true,
    permissionModes: true,
    resume: true,
    rewind: true,
    modelSwitching: true,
    thinking: true,
    usage: true,
    plugins: false,
    imageAttachments: true,
    structuredOutput: false,
    sandbox: true,
  };

  control: MockQueryControl | null = null;
  startCallCount = 0;
  /** The session its handles report. */
  sessionId = 'mock-session-id';
  lastConfig: AdapterConfig | null = null;
  /** One-shot gate: when set, the next start() blocks on it (used to simulate
   *  a stop arriving while a query is still starting up). */
  startGate: Promise<void> | null = null;
  /** PID the query handle reports for its agent process. */
  pid: number | undefined = undefined;
  /** The handle the last start() returned. */
  lastHandle: AgentQueryHandle | null = null;
  /** Every handle start() has returned, to check none is left running. */
  handles: AgentQueryHandle[] = [];
  /** When set, each handle lists the agent's MCP servers with it. */
  mcpServers: (() => Promise<McpServerInfo[]>) | null = null;
  /** When set, each handle lists the agent's slash commands with it. */
  slashCommands: ((lastReported: readonly string[]) => Promise<string[]>) | null = null;

  getModels() { return [{ id: 'mock-model', label: 'Mock' }, { id: 'mock-lite', label: 'Mock Lite' }]; }
  /** Two universal controls plus one ('speed') that only the full model offers,
   *  so tests can cover per-model reconciliation. */
  getControls(model?: string | null) {
    // Like Claude's Haiku, the lite model does not offer native auto mode.
    const modeOptions = [
      { value: 'default', label: 'Ask' }, { value: 'plan', label: 'Plan' }, { value: 'acceptEdits', label: 'Edit' },
      { value: 'auto', label: 'Auto' }, { value: 'readSafe', label: 'Read-safe', group: 'Grove Bench' },
    ].filter((o) => o.value !== 'auto' || model !== 'mock-lite');
    const controls = [
      { id: 'permissionMode', label: 'Mode', default: 'default', options: modeOptions },
      { id: 'thinking', label: 'Thinking', default: 'high', options: [
        { value: 'off', label: 'Off' }, { value: 'low', label: 'Low' }, { value: 'high', label: 'High' },
      ] },
    ];
    if (model !== 'mock-lite') {
      controls.push({ id: 'speed', label: 'Speed', default: 'standard', options: [
        { value: 'standard', label: 'Standard' }, { value: 'fast', label: 'Fast' },
      ] });
    }
    return controls;
  }
  async checkPrerequisites() { return { available: true }; }

  async start(config: AdapterConfig): Promise<AgentQueryHandle> {
    this.startCallCount++;
    if (this.startGate) { const gate = this.startGate; this.startGate = null; await gate; }
    this.lastConfig = config;

    let resolveIter: (() => void) | null = null;
    let rejectIter: ((err: Error) => void) | null = null;
    const eventQueue: AdapterEvent[] = [];
    let done = false;
    let waitForEvent: Promise<void> | null = null;

    const control: MockQueryControl = {
      emitEvent: (event: AdapterEvent) => {
        eventQueue.push(event);
        resolveIter?.();
      },
      finish: () => {
        done = true;
        resolveIter?.();
      },
      error: (err: Error) => {
        rejectIter?.(err);
      },
      permissionHandler: config.onPermissionRequest,
    };
    this.control = control;

    async function* eventGenerator(): AsyncGenerator<AdapterEvent> {
      while (true) {
        if (eventQueue.length > 0) {
          yield eventQueue.shift()!;
        } else if (done) {
          return;
        } else {
          waitForEvent = new Promise<void>((resolve, reject) => {
            resolveIter = resolve;
            rejectIter = reject;
          });
          await waitForEvent;
        }
      }
    }

    const { sessionId } = this;
    const abortController = new AbortController();

    const handle: AgentQueryHandle = {
      events: eventGenerator(),
      sendMessage: vi.fn(),
      // Taken only when capabilities.steering is set (steerMessage).
      steer: vi.fn(),
      abort: vi.fn(() => {
        abortController.abort();
        done = true;
        resolveIter?.();
      }),
      interrupt: vi.fn(async () => {
        // Interrupt keeps the process alive — the event stream stays open and
        // the handle remains valid for follow-up messages.
      }),
      stopTask: vi.fn(async (_taskId: string) => {}),
      close: vi.fn(() => {
        done = true;
        resolveIter?.();
      }),
      getSessionId: () => sessionId,
      processId: () => this.pid,
      killProcessTree: async () => {
        if (this.pid === undefined) return undefined;
        await agentTree.kill(this.pid);
        return this.pid;
      },
      processExe: () => 'claude.exe',
      closeInput: vi.fn(),
      setModel: vi.fn(),
      setPermissionMode: vi.fn(),
      setControl: vi.fn(),
      getUsage: vi.fn(async () => ({ available: true, plan: 'max', windows: [{ id: 'five_hour', label: '5-hour', utilization: 0.4 }], fetchedAt: 1 })),
    };
    if (this.mcpServers) handle.listMcpServers = vi.fn(this.mcpServers);
    if (this.slashCommands) handle.listSlashCommands = vi.fn(this.slashCommands);
    this.lastHandle = handle;
    this.handles.push(handle);
    return handle;
  }
}

// ─── Helpers ───

function makeMockWindow() {
  const send = vi.fn();
  return {
    isDestroyed: () => false,
    webContents: { send },
    _send: send,
  } as any;
}

// ─── Tests ───

// Import the module under test AFTER mocks are set up
const { sessionManager } = await import('./agent-session.js');
const { missingSkillWarning } = await import('./session-skills.js');
// destroySession's wait for Windows to release file handles: no real files here.
sessionManager.handleReleaseMs = 0;
const { sanitizeElicitationResponse } = await import('./session-permissions.js');
const { READ_SAFE_SANDBOX_WARNING, READ_SAFE_NO_SANDBOX_WARNING } = await import('./session-config.js');
const settingsMock = await import('./settings.js') as unknown as { getSettings: ReturnType<typeof vi.fn> };
const { getGitIdentity, isGitRepo } = await import('./git.js');
const { CheckpointManager } = await import('./checkpoints.js') as unknown as { CheckpointManager: { instances: unknown[] } };
const { logger } = await import('./logger.js');
const { apiKeyVersion, markApiKeyRejected } = await import('./credentials.js');
const { PromptUnsentError, ResumeNotFoundError } = await import('./adapters/types.js');

beforeEach(() => {
  mockAdapter = new MockAdapter();
  extraAdapters = {};
  vi.clearAllMocks();
  turnFiles.found = [];
  turnFiles.incomplete = false;
  turnFiles.instances = [];
  turnFiles.listing = null;
  turnFiles.stopping = null;
});

describe('AgentSessionManager.createSession()', () => {
  it('creates a session and starts the adapter', async () => {
    const win = makeMockWindow();
    const result = await sessionManager.createSession({
      id: 'test-1',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    expect(result.id).toBe('test-1');
    expect(result.branch).toBe('main');
    expect(result.status).toBe('starting');
    expect(result.agentType).toBe('mock');
    // runQuery is fire-and-forget — wait for adapter.start() to be called
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));

    // Clean up
    await sessionManager.destroySession('test-1');
  });

  it('throws for unknown adapter type', async () => {
    const win = makeMockWindow();
    await expect(sessionManager.createSession({
      id: 'test-bad',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'nonexistent',
    })).rejects.toThrow(/an agent that has been removed \(nonexistent\)\. Add it again/);
  });

  it('passes permission mode and system prompt to adapter config', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-config',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      permissionMode: 'plan',
    });

    // runQuery is fire-and-forget — wait for adapter.start() to be called
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.permissionMode).toBe('plan');
    expect(mockAdapter.lastConfig?.appendSystemPrompt).toBeTruthy();

    await sessionManager.destroySession('test-config');
  });

  it("updates a worktree's agent settings before starting, but not a direct thread's folder", async () => {
    const order: string[] = [];
    const updateWorktreeSettings = vi.fn(async (wtPath: string) => { order.push(`update ${wtPath}`); });
    Object.assign(mockAdapter, { updateWorktreeSettings });
    const start = mockAdapter.start.bind(mockAdapter);
    mockAdapter.start = async (config) => { order.push(`start ${config.cwd}`); return start(config); };

    await sessionManager.createSession({
      id: 'test-wt-settings', branch: 'main', cwd: '/repo-wt', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
    expect(order).toEqual(['update /repo-wt', 'start /repo-wt']);

    await sessionManager.createSession({
      id: 'test-direct-settings', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    expect(updateWorktreeSettings).toHaveBeenCalledTimes(1);

    await sessionManager.destroySession('test-wt-settings');
    await sessionManager.destroySession('test-direct-settings');
  });

  it("starts even when the worktree's agent settings can't be updated", async () => {
    Object.assign(mockAdapter, { updateWorktreeSettings: vi.fn().mockRejectedValue(new Error("isn't valid JSON")) });

    await sessionManager.createSession({
      id: 'test-wt-settings-fail', branch: 'main', cwd: '/repo-wt', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));

    await sessionManager.destroySession('test-wt-settings-fail');
  });
});

describe('AgentSessionManager in a folder without git', () => {
  it('skips checkpoints and the identity check, and says files can\'t be restored', async () => {
    vi.mocked(getGitIdentity).mockClear();
    const before = CheckpointManager.instances.length;

    await sessionManager.createSession({
      id: 'test-folder', branch: '', cwd: '/notes', repoPath: '/notes', window: makeMockWindow(), adapterType: 'mock', noGit: true,
    });
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());

    expect(CheckpointManager.instances.length).toBe(before);
    expect(getGitIdentity).not.toHaveBeenCalled();
    expect(sessionManager.getEventHistory('test-folder').some((e) => e.type === 'git_identity_missing')).toBe(false);
    await expect(sessionManager.rewindFiles('test-folder', 'u1', { filesOnly: true }))
      .rejects.toThrow(/isn't a git repository/);

    await sessionManager.destroySession('test-folder');
  });

  it('sends messages without a "checkpoint could not be captured" error', async () => {
    await sessionManager.createSession({
      id: 'test-folder-send', branch: '', cwd: '/notes', repoPath: '/notes', window: makeMockWindow(), adapterType: 'mock', noGit: true,
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    const session = sessionManager.getSession('test-folder-send')!;

    expect(await sessionManager.sendMessage('test-folder-send', 'Tidy my notes')).toBe(true);
    expect(session.queryHandle!.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Tidy my notes' }));
    expect(session.eventHistory.filter((e) => e.type === 'error')).toHaveLength(0);

    await sessionManager.destroySession('test-folder-send');
  });

  it('keeps checkpoints for a git conversation even if git is briefly unavailable', async () => {
    vi.mocked(isGitRepo).mockResolvedValue(false);
    const before = CheckpointManager.instances.length;
    await sessionManager.createSession({
      id: 'test-git-flaky', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    expect(CheckpointManager.instances.length).toBe(before + 1);
    vi.mocked(isGitRepo).mockResolvedValue(true);
    await sessionManager.destroySession('test-git-flaky');
  });
});

describe('AgentSessionManager git identity env', () => {
  const start = (id: string) => sessionManager.createSession({
    id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
  });
  const identityNotices = (id: string) =>
    sessionManager.getEventHistory(id).filter((e) => e.type === 'git_identity_missing').length;

  afterEach(() => {
    // Drop any unused once-values and restore the module-level default.
    vi.mocked(getGitIdentity).mockReset().mockResolvedValue({ name: 'Test User', email: 'test@example.com' });
  });

  it('forces the configured identity on agent commits', async () => {
    await start('test-identity');
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.extraEnv).toMatchObject({
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    });
    expect(identityNotices('test-identity')).toBe(0);
    await sessionManager.destroySession('test-identity');
  });

  it('leaves the identity vars unset when git has no identity', async () => {
    vi.mocked(getGitIdentity).mockResolvedValueOnce(null);
    await start('test-no-identity');
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    const env = mockAdapter.lastConfig?.extraEnv ?? {};
    for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
      expect(env).not.toHaveProperty(key);
    }
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('user.name/user.email not set'));
    expect(identityNotices('test-no-identity')).toBe(1);
    await sessionManager.destroySession('test-no-identity');
  });

  it('tells the user once per conversation, not on every query restart', async () => {
    vi.mocked(getGitIdentity).mockResolvedValue(null);
    await start('test-identity-once');
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    await sessionManager.stopQuery('test-identity-once');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));

    expect(getGitIdentity).toHaveBeenCalledTimes(2);
    expect(identityNotices('test-identity-once')).toBe(1);
    await sessionManager.destroySession('test-identity-once');
  });
});

describe('Read-safe mode sandbox enforcement', () => {
  it('passes a hardened sandbox config when the session starts in read-safe mode', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-auto-sandbox',
      branch: 'main',
      cwd: '/repo-wt',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      permissionMode: 'readSafe',
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    const sandbox = mockAdapter.lastConfig?.sandbox as Record<string, any>;
    expect(sandbox).toBeTruthy();
    expect(sandbox.enabled).toBe(true);
    // Bash approval must stay with the read-only classifier, not the sandbox.
    expect(sandbox.autoAllowBashIfSandboxed).toBe(false);
    // The model must not be able to opt commands out of the sandbox.
    expect(sandbox.allowUnsandboxedCommands).toBe(false);
    // Missing sandbox deps degrade gracefully instead of failing the query.
    expect(sandbox.failIfUnavailable).toBe(false);
    expect(sandbox.filesystem?.allowWrite).toEqual(['/repo-wt']);

    await sessionManager.destroySession('test-auto-sandbox');
  });

  it('passes no sandbox to an agent that has none', async () => {
    (mockAdapter.capabilities as Record<string, boolean>).sandbox = false;
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-no-sandbox', branch: 'main', cwd: '/repo-wt', repoPath: '/repo', window: win,
      adapterType: 'mock', permissionMode: 'readSafe',
    });
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.sandbox).toBeNull();
    await sessionManager.destroySession('test-no-sandbox');
  });

  it('passes native auto mode to the adapter without a Grove sandbox', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-native-auto',
      branch: 'main',
      cwd: '/repo-wt',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      permissionMode: 'auto',
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.permissionMode).toBe('auto');
    expect(mockAdapter.lastConfig?.sandbox).toBeNull();

    await sessionManager.destroySession('test-native-auto');
  });

  it('falls a requested mode back to the adapter default when the model does not offer it', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-auto-unsupported',
      branch: 'main',
      cwd: '/repo-wt',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      model: 'mock-lite',
      permissionMode: 'auto',
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.permissionMode).toBe('default');
    expect(sessionManager.getSession('test-auto-unsupported')?.permissionMode).toBe('default');

    await sessionManager.destroySession('test-auto-unsupported');
  });

  it('does not set a sandbox for non-read-safe modes', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-no-sandbox',
      branch: 'main',
      cwd: '/repo-wt',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      permissionMode: 'acceptEdits',
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.sandbox).toBeNull();

    await sessionManager.destroySession('test-no-sandbox');
  });

  it('explicit per-session sandbox settings win over the read-safe sandbox', async () => {
    const win = makeMockWindow();
    const explicit = { enabled: true, autoAllowBashIfSandboxed: true };
    await sessionManager.createSession({
      id: 'test-explicit-sandbox',
      branch: 'main',
      cwd: '/repo-wt',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      permissionMode: 'readSafe',
      sandbox: explicit,
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.sandbox).toEqual(explicit);

    await sessionManager.destroySession('test-explicit-sandbox');
  });
});

describe('AgentSessionManager caveman mode', () => {
  afterEach(() => {
    // mockReturnValue outlives the test (clearAllMocks keeps it): put back
    // the module mock's default so later tests see caveman mode off.
    settingsMock.getSettings.mockReturnValue({
      defaultSystemPromptAppend: null,
      toolAllowRules: [],
      toolDenyRules: [], workingDirectories: [],
      cavemanMode: 'off',
    });
  });

  it('does not include caveman prompt when mode is off', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-cave-off',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.appendSystemPrompt).not.toContain('Caveman Mode');

    await sessionManager.destroySession('test-cave-off');
  });

  it('includes caveman prompt when mode is full', async () => {
    settingsMock.getSettings.mockReturnValue({
        defaultSystemPromptAppend: null,
      toolAllowRules: [],
      toolDenyRules: [], workingDirectories: [],
      cavemanMode: 'full',
    });

    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-cave-full',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.appendSystemPrompt).toContain('Caveman Mode: Full');

    await sessionManager.destroySession('test-cave-full');
  });

  it('places caveman prompt after path rules', async () => {
    settingsMock.getSettings.mockReturnValue({
        defaultSystemPromptAppend: null,
      toolAllowRules: [],
      toolDenyRules: [], workingDirectories: [],
      cavemanMode: 'lite',
    });

    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-cave-order',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    const prompt = mockAdapter.lastConfig?.appendSystemPrompt ?? '';
    const pathIdx = prompt.indexOf('IMPORTANT PATH RULES');
    const caveIdx = prompt.indexOf('Caveman Mode');
    expect(pathIdx).toBeGreaterThanOrEqual(0);
    expect(caveIdx).toBeGreaterThan(pathIdx);

    await sessionManager.destroySession('test-cave-order');
  });
});

describe('AgentSessionManager event processing', () => {
  it('saves a finished turn as the thread\'s last activity', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-turn-active',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    vi.mocked(worktreeManager.updateLastActive).mockClear();

    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });

    await vi.waitFor(() => expect(worktreeManager.updateLastActive).toHaveBeenCalledWith('test-turn-active'));
    await sessionManager.destroySession('test-turn-active');
  });

  it('transitions to running on system_init and sends SESSION_STATUS', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-init',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    // Wait for adapter.start() to be called
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.emitEvent({
      type: 'system_init',
      sessionId: 'mock-session-id',
      model: 'mock-model',
      tools: [],
    });

    // Give the event loop time to process
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-init');
    expect(session?.status).toBe('running');

    // Should have sent SESSION_STATUS 'running' to renderer
    expect(win._send).toHaveBeenCalledWith(
      expect.any(String), // IPC.SESSION_STATUS
      'test-init',
      'running',
    );

    await sessionManager.destroySession('test-init');
  });

  it("warns once when the message asks for a skill the agent doesn't list", async () => {
    await sessionManager.createSession({ id: 'test-missing-skill', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const session = sessionManager.getSession('test-missing-skill')!;
    session.eventHistory.push({ type: 'user_message', text: 'Use the `ghost` skill.' });

    const warning = missingSkillWarning('ghost', 'Mock Agent');
    const warnings = () => session.eventHistory.filter((e) => e.type === 'status' && e.message === warning);
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'mock-model', tools: [], skills: ['real'] });
    await vi.waitFor(() => expect(warnings()).toHaveLength(1));
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'mock-model', tools: [], skills: ['real'] });
    await new Promise((r) => setTimeout(r, 50));
    expect(warnings()).toHaveLength(1);

    await sessionManager.destroySession('test-missing-skill');
  });

  it('emits events to the renderer window', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-emit',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'Hello', uuid: 'u1' });
    await new Promise((r) => setTimeout(r, 50));

    // The agent event channel carries the adapter's event, not just the
    // session's own status events
    const agentEventCalls = win._send.mock.calls.filter(
      (c: any[]) => c[0].includes('agent:event'),
    );
    expect(agentEventCalls.map((c: any[]) => c[1])).toContainEqual(
      expect.objectContaining({ type: 'assistant_text', text: 'Hello', uuid: 'u1' }),
    );

    await sessionManager.destroySession('test-emit');
  });

  it('buffers events in eventHistory', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-history',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'msg1', uuid: 'u1' });
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'msg2', uuid: 'u2' });
    await new Promise((r) => setTimeout(r, 50));

    const history = sessionManager.getEventHistory('test-history');
    const textEvents = history.filter((e) => e.type === 'assistant_text');
    expect(textEvents).toHaveLength(2);

    await sessionManager.destroySession('test-history');
  });

  it("gives a closed thread's agent's last report from its log, and that for its next run", async () => {
    const report = { type: 'system_init', sessionId: 'p', model: 'm', tools: [], skills: ['review'], slashCommands: ['review'] };
    const log = `${JSON.stringify(report)}\n${JSON.stringify({ type: 'assistant_text', text: 'later', uuid: 'a1' })}\n`;
    const isLog = (p: unknown) => String(p).endsWith('test-info-log.jsonl');
    const missing = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
    vi.mocked(fs.statSync).mockImplementation(((p: fs.PathLike) => isLog(p) ? { mtimeMs: 1, size: log.length } : missing()) as typeof fs.statSync);
    vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathOrFileDescriptor) => isLog(p) ? log : missing());
    const info = { tools: [], agents: [], skills: ['review'], slashCommands: ['review'], mcpServers: [] };
    try {
      expect(sessionManager.getSystemInfo('test-info-log')).toEqual(info);
      await sessionManager.createSession({
        id: 'test-info-log', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      });
      expect(sessionManager.getSystemInfo('test-info-log')).toEqual(info);
      expect(sessionManager.getSystemInfo('test-info-none')).toBeNull();
    } finally {
      vi.mocked(fs.statSync).mockImplementation(missing);
      vi.mocked(fs.readFileSync).mockImplementation(missing);
      await sessionManager.destroySession('test-info-log');
    }
  });

  it('resumes from the log its pane already read, without parsing it again', async () => {
    const log = `${JSON.stringify({ type: 'assistant_text', text: 'before', uuid: 'b1' })}\n`;
    const isLog = (p: unknown) => String(p).endsWith('test-resume-log.jsonl');
    const missing = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
    vi.mocked(fs.statSync).mockImplementation(((p: fs.PathLike) => isLog(p) ? { mtimeMs: 1, size: log.length } : missing()) as typeof fs.statSync);
    vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathOrFileDescriptor) => isLog(p) ? log : missing());
    const parses = () => vi.mocked(fs.readFileSync).mock.calls.filter(([p]) => isLog(p)).length;
    try {
      // The stopped thread's pane shows its first page, then the thread resumes.
      expect(sessionManager.getEventHistoryPage('test-resume-log', 200).totalCount).toBe(1);
      await sessionManager.createSession({
        id: 'test-resume-log', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      });

      expect(parses()).toBe(1);
      expect(sessionManager.getEventHistory('test-resume-log')[0]).toMatchObject({ text: 'before' });
      // The running session holds the history; the stopped-log cache doesn't.
      const store = (sessionManager as unknown as { events: { historyCache: Map<string, unknown> } }).events;
      expect(store.historyCache.has('test-resume-log')).toBe(false);
      await sessionManager.destroySession('test-resume-log');
    } finally {
      vi.mocked(fs.statSync).mockImplementation(missing);
      vi.mocked(fs.readFileSync).mockImplementation(missing);
    }
  });

  it("doesn't start a thread whose history can't be read", async () => {
    const busy = () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
    const missing = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
    vi.mocked(fs.statSync).mockImplementation(busy);
    try {
      await expect(sessionManager.createSession({
        id: 'test-locked-log', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      })).rejects.toThrow("This thread's history can't be read (EBUSY)");
      expect(sessionManager.getSession('test-locked-log')).toBeUndefined();
    } finally {
      vi.mocked(fs.statSync).mockImplementation(missing);
    }
  });

  it('marks a turn the last run left unfinished as cut off, as its agent starts again', async () => {
    const line = (e: object) => `${JSON.stringify(e)}\n`;
    const log = line({ type: 'user_message', text: 'run the tests', uuid: 'p1', at: 1 }) + line({ type: 'assistant_text', text: 'Running them', uuid: 'a1' });
    const isLog = (p: unknown) => String(p).endsWith('test-resume-crash.jsonl');
    const missing = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
    vi.mocked(fs.statSync).mockImplementation(((p: fs.PathLike) => isLog(p) ? { mtimeMs: 1, size: log.length } : missing()) as typeof fs.statSync);
    vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathOrFileDescriptor) => isLog(p) ? log : missing());
    try {
      await sessionManager.createSession({
        id: 'test-resume-crash', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      });

      const history = sessionManager.getEventHistory('test-resume-crash');
      const at = history.findIndex((e) => e.type === 'turn_cut_off');
      expect(history[at]).toEqual({ type: 'turn_cut_off', reason: 'unknown' });
      expect(history[at + 1]).toEqual({ type: 'process_exit' });
      expect(sessionManager.turnState('test-resume-crash').midTurn).toBe(false);
      await sessionManager.destroySession('test-resume-crash');
    } finally {
      vi.mocked(fs.statSync).mockImplementation(missing);
      vi.mocked(fs.readFileSync).mockImplementation(missing);
    }
  });

  it('starts the history with the setup steps already shown, without sending them again', async () => {
    const win = makeMockWindow();
    const setup = [{ type: 'status' as const, message: 'Creating worktree…' }, { type: 'status' as const, message: 'Starting agent…' }];
    const adoptSetupEvents = vi.fn(() => setup);
    await sessionManager.createSession({
      id: 'test-setup', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock', adoptSetupEvents,
    });

    expect(adoptSetupEvents).toHaveBeenCalledTimes(1);
    const history = sessionManager.getEventHistory('test-setup');
    expect(history.slice(0, 2)).toEqual(setup);
    const sent = win._send.mock.calls.filter((c: any[]) => c[0].includes('agent:event')).map((c: any[]) => c[1]);
    expect(sent).not.toContainEqual(setup[0]);

    await sessionManager.destroySession('test-setup');
  });

  it('flags a saved key the provider refused', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-refused', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.emitEvent({ type: 'error', message: 'Sign in again', auth: true, keyRejected: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(markApiKeyRejected).toHaveBeenCalledWith('mock');

    vi.mocked(markApiKeyRejected).mockClear();
    mockAdapter.control!.emitEvent({ type: 'error', message: 'Something else' });
    await new Promise((r) => setTimeout(r, 50));
    expect(markApiKeyRejected).not.toHaveBeenCalled();

    await sessionManager.destroySession('test-refused');
  });

  it("shows the agent's own sign-in help when the run fails to sign in", async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-auth-fail', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.error(new Error('401 Unauthorized: invalid API key'));
    await new Promise((r) => setTimeout(r, 50));
    const errors = win._send.mock.calls.map((c: any[]) => c[1]).filter((e: any) => e?.type === 'error');
    expect(errors).toEqual([{ type: 'error', message: 'Auth failed. Please configure mock credentials.', auth: true }]);

    await sessionManager.destroySession('test-auth-fail');
  });

  it('forwards transient streaming events to the renderer without buffering them', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-transient',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.emitEvent({ type: 'partial_text', text: 'Hel' });
    mockAdapter.control!.emitEvent({ type: 'partial_text', text: 'lo' });
    mockAdapter.control!.emitEvent({ type: 'activity', activity: 'generating' });
    mockAdapter.control!.emitEvent({ type: 'usage', inputTokens: 1, outputTokens: 1 });
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'Hello', uuid: 'u1' });
    await new Promise((r) => setTimeout(r, 50));

    const history = sessionManager.getEventHistory('test-transient');
    expect(history.some((e) => e.type === 'partial_text')).toBe(false);
    expect(history.some((e) => e.type === 'activity')).toBe(false);
    expect(history.some((e) => e.type === 'usage')).toBe(false);
    expect(history.filter((e) => e.type === 'assistant_text')).toHaveLength(1);

    // The renderer still receives them live
    const sentTypes = win._send.mock.calls
      .filter((c: any[]) => c[0].includes('agent:event'))
      .map((c: any[]) => c[1].type);
    expect(sentTypes).toContain('partial_text');
    expect(sentTypes).toContain('activity');

    await sessionManager.destroySession('test-transient');
  });

  describe('context size after compacting', () => {
    const usageSent = (win: any) => win._send.mock.calls
      .filter((c: any[]) => c[0].includes('agent:event') && c[1].type === 'usage')
      .map((c: any[]) => c[1]);
    const counted = (tokens: number) => ({ type: 'usage', inputTokens: tokens, outputTokens: 0, noCacheSplit: true });

    async function start(id: string, getContextTokens?: () => Promise<number>) {
      const win = makeMockWindow();
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
      await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
      if (getContextTokens) mockAdapter.lastHandle!.getContextTokens = vi.fn(getContextTokens);
      return win;
    }
    /** A count the test answers itself. */
    function pendingCount() {
      let answer!: (tokens: number) => void;
      let fail!: (err: Error) => void;
      const count = () => new Promise<number>((resolve, reject) => { answer = resolve; fail = reject; });
      return { count, answer: (tokens: number) => answer(tokens), fail: (err: Error) => fail(err) };
    }
    const compact = () => {
      mockAdapter.control!.emitEvent({ type: 'compact_boundary', trigger: 'manual', preTokens: 152_000, postTokens: 9_000 });
      mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    };
    const settle = () => new Promise((r) => setTimeout(r, 20));

    it('sends the counted size when a turn ends after compacting', async () => {
      const win = await start('test-compact-count', async () => 31_000);
      mockAdapter.control!.emitEvent({ type: 'usage', inputTokens: 2_000, outputTokens: 1, cacheReadTokens: 150_000 });
      compact();

      await vi.waitFor(() => expect(usageSent(win).at(-1)).toEqual(counted(31_000)));
      await sessionManager.destroySession('test-compact-count');
    });

    it("sends the agent's estimate when the count fails", async () => {
      const win = await start('test-compact-estimate', async () => { throw new Error('count failed'); });
      compact();

      await vi.waitFor(() => expect(usageSent(win).at(-1)).toEqual(counted(9_000)));
      await sessionManager.destroySession('test-compact-estimate');
    });

    it("sends the agent's estimate when the count is not a number", async () => {
      const win = await start('test-compact-nan', async () => undefined as unknown as number);
      compact();

      await vi.waitFor(() => expect(usageSent(win).at(-1)).toEqual(counted(9_000)));
      await sessionManager.destroySession('test-compact-nan');
    });

    it("sends the agent's estimate when it can't count", async () => {
      const win = await start('test-compact-no-count');
      compact();

      await vi.waitFor(() => expect(usageSent(win).at(-1)).toEqual(counted(9_000)));
      await sessionManager.destroySession('test-compact-no-count');
    });

    it('does not ask when a reply came after the compaction', async () => {
      const count = vi.fn(async () => 31_000);
      const win = await start('test-compact-reply', count);
      mockAdapter.control!.emitEvent({ type: 'compact_boundary', trigger: 'auto', preTokens: 152_000, postTokens: 9_000 });
      mockAdapter.control!.emitEvent({ type: 'usage', inputTokens: 500, outputTokens: 1, cacheReadTokens: 30_000 });
      mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
      await vi.waitFor(() => expect(sessionManager.getEventHistory('test-compact-reply').some((e) => e.type === 'result')).toBe(true));
      await settle();

      expect(count).not.toHaveBeenCalled();
      expect(usageSent(win)).toEqual([{ type: 'usage', inputTokens: 500, outputTokens: 1, cacheReadTokens: 30_000 }]);
      await sessionManager.destroySession('test-compact-reply');
    });

    it('asks once per compaction, however many turns end without a reply', async () => {
      const pending = pendingCount();
      const count = vi.fn(pending.count);
      const win = await start('test-compact-once', count);
      compact();
      mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
      await vi.waitFor(() => expect(sessionManager.getEventHistory('test-compact-once').filter((e) => e.type === 'result')).toHaveLength(2));
      pending.answer(31_000);
      await vi.waitFor(() => expect(usageSent(win)).toEqual([counted(31_000)]));

      expect(count).toHaveBeenCalledOnce();
      await sessionManager.destroySession('test-compact-once');
    });

    it('drops the count when a reply comes before it', async () => {
      const pending = pendingCount();
      const win = await start('test-compact-late', pending.count);
      compact();
      await vi.waitFor(() => expect(mockAdapter.lastHandle!.getContextTokens).toHaveBeenCalled());
      mockAdapter.control!.emitEvent({ type: 'usage', inputTokens: 500, outputTokens: 1, cacheReadTokens: 40_000 });
      await vi.waitFor(() => expect(usageSent(win)).toHaveLength(1));
      pending.answer(31_000);
      await settle();

      expect(usageSent(win)).toEqual([{ type: 'usage', inputTokens: 500, outputTokens: 1, cacheReadTokens: 40_000 }]);
      await sessionManager.destroySession('test-compact-late');
    });

    it('drops the count when a message is sent before it (a /clear)', async () => {
      const pending = pendingCount();
      const win = await start('test-compact-clear', pending.count);
      compact();
      await vi.waitFor(() => expect(mockAdapter.lastHandle!.getContextTokens).toHaveBeenCalled());
      expect(await sessionManager.sendMessage('test-compact-clear', '/clear')).toBe(true);
      pending.answer(31_000);
      await settle();

      expect(usageSent(win)).toEqual([]);
      await sessionManager.destroySession('test-compact-clear');
    });

    it('drops the count, and the estimate, when the agent restarts before it (a stop or rewind)', async () => {
      const pending = pendingCount();
      const win = await start('test-compact-restart', pending.count);
      compact();
      await vi.waitFor(() => expect(mockAdapter.lastHandle!.getContextTokens).toHaveBeenCalled());
      await sessionManager.stopQuery('test-compact-restart');
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
      // The SDK rejects a call on a query that closed.
      pending.fail(new Error('Query closed before response received'));
      await settle();

      expect(usageSent(win)).toEqual([]);
      await sessionManager.destroySession('test-compact-restart');
    });
  });

  describe('plan reminder after compacting', () => {
    const plans = [
      { folder: 'sessions', relativePath: 'sessions/my-plan.md' },
      { folder: 'sessions', relativePath: 'sessions/other-thread-todo.md' },
      { folder: 'architecture', relativePath: 'architecture/plan.md' },
    ];

    async function compactWith(id: string, touched: string[]) {
      const memory = await import('./memory.js');
      const autosave = await import('./memory-autosave.js');
      vi.mocked(memory.listMemoryFiles).mockImplementation(() => plans as any);
      vi.mocked(autosave.memoryFilesTouched).mockImplementation(() => touched);
      const win = makeMockWindow();
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
      await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
      const session = sessionManager.getSession(id)!;
      mockAdapter.control!.emitEvent({ type: 'compact_boundary', trigger: 'auto', preTokens: 152_000, postTokens: 9_000 });
      await new Promise((r) => setTimeout(r, 20));
      return session;
    }

    afterEach(async () => {
      const memory = await import('./memory.js');
      const autosave = await import('./memory-autosave.js');
      vi.mocked(memory.listMemoryFiles).mockImplementation(() => []);
      vi.mocked(autosave.memoryFilesTouched).mockImplementation(() => []);
    });

    it("lists only the plan files this thread read or wrote, not other threads'", async () => {
      // Spelled differently from the listing: the match ignores case.
      const session = await compactWith('test-plan-own', ['sessions/My-Plan.md']);
      // Into the turn that is running, not as a prompt behind it.
      expect(session.queryHandle!.sendMessage).not.toHaveBeenCalled();
      expect(session.queryHandle!.steer).toHaveBeenCalledTimes(1);
      const { text } = vi.mocked(session.queryHandle!.steer!).mock.calls[0][0];
      expect(text).toContain('sessions/my-plan.md');
      expect(text).not.toContain('other-thread-todo');
      expect(text).not.toContain('architecture/plan.md');
      await sessionManager.destroySession('test-plan-own');
    });

    it('sends no reminder when this thread used none of the plan files', async () => {
      const session = await compactWith('test-plan-none', ['conventions/style.md']);
      expect(session.queryHandle!.sendMessage).not.toHaveBeenCalled();
      expect(session.queryHandle!.steer).not.toHaveBeenCalled();
      await sessionManager.destroySession('test-plan-none');
    });

    it('shows in the thread where the agent reads it', async () => {
      const session = await compactWith('test-plan-read', ['sessions/my-plan.md']);
      const [, uuid] = vi.mocked(session.queryHandle!.steer!).mock.calls[0];
      mockAdapter.control!.emitEvent({ type: 'steer_read', uuid });
      await vi.waitFor(() => expect(session.eventHistory).toContainEqual(expect.objectContaining({ type: 'user_message', uuid, steer: true })));
      await sessionManager.destroySession('test-plan-read');
    });

    it("doesn't outlive a Stop, nor come back to the queue as a message of the user's", async () => {
      const session = await compactWith('test-plan-stop', ['sessions/my-plan.md']);
      const handle = mockAdapter.lastHandle!;
      const { _send } = session.window as unknown as ReturnType<typeof makeMockWindow>;

      await sessionManager.interruptQuery('test-plan-stop');

      // A plain interrupt would leave it to run as the next turn.
      expect(handle.interrupt).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
      expect(session.pendingSteers?.size).toBe(0);
      const sent = _send.mock.calls.map(([, e]: [string, AgentEvent]) => e.type);
      expect(sent).toContain('compact_boundary');
      expect(sent).not.toContain('steer_returned');
      await sessionManager.destroySession('test-plan-stop');
    });
  });

  describe('memory auto-save after a turn', () => {
    async function start(id: string) {
      const autosave = await import('./memory-autosave.js');
      const save = vi.mocked(autosave.triggerTurnAutoSave);
      const cancel = vi.mocked(autosave.cancelAutoSave);
      save.mockClear();
      cancel.mockClear();
      const win = makeMockWindow();
      await sessionManager.createSession({ id, branch: 'main', cwd: '/wt', repoPath: '/repo', window: win, adapterType: 'mock' });
      await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
      const turn = async (isError = false) => {
        await sessionManager.sendMessage(id, 'go');
        mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'done', uuid: 'a' });
        mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError });
        await new Promise((r) => setTimeout(r, 20));
      };
      return { save, cancel, win, turn };
    }

    it('is asked for as each turn ends, with the result in the history', async () => {
      const { save, turn } = await start('test-turn-save');
      let atSave: string[] = [];
      save.mockImplementationOnce(async (opts) => { atSave = opts.events.map((e) => e.type); });
      await turn();
      expect(atSave.at(-1)).toBe('result');
      await turn();
      expect(save).toHaveBeenCalledTimes(2);
      expect(save.mock.calls[1][0]).toMatchObject({ sessionId: 'test-turn-save', repoPath: '/repo', branchName: 'main', adapterType: 'mock' });
      await sessionManager.destroySession('test-turn-save');
    });

    it('is not asked for a turn that failed or was stopped', async () => {
      const { save, turn } = await start('test-turn-save-failed');
      await turn(true);
      await sessionManager.sendMessage('test-turn-save-failed', 'go');
      sessionManager.getSession('test-turn-save-failed')!.interrupting = true;
      mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
      await new Promise((r) => setTimeout(r, 20));
      expect(save).not.toHaveBeenCalled();
      await sessionManager.destroySession('test-turn-save-failed');
    });

    it("keeps a waiting save through sleep and close, and drops it when the thread is deleted", async () => {
      const { save, cancel, turn } = await start('test-turn-save-close');
      // A save that never finishes keeps nothing awake.
      save.mockReturnValueOnce(new Promise(() => {}));
      await turn();
      expect(await sessionManager.sleepSession('test-turn-save-close')).toBe(true);
      await sessionManager.closeSession('test-turn-save-close');
      expect(cancel).not.toHaveBeenCalled();
      expect(save).toHaveBeenCalledTimes(1);
      await sessionManager.destroySession('test-turn-save-close');
      expect(cancel).toHaveBeenCalledWith('test-turn-save-close');
    });

    it('cancels after a delete has shut the agent down, whose last result may ask for one', async () => {
      const { save, cancel } = await start('test-turn-save-delete');
      await sessionManager.sendMessage('test-turn-save-delete', 'go');
      mockAdapter.pid = 6300;
      agentTree.kill.mockImplementationOnce(async () => {
        mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
        await new Promise((r) => setTimeout(r, 20));
      });
      await sessionManager.destroySession('test-turn-save-delete');
      expect(save).toHaveBeenCalledTimes(1);
      expect(cancel.mock.invocationCallOrder.at(-1)).toBeGreaterThan(save.mock.invocationCallOrder[0]);
    });

    it('leaves one line in the history for what was saved, without counting as activity', async () => {
      const { save, win, turn } = await start('test-turn-save-line');
      await turn();
      const { worktreeManager } = await import('./worktree-manager.js');
      vi.mocked(worktreeManager.updateLastActive).mockClear();
      const saved = { type: 'memory_autosave', status: 'completed', filesWritten: ['repo/a.md'], savedTo: 2 };
      const { onSaved } = save.mock.calls[0][0];
      onSaved!(['repo/a.md'], { savedTo: 2 });
      expect(sessionManager.getEventHistory('test-turn-save-line').at(-1)).toEqual(saved);
      expect(win._send).toHaveBeenCalledWith('agent:event:test-turn-save-line', saved, sessionManager.getEventHistory('test-turn-save-line').length - 1);
      expect(worktreeManager.updateLastActive).not.toHaveBeenCalled();

      // The thread was closed and opened again before the save finished
      await sessionManager.closeSession('test-turn-save-line');
      await start('test-turn-save-line');
      const before = sessionManager.getEventHistory('test-turn-save-line').length;
      onSaved!(['repo/a.md'], { savedTo: 2 });
      expect(sessionManager.getEventHistory('test-turn-save-line').slice(before)).toEqual([saved]);
      await sessionManager.destroySession('test-turn-save-line');
    });

    it('notes how far a save read, but not for a history that was cleared meanwhile', async () => {
      const { save, turn } = await start('test-turn-save-mark');
      await turn();
      const { onSaved, onNothingNew, onGivenUp } = save.mock.calls[0][0];
      const history = () => sessionManager.getEventHistory('test-turn-save-mark');
      onGivenUp!('Saving failed');
      expect(history().at(-1)).toEqual({ type: 'status', level: 'warning', message: 'Saving failed' });
      onNothingNew!({ savedTo: 2, unread: [0] });
      expect(history().at(-1)).toEqual({ type: 'memory_autosave', status: 'skipped', savedTo: 2, unread: [0] });

      sessionManager.clearEventHistory('test-turn-save-mark');
      await sessionManager.sendMessage('test-turn-save-mark', 'another subject');
      const before = history().length;
      onNothingNew!({ savedTo: 1 });
      expect(history()).toHaveLength(before);
      onSaved!(['repo/a.md'], { savedTo: 1 });
      expect(history().at(-1)).toEqual({ type: 'memory_autosave', status: 'completed', filesWritten: ['repo/a.md'], savedTo: 0 });
      await sessionManager.destroySession('test-turn-save-mark');
    });
  });

  it('clearEventHistory keeps checkpoint refs and records a clear marker (pre-/clear turns stay restorable)', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-clear-cp',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    const session = sessionManager.getSession('test-clear-cp')!;
    sessionManager.clearEventHistory('test-clear-cp');

    expect(session.checkpoints.markCleared).toHaveBeenCalledWith('test-clear-cp', expect.any(String));
    expect(session.checkpoints.cleanup).not.toHaveBeenCalled();
    // No event refers to the thread's images any more.
    expect(attachments.removeAttachments).toHaveBeenCalledWith('test-clear-cp');

    await sessionManager.destroySession('test-clear-cp');
  });

  it('clears the history when the agent says it did a /clear, and resumes nothing from before it', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    const id = 'test-clear-event';
    const win = makeMockWindow();
    const start = () => sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await start();
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession(id)!;
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'mock-model', tools: [] });
    await sessionManager.sendMessage(id, 'forget me');
    await vi.waitFor(() => expect(session.providerSessionId).toBe('mock-session-id'));

    // Its handle still gives the old session: the new one has no name yet.
    mockAdapter.control!.emitEvent({ type: 'conversation_cleared' });
    await vi.waitFor(() => expect(win._send).toHaveBeenCalledWith(`agent:event:${id}`, { type: 'conversation_cleared' }));

    expect(session.eventHistory).toEqual([]);
    expect(session.providerSessionId).toBeNull();
    expect(worktreeManager.saveProviderSessionId).toHaveBeenLastCalledWith(id, '');

    mockAdapter.lastHandle!.getSessionId = () => 'after-clear';
    mockAdapter.control!.emitEvent({ type: 'conversation_cleared' });
    await vi.waitFor(() => expect(session.providerSessionId).toBe('after-clear'));
    expect(worktreeManager.saveProviderSessionId).toHaveBeenLastCalledWith(id, 'after-clear');
    await sessionManager.destroySession(id);
  });
});

describe("AgentSessionManager: the agent's memory tools", () => {
  /** A resumable thread whose agent has read repo/a.md. */
  async function readBy(id: string) {
    const memory = await import('./memory.js');
    vi.mocked(memory.readMemoryFile).mockReturnValue('as it is now');
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession(id)!;
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'mock-model', tools: [] });
    await vi.waitFor(() => expect(session.providerSessionId).toBe('mock-session-id'));
    const write = () => mockAdapter.lastConfig!.memoryOperations!.write('repo/a.md', 'new text');
    expect(write).toThrow(/as it is now/);
    expect(write).not.toThrow();
    mockAdapter.lastConfig!.memoryOperations!.read('repo/a.md');
    return { session, write };
  }

  afterEach(async () => {
    vi.mocked((await import('./memory.js')).readMemoryFile).mockReturnValue(null);
  });

  it('remember what the agent read when it is started again', async () => {
    const { session, write } = await readBy('test-mem-restart');
    const before = session.queryHandle;
    await sessionManager.stopQuery('test-mem-restart');
    await vi.waitFor(() => expect(session.queryHandle && session.queryHandle !== before).toBeTruthy());
    expect(write).not.toThrow();
    await sessionManager.destroySession('test-mem-restart');
  });

  it.each(['conversation_cleared', 'compact_boundary'] as const)('forget what the agent read at a %s, as the agent does', async (type) => {
    const id = `test-mem-${type}`;
    const { session, write } = await readBy(id);
    mockAdapter.control!.emitEvent(type === 'compact_boundary' ? { type, trigger: 'auto', preTokens: 9, postTokens: 1 } : { type });
    await vi.waitFor(() => expect(session.memorySeen.size).toBe(0));
    expect(write).toThrow(/as it is now/);
    await sessionManager.destroySession(id);
  });

  it('forget what the agent read when it starts a conversation afresh', async () => {
    const id = 'test-mem-fresh';
    const { session, write } = await readBy(id);
    const before = session.queryHandle;
    session.providerSessionId = null;
    await sessionManager.stopQuery(id);
    await vi.waitFor(() => expect(session.queryHandle && session.queryHandle !== before).toBeTruthy());
    expect(write).toThrow(/as it is now/);
    await sessionManager.destroySession(id);
  });
});

describe('AgentSessionManager: conventions changed while a thread is open', () => {
  /** The project's conventions as they are now. */
  let rules = 'v1';

  beforeEach(async () => {
    rules = 'v1';
    const memory = await import('./memory.js');
    vi.mocked(memory.getMemoryForSystemPrompt).mockImplementation(() => `MEMORY ${rules}`);
    vi.mocked(memory.conventionsDigest).mockImplementation(() => rules);
    vi.mocked(memory.conventionsNote).mockImplementation(() => `Note: rules ${rules}.\n`);
  });

  afterEach(async () => {
    const memory = await import('./memory.js');
    vi.mocked(memory.getMemoryForSystemPrompt).mockImplementation(() => '');
    vi.mocked(memory.conventionsDigest).mockImplementation(() => '');
    vi.mocked(memory.conventionsNote).mockImplementation(() => '');
  });

  async function open(id: string, resumeSessionId?: string) {
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', resumeSessionId });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession(id)!;
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'mock-model', tools: [] });
    await vi.waitFor(() => expect(session.providerSessionId).toBe('mock-session-id'));
    return session;
  }
  async function restart(session: ManagedSession) {
    const before = session.queryHandle;
    await sessionManager.stopQuery(session.id);
    await vi.waitFor(() => expect(session.queryHandle && session.queryHandle !== before).toBeTruthy());
  }
  async function clear(session: ManagedSession) {
    const before = vi.mocked(session.window.webContents.send).mock.calls.length;
    mockAdapter.control!.emitEvent({ type: 'conversation_cleared' });
    await vi.waitFor(() => expect(vi.mocked(session.window.webContents.send).mock.calls.slice(before)
      .some(([, e]) => (e as AgentEvent | undefined)?.type === 'conversation_cleared')).toBe(true));
  }
  /** What the agent gets for `text`. */
  async function sent(session: ManagedSession, text: string) {
    await sessionManager.sendMessage(session.id, text);
    return vi.mocked(session.queryHandle!.sendMessage).mock.lastCall![0].text;
  }

  it('leaves the prompt as it was, with nothing to tell, when they are the same', async () => {
    const session = await open('test-rules-same');
    const prompt = mockAdapter.lastConfig!.appendSystemPrompt;
    const built = vi.mocked((await import('./memory.js')).getMemoryForSystemPrompt).mock.calls.length;
    await restart(session);
    await clear(session);
    expect(mockAdapter.lastConfig!.appendSystemPrompt).toBe(prompt);
    expect((await import('./memory.js')).getMemoryForSystemPrompt).toHaveBeenCalledTimes(built);
    expect(await sent(session, 'hi')).toBe('hi');
    await sessionManager.destroySession(session.id);
  });

  it('tells an agent started again in its conversation once, ahead of a message, and keeps the prompt it has cached', async () => {
    const session = await open('test-rules-restart');
    rules = 'v2';
    expect(await sent(session, 'not started again yet')).toBe('not started again yet');
    await restart(session);
    expect(mockAdapter.lastConfig!.appendSystemPrompt).toContain('MEMORY v1');
    expect(await sent(session, '/compact')).toBe('/compact');
    expect(await sent(session, 'hi')).toBe('Note: rules v2.\nhi');
    expect(await sent(session, 'and')).toBe('and');
    await restart(session);
    expect(await sent(session, 'more')).toBe('more');
    await sessionManager.destroySession(session.id);
  });

  it('tells an agent after each /clear, as the prompt it runs with is still the old one', async () => {
    const session = await open('test-rules-clear');
    rules = 'v2';
    await clear(session);
    expect(await sent(session, 'hi')).toBe('Note: rules v2.\nhi');
    rules = 'v3';
    await clear(session);
    expect(await sent(session, 'hi')).toBe('Note: rules v3.\nhi');
    // As its instructions have it again
    rules = 'v1';
    await clear(session);
    expect(await sent(session, 'hi')).toBe('hi');
    await sessionManager.destroySession(session.id);
  });

  it('tells it again after a compaction, which may drop the note', async () => {
    const session = await open('test-rules-compact');
    rules = 'v2';
    await restart(session);
    expect(await sent(session, 'hi')).toBe('Note: rules v2.\nhi');
    mockAdapter.control!.emitEvent({ type: 'compact_boundary', trigger: 'auto', preTokens: 9, postTokens: 1 });
    await vi.waitFor(() => expect(session.compacted).toBeTruthy());
    expect(await sent(session, 'hi')).toBe('Note: rules v2.\nhi');
    await sessionManager.destroySession(session.id);
  });

  it('gives a conversation started afresh the new prompt, and no note', async () => {
    const session = await open('test-rules-fresh');
    rules = 'v2';
    session.providerSessionId = null;
    await restart(session);
    expect(mockAdapter.lastConfig!.appendSystemPrompt).toContain('MEMORY v2');
    expect(await sent(session, 'hi')).toBe('hi');
    await sessionManager.destroySession(session.id);
  });

  it('tells it again after a rewind that cut the message with the note', async () => {
    const session = await open('test-rules-rewind');
    await sent(session, 'first');
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'done', uuid: 'a1' });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    rules = 'v2';
    await vi.waitFor(() => expect(session.eventHistory.some((e) => e.type === 'result')).toBe(true));
    await restart(session);
    expect(await sent(session, 'second')).toBe('Note: rules v2.\nsecond');
    const target = session.eventHistory.find((e) => e.type === 'user_message' && e.text === 'second') as { uuid: string };
    const before = session.queryHandle;
    await sessionManager.rewindFiles(session.id, target.uuid, { conversationOnly: true });
    await vi.waitFor(() => expect(session.queryHandle && session.queryHandle !== before).toBeTruthy());
    expect(mockAdapter.lastConfig!.resumeAtUuid).toBe('a1');
    expect(await sent(session, 'second')).toBe('Note: rules v2.\nsecond');
    await sessionManager.destroySession(session.id);
  });

  /** A thread that had a turn, opened again as after a restart of the app. */
  async function reopened(id: string) {
    const log = [{ type: 'user_message', text: 'first' }, { type: 'result', subtype: 'success', isError: false }]
      .map((e) => `${JSON.stringify(e)}\n`).join('');
    const missing = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
    vi.mocked(fs.statSync).mockImplementation((() => ({ mtimeMs: 1, size: log.length })) as unknown as typeof fs.statSync);
    vi.mocked(fs.readFileSync).mockImplementation(() => log);
    try {
      return await open(id, 'mock-session-id');
    } finally {
      vi.mocked(fs.statSync).mockImplementation(missing);
      vi.mocked(fs.readFileSync).mockImplementation(missing);
    }
  }

  it('tells one opened again whose conversation still has an older note, though its new prompt is right', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    const before = await open('test-rules-noted');
    rules = 'v2';
    await restart(before);
    await sent(before, 'hi');
    expect(worktreeManager.saveToldConventions).toHaveBeenLastCalledWith(before.id, 'v2');
    await sessionManager.destroySession(before.id);

    rules = 'v3';
    vi.mocked(worktreeManager.getToldConventions).mockResolvedValueOnce('v2');
    const session = await reopened('test-rules-noted');
    expect(mockAdapter.lastConfig!.appendSystemPrompt).toContain('MEMORY v3');
    expect(await sent(session, 'hi')).toBe('Note: rules v3.\nhi');
    expect(await sent(session, 'and')).toBe('and');
    // Gone with the conversation it was said in.
    await clear(session);
    expect(worktreeManager.saveToldConventions).toHaveBeenLastCalledWith(session.id, '');
    expect(await sent(session, 'hi')).toBe('hi');
    await sessionManager.destroySession(session.id);
  });

  it('tells one opened again nothing when no note was ever given', async () => {
    const session = await reopened('test-rules-never-noted');
    expect(await sent(session, 'hi')).toBe('hi');
    await sessionManager.destroySession(session.id);
  });

  it("tells one whose older note may have outlived a compaction, though they are the prompt's again", async () => {
    const session = await open('test-rules-outlived');
    rules = 'v2';
    await restart(session);
    await sent(session, 'hi');
    rules = 'v1';
    mockAdapter.control!.emitEvent({ type: 'compact_boundary', trigger: 'auto', preTokens: 9, postTokens: 1 });
    await vi.waitFor(() => expect(session.compacted).toBeTruthy());
    expect(await sent(session, 'hi')).toBe('Note: rules v1.\nhi');
    await sessionManager.destroySession(session.id);
  });

  it("says nothing while they can't be read, and tells it when they can", async () => {
    const memory = await import('./memory.js');
    const session = await open('test-rules-locked');
    rules = 'v2';
    vi.mocked(memory.conventionsDigest).mockImplementation(() => null);
    await restart(session);
    expect(await sent(session, 'hi')).toBe('hi');
    vi.mocked(memory.conventionsDigest).mockImplementation(() => rules);
    await restart(session);
    expect(await sent(session, 'hi')).toBe('Note: rules v2.\nhi');
    await sessionManager.destroySession(session.id);
  });

  it("doesn't tell an agent what it changed itself", async () => {
    const session = await open('test-rules-own');
    vi.mocked((await import('./memory.js')).writeMemoryFile).mockImplementationOnce(() => { rules = 'v2'; });
    mockAdapter.lastConfig!.memoryOperations!.write('conventions/a.md', 'v2');
    await restart(session);
    expect(await sent(session, 'hi')).toBe('hi');
    await sessionManager.destroySession(session.id);
  });

  describe('for an agent that gets its instructions with a message', () => {
    beforeEach(() => {
      Object.assign(mockAdapter.capabilities, { instructionsByMessage: true });
    });

    it('has the new ones ready for a /clear', async () => {
      const session = await open('test-rules-acp-clear');
      rules = 'v2';
      expect(mockAdapter.lastConfig!.freshInstructions!()).toContain('MEMORY v2');
      await clear(session);
      expect(await sent(session, 'hi')).toBe('hi');
      await sessionManager.destroySession(session.id);
    });

    it('tells it what changed while Grove Bench was closed, by what it was last told', async () => {
      const { worktreeManager } = await import('./worktree-manager.js');
      vi.mocked(worktreeManager.getToldConventions).mockResolvedValueOnce('v0');
      const session = await reopened('test-rules-acp-resume');
      expect(await sent(session, 'hi')).toBe('Note: rules v1.\nhi');
      expect(worktreeManager.saveToldConventions).toHaveBeenLastCalledWith(session.id, 'v1');
      await sessionManager.destroySession(session.id);
    });

    it('tells a thread from before this was kept nothing, and starts keeping it', async () => {
      const { worktreeManager } = await import('./worktree-manager.js');
      const session = await reopened('test-rules-acp-old');
      expect(await sent(session, 'hi')).toBe('hi');
      expect(worktreeManager.saveToldConventions).toHaveBeenLastCalledWith(session.id, 'v1');
      await sessionManager.destroySession(session.id);
    });
  });
});

describe('AgentSessionManager: the system prompt append and response style changed while a thread is open', () => {
  let now: { defaultSystemPromptAppend: string | null; cavemanMode: string };
  const usual = settingsMock.getSettings.getMockImplementation()!;

  beforeEach(() => {
    now = { defaultSystemPromptAppend: 'Be kind.', cavemanMode: 'off' };
    settingsMock.getSettings.mockImplementation(() => ({ toolAllowRules: [], toolDenyRules: [], workingDirectories: [], ...now }));
  });
  afterEach(() => { settingsMock.getSettings.mockImplementation(usual); });

  async function open(id: string, opts: { appendSystemPrompt?: string } = {}) {
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', ...opts });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy(), { timeout: 5000 });
    const session = sessionManager.getSession(id)!;
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'mock-model', tools: [] });
    await vi.waitFor(() => expect(session.providerSessionId).toBe('mock-session-id'), { timeout: 5000 });
    return session;
  }
  /** The agent did a /clear, and names what it goes on in. */
  async function clear(session: ManagedSession) {
    mockAdapter.lastHandle!.getSessionId = () => 'after-clear';
    mockAdapter.control!.emitEvent({ type: 'conversation_cleared' });
    await vi.waitFor(() => expect(session.providerSessionId).toBe('after-clear'), { timeout: 5000 });
  }

  it('gives an open thread the new ones from its next /clear', async () => {
    const session = await open('test-append-clear');
    now = { defaultSystemPromptAppend: 'Be brief.', cavemanMode: 'full' };
    await clear(session);
    await sessionManager.sendMessage(session.id, 'hi');

    expect(mockAdapter.startCallCount).toBe(2);
    expect(mockAdapter.lastConfig!.resumeSessionId).toBeNull();
    expect(mockAdapter.lastConfig!.appendSystemPrompt).toContain('Be brief.');
    expect(mockAdapter.lastConfig!.appendSystemPrompt).not.toContain('Be kind.');
    expect(mockAdapter.lastConfig!.appendSystemPrompt).toContain(getCavemanPrompt('full'));
    expect(vi.mocked(mockAdapter.lastHandle!.sendMessage).mock.lastCall![0].text).toBe('hi');

    await sessionManager.sendMessage(session.id, 'and');
    expect(mockAdapter.startCallCount).toBe(2);
    await sessionManager.destroySession(session.id);
  });

  it('keeps the old ones while the conversation goes on, asleep or linked to another project in between', async () => {
    const session = await open('test-append-kept');
    const prompt = mockAdapter.lastConfig!.appendSystemPrompt;
    now = { defaultSystemPromptAppend: 'Be brief.', cavemanMode: 'full' };
    await sessionManager.sendMessage(session.id, 'hi');
    expect(mockAdapter.startCallCount).toBe(1);
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(session.eventHistory.some((e) => e.type === 'result')).toBe(true), { timeout: 5000 });
    await vi.waitFor(async () => expect(await sessionManager.sleepSession(session.id)).toBe(true), { timeout: 5000 });
    await sessionManager.setLinked(session.id, [], '');
    await sessionManager.sendMessage(session.id, 'again');
    expect(mockAdapter.startCallCount).toBe(2);
    expect(mockAdapter.lastConfig).toMatchObject({ resumeSessionId: 'mock-session-id', appendSystemPrompt: prompt });
    await sessionManager.destroySession(session.id);
  });

  it('leaves the agent running after a /clear when they are the same', async () => {
    const session = await open('test-append-same');
    await clear(session);
    await sessionManager.sendMessage(session.id, 'hi');
    expect(mockAdapter.startCallCount).toBe(1);
    await sessionManager.destroySession(session.id);
  });

  it("doesn't end background work, or a conversation the agent began itself, for them", async () => {
    const session = await open('test-append-busy');
    now.defaultSystemPromptAppend = 'Be brief.';
    await clear(session);
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [{ taskId: 't', taskType: 'local_bash', description: 'npm run dev' }] });
    await vi.waitFor(() => expect(session.backgroundTasks?.size).toBe(1), { timeout: 5000 });
    await sessionManager.sendMessage(session.id, 'hi');
    expect(mockAdapter.startCallCount).toBe(1);
    expect(session.eventHistory).toContainEqual(expect.objectContaining({ type: 'status', message: expect.stringContaining('wait for a later /clear') }));
    await sessionManager.destroySession(session.id);

    now.defaultSystemPromptAppend = 'Be kind.';
    const other = await open('test-append-begun');
    now.defaultSystemPromptAppend = 'Be brief.';
    await clear(other);
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'The build is done.', uuid: 'a1' });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(other.eventHistory.some((e) => e.type === 'result')).toBe(true), { timeout: 5000 });
    await sessionManager.sendMessage(other.id, 'hi');
    expect(mockAdapter.startCallCount).toBe(2);
    expect(other.providerSessionId).toBe('after-clear');
    await sessionManager.destroySession(other.id);
  });

  it('goes on in a conversation that holds a message the agent read, without a reply', async () => {
    const session = await open('test-append-steered');
    now.defaultSystemPromptAppend = 'Be brief.';
    await clear(session);
    session.emit!({ type: 'user_message', text: 'Look at the tests first', uuid: 'u1' });
    await sessionManager.sendMessage(session.id, 'hi');
    expect(mockAdapter.startCallCount).toBe(1);
    expect(session.providerSessionId).toBe('after-clear');
    await sessionManager.destroySession(session.id);
  });

  it('gives them to the agent that starts in the place of one that ended since the /clear', async () => {
    const session = await open('test-append-ended');
    now.defaultSystemPromptAppend = 'Be brief.';
    await clear(session);
    mockAdapter.control!.finish();
    await vi.waitFor(() => expect(session.agentEnded).toBe(true), { timeout: 5000 });
    await sessionManager.sendMessage(session.id, 'hi');
    expect(mockAdapter.startCallCount).toBe(2);
    expect(mockAdapter.lastConfig!.resumeSessionId).toBeNull();
    expect(mockAdapter.lastConfig!.appendSystemPrompt).toContain('Be brief.');
    await sessionManager.destroySession(session.id);
  });

  it('keeps the order of messages sent while the agent starts again for them', async () => {
    const session = await open('test-append-order');
    now.defaultSystemPromptAppend = 'Be brief.';
    await clear(session);
    await Promise.all(['one', 'two', 'three'].map((text) => sessionManager.sendMessage(session.id, text)));
    expect(mockAdapter.startCallCount).toBe(2);
    expect(vi.mocked(mockAdapter.lastHandle!.sendMessage).mock.calls.map(([m]) => m.text)).toEqual(['one', 'two', 'three']);
    await sessionManager.destroySession(session.id);
  });

  it("leaves a thread's own addition as it is", async () => {
    const session = await open('test-append-own', { appendSystemPrompt: 'Only for this one.' });
    now.defaultSystemPromptAppend = 'Be brief.';
    await clear(session);
    await sessionManager.sendMessage(session.id, 'hi');
    expect(mockAdapter.startCallCount).toBe(1);
    expect(mockAdapter.lastConfig!.freshInstructions!()).toContain('Only for this one.');
    await sessionManager.destroySession(session.id);
  });

  it('has the new ones ready for an agent that gets them with a message, without starting it again', async () => {
    Object.assign(mockAdapter.capabilities, { instructionsByMessage: true });
    const session = await open('test-append-acp');
    now = { defaultSystemPromptAppend: 'Be brief.', cavemanMode: 'full' };
    await clear(session);
    expect(mockAdapter.lastConfig!.freshInstructions!()).toContain('Be brief.');
    expect(mockAdapter.lastConfig!.freshInstructions!()).toContain(getCavemanPrompt('full'));
    await sessionManager.sendMessage(session.id, 'hi');
    expect(mockAdapter.startCallCount).toBe(1);
    await sessionManager.destroySession(session.id);
  });
});

describe('AgentSessionManager folders outside the project', () => {
  const baseSettings = () => ({ defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: [], workingDirectories: [], cavemanMode: 'off' });
  afterEach(() => {
    settingsMock.getSettings.mockImplementation(baseSettings);
  });

  it("gives the agent the setting's folders and the thread's linked worktrees, and protects the linked projects' own folders", async () => {
    settingsMock.getSettings.mockImplementation(() => ({ ...baseSettings(), workingDirectories: ['/shared', 'not/absolute'] }));
    await sessionManager.createSession({
      id: 'test-folders', branch: 'feat', cwd: '/wt/a1', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      linked: [{ repoPath: '/code/b', path: '/wt/b1', branch: 'feat' }],
    });
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig!.additionalDirectories).toEqual([path.resolve('/wt/b1'), path.resolve('/shared')]);
    expect(mockAdapter.lastConfig!.protectedEditRoots).toEqual([path.resolve('/code/b')]);
    expect(mockAdapter.lastConfig!.linkedWorktrees).toEqual(['/wt/b1']);
    expect(mockAdapter.lastConfig!.additionalDirectoryInstructions).toBe(true);
    // The agent is told where the linked worktree is, and what not to edit.
    expect(mockAdapter.lastConfig!.appendSystemPrompt).toContain("- b: /wt/b1 (the project's own folder, /code/b, is not yours to edit)");

    await sessionManager.destroySession('test-folders');
  });
});

describe('AgentSessionManager tool rules', () => {
  const settingsWith = (deny: string[]) => () => ({
    defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: deny.map((pattern) => ({ pattern })), workingDirectories: [], cavemanMode: 'off',
  });
  afterEach(() => {
    settingsMock.getSettings.mockImplementation(settingsWith([]));
  });

  it('gives a running thread a rule added or removed in Settings', async () => {
    settingsMock.getSettings.mockImplementation(settingsWith([]));
    await sessionManager.createSession({ id: 'test-rules', branch: 'feat', cwd: '/wt/a1', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig!.toolDenyRules).toEqual([]);

    settingsMock.getSettings.mockImplementation(settingsWith(['shell(git push*)']));
    expect(mockAdapter.lastConfig!.toolDenyRules).toEqual([{ pattern: 'shell(git push*)' }]);

    settingsMock.getSettings.mockImplementation(settingsWith([]));
    expect(mockAdapter.lastConfig!.toolDenyRules).toEqual([]);
    await sessionManager.destroySession('test-rules');
  });
});

describe('AgentSessionManager linking a project part way through', () => {
  const baseSettings = () => ({ defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: [], workingDirectories: [], cavemanMode: 'off' });
  afterEach(() => {
    settingsMock.getSettings.mockImplementation(baseSettings);
  });

  it('restarts the agent with the new folder and prompt, and tells it once, ahead of the next message', async () => {
    await sessionManager.createSession({ id: 'test-link-later', branch: 'feat', cwd: '/wt/a1', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    const starts = mockAdapter.startCallCount;
    expect(mockAdapter.lastConfig!.appendSystemPrompt).not.toContain('OTHER PROJECTS');

    await sessionManager.setLinked('test-link-later', [{ repoPath: '/code/b', path: '/wt/b1', branch: 'feat' }], 'Note from Grove Bench: b is linked.\n');

    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
    const config = mockAdapter.lastConfig!;
    expect(config.additionalDirectories).toEqual([path.resolve('/wt/b1')]);
    expect(config.protectedEditRoots).toEqual([path.resolve('/code/b')]);
    // The same conversation goes on.
    expect(config.resumeSessionId).toBe('mock-session-id');
    expect(config.appendSystemPrompt).toContain("- b: /wt/b1 (the project's own folder, /code/b, is not yours to edit)");

    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    const session = sessionManager.getSession('test-link-later')!;
    // A slash command must lead its message, so the note waits.
    await sessionManager.sendMessage('test-link-later', '/compact');
    expect(session.queryHandle!.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: '/compact' }));
    await sessionManager.sendMessage('test-link-later', 'Now fix billing');
    expect(session.queryHandle!.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Note from Grove Bench: b is linked.\nNow fix billing' }));
    await sessionManager.sendMessage('test-link-later', 'And the tests');
    expect(session.queryHandle!.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'And the tests' }));

    await sessionManager.destroySession('test-link-later');
  });
});

describe('AgentSessionManager: a project change the agent has not heard of yet', () => {
  let kept = '';
  beforeEach(() => {
    kept = '';
    vi.mocked(worktreeManager.saveLinkNote).mockImplementation(async (_id, note) => { kept = note; });
    vi.mocked(worktreeManager.getLinkNote).mockImplementation(async () => kept || undefined);
  });
  afterEach(() => {
    vi.mocked(worktreeManager.saveLinkNote).mockReset().mockResolvedValue(undefined);
    vi.mocked(worktreeManager.getLinkNote).mockReset().mockResolvedValue(undefined);
  });

  const open = async (id: string, resumeSessionId?: string) => {
    await sessionManager.createSession({ id, branch: 'feat', cwd: '/wt/a1', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', resumeSessionId });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
  };
  const sent = (id: string) => vi.mocked(sessionManager.getSession(id)!.queryHandle!.sendMessage).mock.calls.map(([m]) => m.text);

  it('reaches it after the thread was closed first, and is kept until it replies', async () => {
    await open('test-note-kept');
    await sessionManager.setLinked('test-note-kept', [], 'Note: b is gone.\n');
    await sessionManager.closeSession('test-note-kept');

    await open('test-note-kept', 'mock-session-id');
    await sessionManager.sendMessage('test-note-kept', 'Carry on');
    expect(sent('test-note-kept').at(-1)).toBe('Note: b is gone.\nCarry on');
    expect(kept).toBe('Note: b is gone.\n');
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(kept).toBe(''));
    await sessionManager.sendMessage('test-note-kept', 'And the tests');
    expect(sent('test-note-kept').at(-1)).toBe('And the tests');
    await sessionManager.destroySession('test-note-kept');
  });

  it('is said again when the agent dropped the message that carried it', async () => {
    await open('test-note-dropped');
    await sessionManager.setLinked('test-note-dropped', [], 'Note: b is gone.\n');
    await sessionManager.sendMessage('test-note-dropped', 'Carry on');
    await sessionManager.setLinked('test-note-dropped', [], 'Note: c is gone.\n');
    expect(kept).toBe('Note: b is gone.\nNote: c is gone.\n');
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'error', isError: true, promptDropped: true });
    await vi.waitFor(() => expect(sessionManager.getSession('test-note-dropped')!.linkNote).toBe('Note: b is gone.\nNote: c is gone.\n'));
    expect(kept).toBe('Note: b is gone.\nNote: c is gone.\n');
    await sessionManager.destroySession('test-note-dropped');
  });

  it("is told once when its turn was stopped and the next message went before that turn's result", async () => {
    await open('test-note-stopped');
    await sessionManager.setLinked('test-note-stopped', [], 'Note: b is gone.\n');
    await sessionManager.sendMessage('test-note-stopped', 'Carry on');
    await sessionManager.interruptQuery('test-note-stopped');
    await sessionManager.sendMessage('test-note-stopped', 'Something else');
    // The stopped turn's, then the next one's.
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'error', isError: true });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(kept).toBe(''));
    await sessionManager.closeSession('test-note-stopped');

    await open('test-note-stopped', 'mock-session-id');
    await sessionManager.sendMessage('test-note-stopped', 'Later');
    expect(sent('test-note-stopped').at(-1)).toBe('Later');
    await sessionManager.destroySession('test-note-stopped');
  });

  it('is kept for a thread closed while the project was added', async () => {
    kept = 'Note: a is gone.\n';
    await sessionManager.setLinked('test-note-closed', [], 'Note: b is linked.\n');
    expect(kept).toBe('Note: a is gone.\nNote: b is linked.\n');
  });

  it('reaches the agent that took over from one that died while the project was added', async () => {
    const id = 'test-note-restart';
    await open(id);
    await sessionManager.closeSession(id, undefined, { restarting: true });
    let start!: () => void;
    const resumed = new Promise<void>((r) => { start = r; }).then(() => open(id, 'mock-session-id'));
    sessionManager.trackPendingSetup(id, resumed);
    const web = { repoPath: path.resolve('/code/web'), path: path.resolve('/wt/web1'), branch: 'feat' };
    const told = sessionManager.setLinked(id, [web], 'Note: web is linked.\n');
    start();
    await resumed;
    await told;
    await vi.waitFor(() => expect(mockAdapter.lastConfig!.additionalDirectories).toEqual([web.path]));
    await sessionManager.sendMessage(id, 'Carry on');
    expect(sent(id).at(-1)).toBe('Note: web is linked.\nCarry on');
    await sessionManager.destroySession(id);
  });

  it('is kept for the next start when that agent fails to start', async () => {
    let fail!: (e: Error) => void;
    sessionManager.trackPendingSetup('test-note-restart-failed', new Promise((_, reject) => { fail = reject; }));
    const told = sessionManager.setLinked('test-note-restart-failed', [], 'Note: web is linked.\n');
    fail(new Error('no agent'));
    await told;
    expect(kept).toBe('Note: web is linked.\n');
  });

  it("says once that a crash cut the thread's setup off, to the user and with the agent's next message", async () => {
    vi.mocked(worktreeManager.getSettingUp).mockResolvedValueOnce(['', 'web']);
    await open('test-note-crash');
    const said = sessionManager.getEventHistory('test-note-crash').filter((e) => e.type === 'status' && e.level === 'warning');
    expect(said).toEqual([{ type: 'status', level: 'warning', message: expect.stringMatching(/^Grove Bench closed while this thread was being set up.*doesn't work in web yet/) }]);
    expect(worktreeManager.saveSettingUp).toHaveBeenCalledWith('test-note-crash', ['', 'web'], false);
    await sessionManager.sendMessage('test-note-crash', 'Carry on');
    expect(sent('test-note-crash').at(-1)).toMatch(/^Note from Grove Bench: setting up this thread didn't all work\..*was being set up.*\n\nCarry on$/s);
    await sessionManager.destroySession('test-note-crash');

    vi.mocked(worktreeManager.getSettingUp).mockResolvedValueOnce(['web']);
    await open('test-note-crash-link');
    expect(JSON.stringify(sessionManager.getEventHistory('test-note-crash-link'))).toContain('closed while web was being added');
    await sessionManager.destroySession('test-note-crash-link');
  });
});

describe('AgentSessionManager: two projects whose folders have the same name', () => {
  it('tells them apart to the agent, and when a crash cut the setup of one off', async () => {
    const [work, play] = [path.resolve('/work/api'), path.resolve('/play/api')];
    vi.mocked(worktreeManager.getSettingUp).mockResolvedValueOnce(['', work, play]);
    const linked = [{ repoPath: work, path: path.resolve('/wt/w1'), branch: 'feat' }];
    await sessionManager.createSession({ id: 'test-same-name', branch: 'feat', cwd: '/wt/a1', repoPath: path.resolve('/mine/api'), linked, window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession('test-same-name')?.queryHandle).toBeTruthy());
    expect(mockAdapter.lastConfig!.appendSystemPrompt).toContain(`- work/api: ${linked[0].path} (the project's own folder, ${work},`);
    expect(mockAdapter.lastConfig!.folderNames).toEqual({ [linked[0].path]: 'work/api' });
    expect(JSON.stringify(sessionManager.getEventHistory('test-same-name'))).toContain("It doesn't work in play/api yet");
    await sessionManager.destroySession('test-same-name');
  });
});

describe('AgentSessionManager: a quit while a project is added', () => {
  const web = { repoPath: path.resolve('/code/web'), path: path.resolve('/wt/web1'), branch: 'feat' };
  afterEach(() => {
    linkProject.underway = [];
    vi.mocked(worktreeManager.saveLinkNote).mockReset().mockResolvedValue(undefined);
    vi.mocked(worktreeManager.getLinkNote).mockReset().mockResolvedValue(undefined);
  });

  it("tells the next agent where the project is and what it may lack, over what the closing thread keeps", async () => {
    let kept = 'Note: a is gone.\n';
    vi.mocked(worktreeManager.saveLinkNote).mockImplementation(async (_id, note) => { kept = note; });
    vi.mocked(worktreeManager.getLinkNote).mockImplementation(async () => kept || undefined);
    const id = 'test-quit-told';
    const open = () => sessionManager.createSession({ id, branch: 'feat', cwd: '/wt/a1', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', linked: [web] });
    await open();
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    linkProject.underway = [{ threadId: id, project: 'web' }];
    linkProject.stopAll.mockResolvedValueOnce([{ threadId: id, link: web }]);
    // A thread that closes slowly can still write its own note.
    const session = sessionManager.getSession(id)!;
    session.resultLogging = new Promise<void>((r) => { setTimeout(() => { void worktreeManager.saveLinkNote(id, 'Note: a is gone.\n').then(r); }, 20); });
    await sessionManager.closeAll();
    linkProject.underway = [];
    const note = kept;
    expect(note).toMatch(/^Note: a is gone\.\nNote from Grove Bench: this thread now also works in web,/);
    expect(note).toContain(web.path);
    expect(note).toContain('Grove Bench closed while web was being added');

    await open();
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    // Said to the user as it quit, so not again.
    expect(sessionManager.getEventHistory(id).filter((e) => e.type === 'status' && e.level === 'warning')).toEqual([]);
    await sessionManager.sendMessage(id, 'Carry on');
    expect(vi.mocked(sessionManager.getSession(id)!.queryHandle!.sendMessage).mock.lastCall![0].text).toBe(`${note}Carry on`);
    await sessionManager.destroySession(id);
  });
});

describe('AgentSessionManager: the agent asks to work in another project', () => {
  const b = { repoPath: path.resolve('/code/b'), path: path.resolve('/wt/b1'), branch: 'feat' };

  beforeEach(() => {
    linkProject.others = [b.repoPath];
    linkProject.make.mockReset().mockResolvedValue({ link: b, links: [b] });
    vi.mocked(worktreeManager.getWorktreeOrManifest).mockResolvedValue({ id: 'x', repoPath: '/repo', branch: 'feat' } as never);
  });
  afterEach(() => {
    linkProject.others = null;
    vi.mocked(worktreeManager.getWorktreeOrManifest).mockReset().mockResolvedValue(undefined);
  });

  async function working(id: string, takeFolders?: () => Promise<boolean>) {
    const window = makeMockWindow();
    await sessionManager.createSession({ id, branch: 'feat', cwd: '/wt/a1', repoPath: '/repo', window, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastHandle).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    if (takeFolders) mockAdapter.lastHandle!.takeFolders = vi.fn(takeFolders);
    await sessionManager.sendMessage(id, 'Add the endpoint in b too');
    return { session: sessionManager.getSession(id)!, window, config: mockAdapter.lastConfig!, handle: mockAdapter.lastHandle! };
  }

  /** The user's answer to the question it asks. */
  async function answer(id: string, message: string) {
    const session = sessionManager.getSession(id)!;
    await vi.waitFor(() => expect(session.pendingPermissions.size).toBe(1));
    const [requestId] = session.pendingPermissions.keys();
    void sessionManager.respondToPermission(id, { requestId, behavior: 'deny', message });
  }

  it('links it on a yes, in the same turn when the agent takes folders as it runs', async () => {
    const { session, window, config, handle } = await working('test-ask-link', async () => true);
    expect(session.appendSystemPrompt).toContain(`- b: ${b.repoPath}`);
    const starts = mockAdapter.startCallCount;
    const result = config.projectOperations!.link('b', 'The endpoint');
    await answer('test-ask-link', 'Add it to this thread');
    expect(await result).toContain(b.path);
    expect(handle.takeFolders).toHaveBeenCalledTimes(1);
    expect(config).toMatchObject({ additionalDirectories: [b.path], linkedWorktrees: [b.path], protectedEditRoots: expect.arrayContaining([b.repoPath]) });
    expect(window._send).toHaveBeenCalledWith('session:linksChanged', 'test-ask-link', [b.repoPath]);
    // Told by the call, so not again with the next message, and it lists b as its own now.
    expect(session.linkNote ?? '').toBe('');
    expect(session.appendSystemPrompt).not.toContain(`- b: ${b.repoPath}`);
    expect(session.eventHistory.filter((e) => e.type === 'status').map((e) => e.message)).toContain('This thread now also works in b, on the branch feat.');
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await new Promise((r) => setTimeout(r, 30));
    expect(mockAdapter.startCallCount).toBe(starts);
    await sessionManager.destroySession('test-ask-link');
  });

  it('restarts an agent that cannot take folders once its turn ends, and tells one that hears no reason', async () => {
    const { session, config } = await working('test-ask-net');
    const starts = mockAdapter.startCallCount;
    const refusal = config.beforeProjectEdit!([path.join(b.repoPath, 'x.ts')], { toolUseId: 't1', tellsAgent: false });
    await answer('test-ask-net', 'Add it to this thread');
    expect(await refusal).toContain(path.join(b.path, 'x.ts'));
    expect(session.linkNote).toContain(b.path);
    expect(mockAdapter.startCallCount).toBe(starts);
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
    expect(mockAdapter.lastConfig!.additionalDirectories).toEqual([b.path]);
    await sessionManager.destroySession('test-ask-net');
  });

  it('makes nothing on a no, and says so when the link fails', async () => {
    const { session, config } = await working('test-ask-no');
    const refused = expect(config.projectOperations!.link('b')).rejects.toThrow("doesn't want");
    await answer('test-ask-no', 'Not in this thread');
    await refused;
    expect(linkProject.make).not.toHaveBeenCalled();
    expect(worktreeManager.saveRefusedProjects).toHaveBeenCalledWith('test-ask-no', [b.repoPath]);
    await sessionManager.destroySession('test-ask-no');
    vi.mocked(worktreeManager.getRefusedProjects).mockResolvedValueOnce([b.repoPath]);
    await expect((await working('test-ask-no-later')).config.projectOperations!.link('b')).rejects.toThrow("doesn't want");
    await sessionManager.destroySession('test-ask-no-later');

    linkProject.make.mockRejectedValue(new Error('feat is checked out in b.'));
    const second = await working('test-ask-fail');
    const failed = expect(second.config.projectOperations!.link('b')).rejects.toThrow('feat is checked out in b.');
    await answer('test-ask-fail', 'Add it to this thread');
    await failed;
    expect(second.session.linked).toEqual([]);
    expect(second.session.eventHistory).toContainEqual(expect.objectContaining({ type: 'status', level: 'warning', message: expect.stringContaining("Couldn't add b") }));
    expect(session.linked).toEqual([]);
    await sessionManager.destroySession('test-ask-fail');
  });

  it('still tells an agent given one as it runs of conventions changed since it started', async () => {
    const memory = await import('./memory.js');
    let rules = 'v1';
    vi.mocked(memory.conventionsDigest).mockImplementation(() => rules);
    vi.mocked(memory.conventionsNote).mockImplementation(() => `Note: rules ${rules}.\n`);
    try {
      const { session, config, handle } = await working('test-ask-rules', async () => true);
      rules = 'v2';
      const result = config.projectOperations!.link('b');
      await answer('test-ask-rules', 'Add it to this thread');
      await result;
      // The prompt built again with b is for its next start.
      mockAdapter.control!.emitEvent({ type: 'conversation_cleared' });
      await vi.waitFor(() => expect(session.linkNote).toContain(b.path));
      await sessionManager.sendMessage('test-ask-rules', 'hi');
      expect(vi.mocked(handle.sendMessage).mock.lastCall![0].text).toContain('Note: rules v2.\nhi');
      await sessionManager.destroySession('test-ask-rules');
    } finally {
      vi.mocked(memory.conventionsDigest).mockImplementation(() => '');
      vi.mocked(memory.conventionsNote).mockImplementation(() => '');
    }
  });

  it('says it again after a /clear or a compaction, as the running prompt has no word of it', async () => {
    const { session, config } = await working('test-ask-clear', async () => true);
    const result = config.projectOperations!.link('b');
    await answer('test-ask-clear', 'Add it to this thread');
    await result;
    expect(session.linkNote ?? '').toBe('');
    mockAdapter.control!.emitEvent({ type: 'compact_boundary', trigger: 'auto', preTokens: 1 });
    await vi.waitFor(() => expect(session.linkNote).toContain(b.path));
    mockAdapter.control!.emitEvent({ type: 'conversation_cleared' });
    await vi.waitFor(() => expect(session.eventHistory).toHaveLength(0));
    // Once, not for each.
    expect(session.linkNote!.split('Note from Grove Bench').length).toBe(2);
    await sessionManager.destroySession('test-ask-clear');
  });

  it("refuses edits in a project's own folder as soon as the user has added it, mid-turn", async () => {
    const { config } = await working('test-manual-mid-turn');
    expect(config.protectedEditRoots).toEqual([]);
    await sessionManager.setLinked('test-manual-mid-turn', [b], 'Note: b is linked.\n');
    expect(config).toMatchObject({ protectedEditRoots: [b.repoPath], linkedWorktrees: [b.path] });
    await sessionManager.destroySession('test-manual-mid-turn');
  });

  it('gives one asked for by an agent that died since to the one in its place', async () => {
    const id = 'test-ask-restart';
    let made!: (made: unknown) => void;
    linkProject.make.mockReset().mockReturnValue(new Promise((r) => { made = r; }));
    const { config } = await working(id);
    const asked = config.projectOperations!.link('b').catch(() => {});
    await answer(id, 'Add it to this thread');
    await vi.waitFor(() => expect(linkProject.make).toHaveBeenCalled());
    await sessionManager.closeSession(id, undefined, { restarting: true });
    await sessionManager.createSession({ id, branch: 'feat', cwd: '/wt/a1', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    const session = sessionManager.getSession(id)!;
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());

    made({ link: b, links: [b], warning: 'npm install failed in b' });
    await asked;
    await vi.waitFor(() => expect(mockAdapter.lastConfig!.additionalDirectories).toEqual([b.path]));
    expect(session.linked).toEqual([b]);
    expect(session.linkNote).toContain(`${b.path}, on the same branch`);
    expect(session.linkNote).toContain('npm install failed in b');
    expect(session.eventHistory).toContainEqual(expect.objectContaining({ type: 'status', level: 'warning', message: 'npm install failed in b' }));
    await sessionManager.destroySession(id);
  });

  it('waits for a project being added before a deleted thread goes', async () => {
    const { session } = await working('test-ask-delete');
    linkProject.stop.mockImplementationOnce(async () => { expect(session.destroying).toBeFalsy(); });
    await sessionManager.destroySession('test-ask-delete');
    expect(linkProject.stop).toHaveBeenCalledWith('test-ask-delete');
  });

  it("asks about any git repository, the user's own projects or not, but not other threads' worktrees", async () => {
    const disk = await vi.importActual<typeof fs>('node:fs');
    const root = disk.realpathSync.native(disk.mkdtempSync(path.join(os.tmpdir(), 'grove-any-repo-')));
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });
    const other = path.join(root, 'other');
    disk.mkdirSync(other);
    git(other, 'init', '-q');
    git(other, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(other, 'worktree', 'add', '-q', path.join(root, 'grove-worktrees', 'x'));
    linkProject.others = [];
    linkProject.make.mockResolvedValue({ link: { ...b, repoPath: other }, links: [{ ...b, repoPath: other }] });
    const { config, session } = await working('test-any-repo', async () => true);
    expect(session.appendSystemPrompt).toContain('a git repository outside this project, call project_link (grove-projects) with its full path');
    const edit = (file: string) => config.beforeProjectEdit!([file], { toolUseId: 't1', tellsAgent: true });
    expect(await edit(path.join(root, 'grove-worktrees', 'x', 'a.ts'))).toBeNull();
    // This one is in the system's temporary folder, as a throwaway clone would be.
    expect(await edit(path.join(other, 'a.ts'))).toBeNull();
    const result = config.projectOperations!.link(other);
    await answer('test-any-repo', 'Add it to this thread');
    expect(await result).toContain(b.path);
    // Linked now: its own folder isn't to be edited, but a scratch worktree of it there may be.
    session.linked = [{ ...b, repoPath: other }];
    git(other, 'worktree', 'add', '-q', path.join(root, 'scratch'));
    expect(await edit(path.join(other, 'a.ts'))).toContain('make the edit there instead');
    expect(await edit(path.join(root, 'scratch', 'a.ts'))).toBeNull();
    expect(linkProject.make).toHaveBeenCalledWith(expect.anything(), other, { anyRepo: true });
    await sessionManager.destroySession('test-any-repo');
    disk.rmSync(root, { recursive: true, force: true });
  });

  it('offers nothing in a thread that can link no project', async () => {
    linkProject.others = null;
    const { config, session } = await working('test-ask-direct');
    expect(config.projectOperations).toBeUndefined();
    expect(config.beforeProjectEdit).toBeUndefined();
    expect(session.appendSystemPrompt ?? '').not.toContain('OTHER PROJECTS');
    await sessionManager.destroySession('test-ask-direct');
  });
});

describe('AgentSessionManager linked projects: what the review found', () => {
  async function started(id: string) {
    await sessionManager.createSession({ id, branch: 'feat', cwd: '/wt/a1', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    return sessionManager.getSession(id)!;
  }

  it('lets a turn that started during the link run to its end, then restarts with the new folder', async () => {
    await started('test-link-mid-turn');
    await sessionManager.sendMessage('test-link-mid-turn', 'Fix the PR checks');
    expect(sessionManager.isMidTurn('test-link-mid-turn')).toBe(true);
    const starts = mockAdapter.startCallCount;

    await sessionManager.setLinked('test-link-mid-turn', [{ repoPath: '/code/b', path: '/wt/b1', branch: 'feat' }], 'Note: b is linked.\n');
    await new Promise((r) => setTimeout(r, 30));
    expect(mockAdapter.startCallCount).toBe(starts);

    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
    expect(mockAdapter.lastConfig!.additionalDirectories).toEqual([path.resolve('/wt/b1')]);

    await sessionManager.destroySession('test-link-mid-turn');
  });

  it('waits for background agents too, and for the turn that reports on them', async () => {
    const session = await started('test-link-agents');
    const running = (tasks: string[]) => mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: tasks.map((taskId) => ({ taskId, taskType: 'local_agent', description: '' })) });
    running(['a1']);
    await vi.waitFor(() => expect(sessionManager.isWorking('test-link-agents')).toBe(true));
    const starts = mockAdapter.startCallCount;
    await sessionManager.setLinked('test-link-agents', [{ repoPath: '/code/b', path: '/wt/b1', branch: 'feat' }], 'Note: b is linked.\n');
    running([]);
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'It found two.', uuid: 'u1' });
    await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('assistant_text'));
    expect(mockAdapter.startCallCount).toBe(starts);
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));

    // One that is stopped, and nothing said about it.
    sessionManager.reportWaitMs = 20;
    try {
      running(['a2']);
      await vi.waitFor(() => expect(sessionManager.isWorking('test-link-agents')).toBe(true));
      await sessionManager.setLinked('test-link-agents', [], 'Note: b is gone.\n');
      expect(mockAdapter.startCallCount).toBe(starts + 1);
      running([]);
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 2));
    } finally {
      sessionManager.reportWaitMs = 30_000;
    }

    await sessionManager.destroySession('test-link-agents');
  });

  it('unlinks with the agent stopped, its process tree first, then starts it again without the folder', async () => {
    const session = await started('test-unlink-stopped');
    session.linked = [{ repoPath: '/code/b', path: '/wt/b1', branch: 'feat' }];
    const handle = session.queryHandle!;
    const kill = vi.spyOn(handle, 'killProcessTree');
    const starts = mockAdapter.startCallCount;
    let killedBeforeRemove = false;

    await sessionManager.unlinkStopped('test-unlink-stopped', async () => {
      killedBeforeRemove = kill.mock.calls.length > 0;
      return { linked: [], note: 'Note: b is gone.\n' };
    });

    expect(killedBeforeRemove).toBe(true);
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
    expect(mockAdapter.lastConfig!.additionalDirectories ?? []).toEqual([]);
    expect(session.linkNote).toBe('Note: b is gone.\n');

    await sessionManager.destroySession('test-unlink-stopped');
  });

  it("keeps the links and starts the agent again when the worktree can't be removed", async () => {
    const session = await started('test-unlink-fails');
    const linked = [{ repoPath: '/code/b', path: '/wt/b1', branch: 'feat' }];
    session.linked = linked;
    const starts = mockAdapter.startCallCount;

    await expect(sessionManager.unlinkStopped('test-unlink-fails', async () => { throw new Error('still in use'); })).rejects.toThrow('still in use');

    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
    expect(session.linked).toBe(linked);
    expect(session.linkNote ?? null).toBeNull();

    await sessionManager.destroySession('test-unlink-fails');
  });
});

describe('AgentSessionManager prompt suggestions', () => {
  // As the settings mock at the top of this file returns them.
  const baseSettings = () => ({ defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: [], workingDirectories: [], cavemanMode: 'off' });
  const withSuggestions = (on: boolean) => () => ({ ...baseSettings(), promptSuggestions: on });
  const sentSuggestions = (win: ReturnType<typeof makeMockWindow>) =>
    win._send.mock.calls.filter(([, event]: [string, AgentEvent]) => event?.type === 'prompt_suggestion');
  afterEach(() => {
    settingsMock.getSettings.mockImplementation(baseSettings);
  });

  it('asks the agent for them at start when the setting is on', async () => {
    settingsMock.getSettings.mockImplementation(withSuggestions(true));
    await sessionManager.createSession({ id: 'test-ps-start', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig!.promptSuggestions).toBe(true);

    await sessionManager.destroySession('test-ps-start');
  });

  it('passes on the agent\'s own suggestion after a turn, without keeping it in the history', async () => {
    settingsMock.getSettings.mockImplementation(withSuggestions(true));
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-ps-native', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    mockAdapter.control!.emitEvent({ type: 'prompt_suggestion', suggestion: 'Run the tests' });

    await vi.waitFor(() => expect(sentSuggestions(win)).toEqual([
      [`${IPC.AGENT_EVENT}:test-ps-native`, { type: 'prompt_suggestion', suggestion: 'Run the tests' }],
    ]));
    expect(sessionManager.getEventHistory('test-ps-native').some((e) => e.type === 'prompt_suggestion')).toBe(false);

    await sessionManager.destroySession('test-ps-native');
  });

  it('drops the agent\'s suggestion once the setting is turned off', async () => {
    settingsMock.getSettings.mockImplementation(withSuggestions(true));
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-ps-off', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    settingsMock.getSettings.mockImplementation(withSuggestions(false));
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    mockAdapter.control!.emitEvent({ type: 'prompt_suggestion', suggestion: 'Run the tests' });
    // An event after it, to know the loop got past the suggestion.
    mockAdapter.control!.emitEvent({ type: 'status', message: 'after' });

    await vi.waitFor(() => expect(sessionManager.getEventHistory('test-ps-off').some((e) => e.type === 'status' && e.message === 'after')).toBe(true));
    expect(sentSuggestions(win)).toEqual([]);

    await sessionManager.destroySession('test-ps-off');
  });

  it('drops the agent\'s suggestion for a turn the user stopped', async () => {
    settingsMock.getSettings.mockImplementation(withSuggestions(true));
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-ps-stop', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    // As interruptQuery leaves it for the turn's result.
    sessionManager.getSession('test-ps-stop')!.interrupting = true;
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    mockAdapter.control!.emitEvent({ type: 'prompt_suggestion', suggestion: 'Run the tests' });
    mockAdapter.control!.emitEvent({ type: 'status', message: 'after' });

    await vi.waitFor(() => expect(sessionManager.getEventHistory('test-ps-stop').some((e) => e.type === 'status' && e.message === 'after')).toBe(true));
    expect(sentSuggestions(win)).toEqual([]);

    await sessionManager.destroySession('test-ps-stop');
  });

  it('drops a suggestion that arrives once the next turn is under way', async () => {
    settingsMock.getSettings.mockImplementation(withSuggestions(true));
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-ps-late', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    // The next turn's reply has started.
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'Working on it', uuid: 'a1' });
    mockAdapter.control!.emitEvent({ type: 'prompt_suggestion', suggestion: 'Run the tests' });
    mockAdapter.control!.emitEvent({ type: 'status', message: 'after' });

    await vi.waitFor(() => expect(sessionManager.getEventHistory('test-ps-late').some((e) => e.type === 'status' && e.message === 'after')).toBe(true));
    expect(sentSuggestions(win)).toEqual([]);

    await sessionManager.destroySession('test-ps-late');
  });
});

describe('AgentSessionManager limits', () => {
  // As the settings mock at the top of this file returns them.
  const baseSettings = () => ({ defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: [], workingDirectories: [], cavemanMode: 'off' });
  afterEach(() => {
    settingsMock.getSettings.mockImplementation(baseSettings);
  });

  it('pauses before a tool call past the limit and stops the turn when the user stops', async () => {
    settingsMock.getSettings.mockImplementation(() => ({ ...baseSettings(), turnToolCallLimit: 1 }));
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-limit', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastConfig?.beforeToolUse).toBeDefined());
    const before = mockAdapter.lastConfig!.beforeToolUse!;

    await sessionManager.sendMessage('test-limit', 'go');
    await expect(before({ toolName: 'Bash', toolUseId: 'tu_1' })).resolves.toBe('continue');
    const second = before({ toolName: 'Bash', toolUseId: 'tu_2' });

    const request = sessionManager.getEventHistory('test-limit').find((e) => e.type === 'limit_request');
    expect(request).toMatchObject({ type: 'limit_request', limit: 'turnToolCalls', used: 1, reachedAt: 1 });
    expect(sessionManager.respondToLimit('test-limit', (request as { requestId: string }).requestId, 'stop')).toBe(true);
    await expect(second).resolves.toBe('stop');
    await vi.waitFor(() => expect(mockAdapter.lastHandle!.interrupt).toHaveBeenCalled());
    expect(sessionManager.getEventHistory('test-limit').find((e) => e.type === 'limit_resolved')).toMatchObject({ decision: 'stop' });

    await sessionManager.destroySession('test-limit');
  });

  it('adds what each turn cost to the thread\'s spend', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-spend', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false, totalCostUsd: 0.4, sessionCostUsd: 0.4 });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false, totalCostUsd: 0.1, sessionCostUsd: 0.5 });
    await vi.waitFor(() => expect(sessionManager.getSession('test-spend')!.limits.threadSpendUsd).toBeCloseTo(0.5));
    expect((await sessionManager.threadUsage('test-spend')).spendUsd).toBeCloseTo(0.5);
    // Saved after each turn, so a rewind or /clear can't lower it later.
    expect(worktreeManager.saveThreadLimits).toHaveBeenCalledWith('test-spend', { spendUsd: 0.4 });
    const last = vi.mocked(worktreeManager.saveThreadLimits).mock.calls.at(-1)!;
    expect(last[0]).toBe('test-spend');
    expect(last[1].spendUsd).toBeCloseTo(0.5);

    await sessionManager.destroySession('test-spend');
  });

  it('records each turn for the Usage dialog, stamped with when it ended', async () => {
    const win = makeMockWindow();
    usageLedger.records.length = 0;
    await sessionManager.createSession({ id: 'test-ledger', branch: 'feat/usage', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const models = [{ model: 'opus', input: 900, output: 40, costUsd: 0.4 }];
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false, totalCostUsd: 0.4, sessionCostUsd: 0.4, turnTokens: { input: 900, output: 40 }, durationMs: 1200, models });
    await vi.waitFor(() => expect(usageLedger.records).toHaveLength(1));
    const result = sessionManager.getEventHistory('test-ledger').find((e) => e.type === 'result');
    expect(result).toMatchObject({ at: expect.any(Number) });
    expect(usageLedger.records[0]).toEqual({
      at: (result as { at: number }).at, thread: 'test-ledger', repoPath: '/repo', title: 'feat/usage', agent: 'mock',
      usd: 0.4, tokens: { input: 900, output: 40 }, ms: 1200, models,
    });
    // Not in the manifest (the mock's is empty): shown as removed.
    expect((await sessionManager.usageSummary(null)).byThread).toEqual([expect.objectContaining({ thread: 'test-ledger', title: 'feat/usage', removed: true, usd: 0.4 })]);

    await sessionManager.destroySession('test-ledger');
  });

  it('gives the export every turn once older history is in, with threads named as they are now', async () => {
    const win = makeMockWindow();
    usageLedger.records.length = 0;
    await sessionManager.createSession({ id: 'test-export', branch: 'feat/usage', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    sessionManager.renameSession('test-export', 'Renamed');
    vi.mocked(worktreeManager.threadLabels).mockImplementation(async () => new Map([['test-export', { title: 'In the manifest', repoPath: '/repo', agent: 'mock' }]]));
    const older = { thread: 'test-export', agent: 'mock', usd: 1, tokens: { input: 1, output: 1 }, ms: 1, backfilled: true };
    usageLedger.settled.mockImplementationOnce(async () => { usageLedger.records.push(older); });

    const { records, labels } = await sessionManager.usageRecords();
    expect(records).toEqual([older]);
    expect(labels.get('test-export')?.title).toBe('Renamed');
    // As the dialog names it.
    expect((await sessionManager.usageSummary(null)).byThread[0]).toMatchObject({ title: 'Renamed', removed: false });

    vi.mocked(worktreeManager.threadLabels).mockResolvedValue(new Map());
    await sessionManager.destroySession('test-export');
  });

  it('saves how full the context is at each turn\'s end, for the meter of a thread opened again', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-context', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    vi.mocked(worktreeManager.saveContextUsage).mockClear();
    mockAdapter.control!.emitEvent({ type: 'usage', inputTokens: 10, outputTokens: 5, cacheReadTokens: 40_000, cacheCreationTokens: 2_000 });
    await vi.waitFor(() => expect(sessionManager.getSession('test-context')!.contextUsage).toMatchObject({ inputTokens: 10 }));
    // Not on every reply: a turn has dozens.
    expect(worktreeManager.saveContextUsage).not.toHaveBeenCalled();
    mockAdapter.control!.emitEvent({ type: 'usage', inputTokens: 12, outputTokens: 5, cacheReadTokens: 42_000, cacheCreationTokens: 1_000 });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false, contextWindow: 1_000_000 });
    const figures = { inputTokens: 12, cacheReadTokens: 42_000, cacheCreationTokens: 1_000, contextWindow: 1_000_000, windowModel: sessionManager.getSession('test-context')!.model };
    await vi.waitFor(() => expect(worktreeManager.saveContextUsage).toHaveBeenCalledWith('test-context', figures));
    expect(await sessionManager.contextUsage('test-context')).toEqual(figures);

    // A turn with the same figures isn't saved again.
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false, contextWindow: 1_000_000 });
    await vi.waitFor(() => expect(sessionManager.getEventHistory('test-context').filter((e) => e.type === 'result')).toHaveLength(2));
    expect(worktreeManager.saveContextUsage).toHaveBeenCalledTimes(1);

    // A compaction's count comes with no reply after it: saved at once.
    mockAdapter.control!.emitEvent({ type: 'usage', inputTokens: 9_000, outputTokens: 0, noCacheSplit: true });
    await vi.waitFor(() => expect(worktreeManager.saveContextUsage).toHaveBeenLastCalledWith('test-context', {
      inputTokens: 9_000, cacheReadTokens: 0, cacheCreationTokens: 0, noCacheSplit: true, contextWindow: 1_000_000, windowModel: figures.windowModel,
    }));

    // /clear empties the context: forgotten, here and in the manifest.
    sessionManager.clearEventHistory('test-context');
    expect(worktreeManager.saveContextUsage).toHaveBeenLastCalledWith('test-context', null);
    expect(sessionManager.getSession('test-context')!.contextUsage).toBeNull();

    await sessionManager.destroySession('test-context');
  });

  it('logs what the context holds after the first turn of each agent start, with Grove\'s prompt parts', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-breakdown', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const getContextBreakdown = vi.fn(async () => ({
      model: 'opus', totalTokens: 20_000, maxTokens: 200_000,
      categories: [{ name: 'System prompt', tokens: 4_000, deferred: false }],
      memoryFiles: [], mcpServers: [],
    }));
    mockAdapter.lastHandle!.getContextBreakdown = getContextBreakdown;
    vi.mocked(logger.info).mockClear();
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(sessionManager.getEventHistory('test-breakdown').filter((e) => e.type === 'result')).toHaveLength(2));
    const tagged = () => vi.mocked(logger.info).mock.calls.map(([l]) => String(l)).filter((l) => l.startsWith('[token-usage] thread test-breakdown:'));
    await vi.waitFor(() => expect(tagged().length).toBeGreaterThan(1));
    // After the first turn of a new conversation, not every turn.
    expect(getContextBreakdown).toHaveBeenCalledTimes(1);
    // Each line logged on its own, so each carries the tag.
    expect(tagged()[0]).toContain("new conversation's context after its first turn on opus: 20,000 of 200,000 tokens");
    expect(tagged()).toContainEqual(expect.stringContaining('System prompt: 4,000'));
    expect(tagged()).toContainEqual(expect.stringMatching(/Grove's system prompt addition: path rules [\d,]+ chars/));

    await sessionManager.destroySession('test-breakdown');
  });

  it('logs no context breakdown for a resumed conversation, whose first turn holds the whole thread', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-breakdown-resumed', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
      resumeSessionId: 'mock-session-id',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const getContextBreakdown = vi.fn(async () => ({ model: 'opus', totalTokens: 1, maxTokens: 2, categories: [], memoryFiles: [], mcpServers: [] }));
    mockAdapter.lastHandle!.getContextBreakdown = getContextBreakdown;
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(sessionManager.getEventHistory('test-breakdown-resumed').filter((e) => e.type === 'result')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(getContextBreakdown).not.toHaveBeenCalled();

    await sessionManager.destroySession('test-breakdown-resumed');
  });

  it('starts from the saved figures, so a close mid-turn keeps the context window', async () => {
    const saved = { inputTokens: 3, cacheReadTokens: 80_000, cacheCreationTokens: 500, contextWindow: 200_000 };
    vi.mocked(worktreeManager.getContextUsage).mockResolvedValueOnce(saved);
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-context-seed', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    await vi.waitFor(() => expect(sessionManager.getSession('test-context-seed')!.contextUsage).toEqual(saved));
    vi.mocked(worktreeManager.saveContextUsage).mockClear();

    // A reply, then the thread closes before the turn's result.
    mockAdapter.control!.emitEvent({ type: 'usage', inputTokens: 20, outputTokens: 1, cacheReadTokens: 81_000, cacheCreationTokens: 0 });
    await vi.waitFor(() => expect(sessionManager.getSession('test-context-seed')!.contextUsage).toMatchObject({ inputTokens: 20 }));
    await sessionManager.destroySession('test-context-seed');
    // Written before the close finished.
    expect(worktreeManager.saveContextUsage).toHaveBeenCalledWith('test-context-seed', {
      inputTokens: 20, cacheReadTokens: 81_000, cacheCreationTokens: 0, contextWindow: 200_000,
    });
  });

  it('answers a closed thread\'s context figures from the manifest', async () => {
    const saved = { inputTokens: 3, cacheReadTokens: 80_000, cacheCreationTokens: 500, contextWindow: 200_000 };
    vi.mocked(worktreeManager.getContextUsage).mockResolvedValueOnce(saved);
    expect(await sessionManager.contextUsage('not-open')).toEqual(saved);
    expect(worktreeManager.getContextUsage).toHaveBeenCalledWith('not-open');
    vi.mocked(worktreeManager.getContextUsage).mockRejectedValueOnce(new Error('unreadable'));
    expect(await sessionManager.contextUsage('not-open')).toBeNull();
  });

  it('adds up each turn\'s tokens for the thread and saves them, even with no cost', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-tokens', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    vi.mocked(worktreeManager.saveThreadLimits).mockClear();
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false, turnTokens: { input: 1000, output: 50 } });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false, turnTokens: { input: 300, output: 20 } });
    await vi.waitFor(() => expect(sessionManager.getSession('test-tokens')!.limits.threadTokens).toEqual({ input: 1300, output: 70 }));
    expect(await sessionManager.threadUsage('test-tokens')).toEqual({ spendUsd: 0, tokens: { input: 1300, output: 70 } });
    expect(worktreeManager.saveThreadLimits).toHaveBeenLastCalledWith('test-tokens', { spendUsd: 0, tokens: { input: 1300, output: 70 } });

    await sessionManager.destroySession('test-tokens');
  });

  it('starts a resumed thread\'s tokens from what was saved', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-tokens-resumed', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
      savedLimits: { spendUsd: 0, tokens: { input: 5000, output: 200 } },
    });
    expect(sessionManager.getSession('test-tokens-resumed')!.limits.threadTokens).toEqual({ input: 5000, output: 200 });

    await sessionManager.destroySession('test-tokens-resumed');
  });

  it('says to a resumed agent that its instructions are due until it has kept a message', async () => {
    const id = 'test-instructions-due';
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    // A new session gets them anyway.
    expect(mockAdapter.lastConfig?.repeatInstructions).toBe(false);

    /** A turn that ends as `result` says, then a new agent process. */
    const turnThenRestart = async (more: { promptDropped?: true }) => {
      const starts = mockAdapter.startCallCount;
      mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'mock-model', tools: [] });
      await sessionManager.sendMessage(id, 'go');
      const results = () => sessionManager.getEventHistory(id).filter((e) => e.type === 'result').length;
      const before = results();
      mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false, ...more });
      await vi.waitFor(() => expect(results()).toBe(before + 1));
      await sessionManager.stopQuery(id);
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
      return mockAdapter.lastConfig;
    };
    expect(await turnThenRestart({ promptDropped: true })).toMatchObject({ resumeSessionId: 'mock-session-id', repeatInstructions: true });
    expect(await turnThenRestart({})).toMatchObject({ resumeSessionId: 'mock-session-id', repeatInstructions: false });

    await sessionManager.destroySession(id);
  });

  it('tells a resumed conversation the running totals it had reached', async () => {
    const id = 'test-tokens-restart';
    const win = makeMockWindow();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'mock-model', tools: [] });
    mockAdapter.control!.emitEvent({
      type: 'result', subtype: 'success', isError: false,
      totalCostUsd: 0.2, sessionCostUsd: 0.2, turnTokens: { input: 900, output: 40 }, sessionTokens: { input: 900, output: 40 },
    });
    await new Promise((r) => setTimeout(r, 20));

    await sessionManager.stopQuery(id);
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    expect(mockAdapter.lastConfig?.resumeSessionId).toBe('mock-session-id');
    expect(mockAdapter.lastConfig?.priorCostUsd).toBe(0.2);
    expect(mockAdapter.lastConfig?.priorTokens).toEqual({ input: 900, output: 40 });

    await sessionManager.destroySession(id);
  });

  it('counts a turn cut short when its agent is ended, however it is', async () => {
    const ways: [string, (id: string) => Promise<unknown>][] = [
      ['stop', (id) => sessionManager.stopQuery(id, undefined, { killTree: true })],
      ['restart', (id) => sessionManager.stopQuery(id)],
      ['close', (id) => sessionManager.closeSession(id)],
    ];
    for (const [way, end] of ways) {
      const id = `test-cut-short-${way}`;
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
      await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
      await sessionManager.sendMessage(id, 'go');
      const { limits, queryHandle } = sessionManager.getSession(id)!;
      const kill = vi.spyOn(queryHandle!, 'killProcessTree');
      let killedFirst = false;
      queryHandle!.unreportedUsage = () => {
        killedFirst = kill.mock.calls.length > 0; // it can only say while it runs
        return Promise.resolve({ totalCostUsd: 0.3, sessionCostUsd: 0.5, turnTokens: { input: 900, output: 40 } });
      };
      usageLedger.records = [];
      await end(id);
      expect(killedFirst).toBe(false);
      expect(usageLedger.records).toEqual([expect.objectContaining({ thread: id, usd: 0.3, tokens: { input: 900, output: 40 } })]);
      expect(usageLedger.records[0]).not.toHaveProperty('betweenTurns');
      expect(limits.threadSpendUsd).toBe(0.3);
      await sessionManager.destroySession(id);
    }
  });

  it("doesn't wait long on a Stop for what the turn cost, and lets the agent run nothing meanwhile", async () => {
    const id = 'test-stop-slow-usage';
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    await sessionManager.sendMessage(id, 'go');
    const before = mockAdapter.lastConfig!.beforeToolUse!;
    const { queryHandle } = sessionManager.getSession(id)!;
    const kill = vi.spyOn(queryHandle!, 'killProcessTree');
    let answer!: (used: { totalCostUsd: number; sessionCostUsd: number }) => void;
    queryHandle!.unreportedUsage = () => new Promise((resolve) => { answer = resolve; });
    await expect(before({ toolName: 'Bash', toolUseId: 'tu_1' })).resolves.toBe('continue');
    usageLedger.records = [];

    const stopped = sessionManager.stopQuery(id, undefined, { killTree: true });
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(kill).not.toHaveBeenCalled();
    await expect(before({ toolName: 'Bash', toolUseId: 'tu_2' })).resolves.toBe('stop');
    await stopped;
    expect(kill).toHaveBeenCalled();
    // An answer that only just made it still counts.
    answer({ totalCostUsd: 0.3, sessionCostUsd: 0.5 });
    await vi.waitFor(() => expect(usageLedger.records).toEqual([expect.objectContaining({ thread: id, usd: 0.3 })]));

    // The agent that took over runs its tools.
    await vi.waitFor(() => expect(mockAdapter.lastConfig!.beforeToolUse).not.toBe(before));
    await expect(mockAdapter.lastConfig!.beforeToolUse!({ toolName: 'Bash', toolUseId: 'tu_3' })).resolves.toBe('continue');
    await sessionManager.destroySession(id);
  });

  it('counts what an idle agent used after its last turn when it sleeps, and sleeps when it can\'t say', async () => {
    const id = 'test-between-turns';
    usageLedger.records = [];
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    sessionManager.getSession(id)!.queryHandle!.unreportedUsage = () => Promise.resolve({ totalCostUsd: 0.01, sessionCostUsd: 0.5, turnTokens: { input: 10, output: 1 } });
    expect(await sessionManager.sleepSession(id)).toBe(true);
    expect(usageLedger.records).toEqual([expect.objectContaining({ usd: 0.01, betweenTurns: true, ms: 0 })]);

    sessionManager.wakeSession(id);
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    sessionManager.getSession(id)!.queryHandle!.unreportedUsage = () => Promise.reject(new Error('the process is gone'));
    expect(await sessionManager.sleepSession(id)).toBe(true);
    expect(usageLedger.records).toHaveLength(1);
    await sessionManager.destroySession(id);
  });

  it('starts a resumed thread\'s spend and allowance from what was saved when it last ran', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-spend-resumed', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
      savedLimits: { spendUsd: 2.5, allowanceUsd: 5 },
    });
    expect(sessionManager.getSession('test-spend-resumed')!.limits).toMatchObject({ threadSpendUsd: 2.5, threadAllowanceUsd: 5 });
    expect((await sessionManager.threadUsage('test-spend-resumed')).spendUsd).toBe(2.5);

    await sessionManager.destroySession('test-spend-resumed');
  });

  it('saves the spend before /clear cuts the turns it came from', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-spend-clear', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
      savedLimits: { spendUsd: 0.75 },
    });
    vi.mocked(worktreeManager.saveThreadLimits).mockClear();
    sessionManager.clearEventHistory('test-spend-clear');
    expect(worktreeManager.saveThreadLimits).toHaveBeenCalledWith('test-spend-clear', { spendUsd: 0.75 });

    await sessionManager.destroySession('test-spend-clear');
  });

  it('saves the allowance when the user lets the thread past its spend limit', async () => {
    settingsMock.getSettings.mockImplementation(() => ({ ...baseSettings(), threadSpendLimitUsd: 1 }));
    try {
      const win = makeMockWindow();
      await sessionManager.createSession({
        id: 'test-spend-allow', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
        savedLimits: { spendUsd: 1.5 },
      });
      await vi.waitFor(() => expect(mockAdapter.lastConfig?.beforeToolUse).toBeDefined());
      await sessionManager.sendMessage('test-spend-allow', 'go');
      const call = mockAdapter.lastConfig!.beforeToolUse!({ toolName: 'Bash', toolUseId: 'tu_1' });
      const request = sessionManager.getEventHistory('test-spend-allow').find((e) => e.type === 'limit_request');
      expect(request).toMatchObject({ limit: 'threadSpend' });

      // Changed while the thread waits: Continue goes by the limit as it is now.
      settingsMock.getSettings.mockImplementation(() => ({ ...baseSettings(), threadSpendLimitUsd: 2 }));
      vi.mocked(worktreeManager.saveThreadLimits).mockClear();
      sessionManager.respondToLimit('test-spend-allow', (request as { requestId: string }).requestId, 'continue');
      await expect(call).resolves.toBe('continue');
      expect(worktreeManager.saveThreadLimits).toHaveBeenCalledWith('test-spend-allow', { spendUsd: 1.5, allowanceUsd: 3.5, allowedAt: 2 });

      await sessionManager.destroySession('test-spend-allow');
    } finally {
      settingsMock.getSettings.mockImplementation(baseSettings);
    }
  });

  it('gives a thread that isn\'t loaded its saved total when its history adds up to less', async () => {
    vi.mocked(worktreeManager.getThreadLimits).mockResolvedValueOnce({ spendUsd: 2.5 });
    expect((await sessionManager.threadUsage('test-spend-closed')).spendUsd).toBe(2.5);
  });

  it('falls back to the history when the saved total can\'t be read', async () => {
    vi.mocked(worktreeManager.getThreadLimits).mockRejectedValueOnce(new Error('EBUSY'));
    expect((await sessionManager.threadUsage('test-spend-unreadable')).spendUsd).toBe(0);
  });

  it('adds up the spend of a thread that isn\'t loaded and has no saved total from its history', async () => {
    const content = [
      { type: 'result', subtype: 'success', isError: false, totalCostUsd: 0.25, sessionCostUsd: 0.25 },
      { type: 'user_message', text: 'and again' },
      { type: 'result', subtype: 'success', isError: false, totalCostUsd: 0.5, sessionCostUsd: 0.75 },
      // From before results carried a running total: not counted.
      { type: 'result', subtype: 'success', isError: false, totalCostUsd: 9 },
    ].map((e) => JSON.stringify(e)).join('\n') + '\n';
    vi.mocked(fs.statSync).mockImplementation(() => ({ mtimeMs: 1, size: content.length }) as fs.Stats);
    vi.mocked(fs.readFileSync).mockImplementation(() => content);
    try {
      expect((await sessionManager.threadUsage('test-spend-saved')).spendUsd).toBeCloseTo(0.75);
    } finally {
      vi.mocked(fs.statSync).mockImplementation(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); });
      vi.mocked(fs.readFileSync).mockImplementation(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); });
    }
  });

  it('gives no spend for a thread with no saved history', async () => {
    expect((await sessionManager.threadUsage('test-spend-none')).spendUsd).toBe(0);
  });

  it('settles a limit question when the user clicks Stop', async () => {
    settingsMock.getSettings.mockImplementation(() => ({ ...baseSettings(), turnToolCallLimit: 1 }));
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-limit-stop', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastConfig?.beforeToolUse).toBeDefined());
    const before = mockAdapter.lastConfig!.beforeToolUse!;
    await sessionManager.sendMessage('test-limit-stop', 'go');
    await before({ toolName: 'Bash', toolUseId: 'tu_1' });
    const waiting = before({ toolName: 'Bash', toolUseId: 'tu_2' });

    await sessionManager.interruptQuery('test-limit-stop');
    await expect(waiting).resolves.toBe('stop');
    expect(sessionManager.getSession('test-limit-stop')!.limits.pending).toBeNull();

    await sessionManager.destroySession('test-limit-stop');
  });

  /** A thread at its limit of one tool call, its turn over and a subagent and
   *  a dev server running in the background. */
  async function agentLeftRunning(id: string) {
    settingsMock.getSettings.mockImplementation(() => ({ ...baseSettings(), turnToolCallLimit: 1 }));
    const win = makeMockWindow();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastConfig?.beforeToolUse).toBeDefined());
    const before = mockAdapter.lastConfig!.beforeToolUse!;
    await sessionManager.sendMessage(id, 'go');
    await before({ toolName: 'Agent', toolUseId: 'tu_agent' });
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [
      { taskId: 'a1', taskType: 'local_agent', description: 'Explore' },
      { taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' },
    ] });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(sessionManager.isMidTurn(id)).toBe(false));
    return { win, before };
  }

  it('asks about a background subagent after its turn ended, and stops that when the user stops', async () => {
    const { win, before } = await agentLeftRunning('test-limit-agent');
    const call = before({ toolName: 'Bash', toolUseId: 'tu_s1' });
    const request = sessionManager.getEventHistory('test-limit-agent').find((e) => e.type === 'limit_request');
    expect(request).toMatchObject({ limit: 'turnToolCalls', used: 1 });
    win._send.mockClear();
    sessionManager.respondToLimit('test-limit-agent', (request as { requestId: string }).requestId, 'stop');
    await expect(call).resolves.toBe('stop');

    // Not the dev server, and nothing to interrupt.
    expect(vi.mocked(mockAdapter.lastHandle!.stopTask!).mock.calls).toEqual([['a1']]);
    expect(mockAdapter.lastHandle!.interrupt).not.toHaveBeenCalled();
    // The window hears the stop is over, as after an interrupt.
    expect(win._send).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ type: 'mode_sync' }), expect.any(Number));

    await sessionManager.destroySession('test-limit-agent');
  });

  it('carries the count on into the turn the agent starts to report on them, past an empty one', async () => {
    await agentLeftRunning('test-limit-report');
    const { limits } = sessionManager.getSession('test-limit-report')!;
    const counted = limits.turn;
    expect(counted?.toolIds.size).toBe(1);
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [] });
    mockAdapter.control!.emitEvent({ type: 'turn_started' });
    await vi.waitFor(() => expect(sessionManager.isMidTurn('test-limit-report')).toBe(true));
    expect(limits.turn).toBe(counted);
    mockAdapter.control!.emitEvent({ type: 'turn_empty' });
    await vi.waitFor(() => expect(sessionManager.isMidTurn('test-limit-report')).toBe(false));
    mockAdapter.control!.emitEvent({ type: 'turn_started' });
    await vi.waitFor(() => expect(sessionManager.isMidTurn('test-limit-report')).toBe(true));
    expect(limits.turn).toBe(counted);
    // The one after that is a new turn.
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(sessionManager.isMidTurn('test-limit-report')).toBe(false));
    expect(limits.turn).toBeNull();

    await sessionManager.destroySession('test-limit-report');
  });

  it('takes the question back when the subagent that asked is stopped, and the thread goes on', async () => {
    const { before } = await agentLeftRunning('test-limit-withdrawn');
    const stopped = new AbortController();
    const call = before({ toolName: 'Bash', toolUseId: 'tu_s1' }, stopped.signal);
    stopped.abort();
    await expect(call).resolves.toBe('stop');
    expect(sessionManager.getEventHistory('test-limit-withdrawn').at(-1)).toMatchObject({ type: 'limit_resolved', reason: 'withdrawn' });
    expect(mockAdapter.lastHandle!.stopTask).not.toHaveBeenCalled();
    expect(mockAdapter.lastHandle!.interrupt).not.toHaveBeenCalled();
    expect(sessionManager.getSession('test-limit-withdrawn')!.limits.stopped).toBe(false);

    await sessionManager.destroySession('test-limit-withdrawn');
  });

  it('stops the background subagents with the turn at a limit', async () => {
    const { before } = await agentLeftRunning('test-limit-both');
    await sessionManager.sendMessage('test-limit-both', 'and this');
    await before({ toolName: 'Bash', toolUseId: 'tu_1' });
    void before({ toolName: 'Bash', toolUseId: 'tu_2' });
    const request = sessionManager.getEventHistory('test-limit-both').find((e) => e.type === 'limit_request');
    sessionManager.respondToLimit('test-limit-both', (request as { requestId: string }).requestId, 'stop');
    await vi.waitFor(() => expect(mockAdapter.lastHandle!.interrupt).toHaveBeenCalled());
    expect(mockAdapter.lastHandle!.stopTask).toHaveBeenCalledWith('a1');

    await sessionManager.destroySession('test-limit-both');
  });
});

describe('AgentSessionManager.respondToPermission()', () => {
  it('returns false for non-existent session', () => {
    const result = sessionManager.respondToPermission('nonexistent', {
      requestId: 'perm_1',
      behavior: 'allow',
    });
    expect(result).toBe(false);
  });

  it('resolves a pending permission with allow and emits permission_resolved', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-perm',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    // Trigger a permission request through the adapter's handler
    let permResponse: PermissionResponse | null = null;
    const permPromise = mockAdapter.control!.permissionHandler!({
      requestId: 'adapter_1',
      toolName: 'Bash',
      toolUseId: 'tu_1',
      toolInput: { command: 'ls' },
    }).then((r) => { permResponse = r; });

    // Wait for the permission_request event to arrive
    await new Promise((r) => setTimeout(r, 50));

    // Find the requestId that the session manager assigned
    const session = sessionManager.getSession('test-perm');
    const pendingIds = [...session!.pendingPermissions.keys()];
    expect(pendingIds).toHaveLength(1);
    const requestId = pendingIds[0];

    // Resolve it
    const resolved = sessionManager.respondToPermission('test-perm', {
      requestId,
      behavior: 'allow',
    });
    expect(resolved).toBe(true);

    await permPromise;
    expect(permResponse).toMatchObject({ behavior: 'allow' });

    // Should have emitted permission_resolved
    const history = sessionManager.getEventHistory('test-perm');
    const resolvedEvents = history.filter((e) => e.type === 'permission_resolved');
    expect(resolvedEvents.length).toBeGreaterThanOrEqual(1);
    expect(resolvedEvents[resolvedEvents.length - 1]).toMatchObject({
      type: 'permission_resolved',
      requestId,
      decision: 'allow',
    });

    await sessionManager.destroySession('test-perm');
  });

  it('carries the deny message on permission_resolved so question answers replay', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-perm-msg',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    const permPromise = mockAdapter.control!.permissionHandler!({
      requestId: 'adapter_q',
      toolName: 'AskUserQuestion',
      toolUseId: 'tu_q',
      toolInput: { questions: [] },
    });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-perm-msg');
    const requestId = [...session!.pendingPermissions.keys()][0];

    expect(sessionManager.respondToPermission('test-perm-msg', {
      requestId,
      behavior: 'deny',
      message: 'Option B',
    })).toBe(true);
    await permPromise;

    const history = sessionManager.getEventHistory('test-perm-msg');
    const resolved = history.filter((e) => e.type === 'permission_resolved');
    expect(resolved[resolved.length - 1]).toMatchObject({
      requestId,
      decision: 'deny',
      message: 'Option B',
    });

    await sessionManager.destroySession('test-perm-msg');
  });

  it('denies an unanswered request after the timeout and says it timed out', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-perm-timeout',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    vi.useFakeTimers();
    try {
      const permPromise = mockAdapter.control!.permissionHandler!({
        requestId: 't1',
        toolName: 'Bash',
        toolUseId: 'tu_timeout',
        toolInput: { command: 'npm test' },
      });
      await vi.advanceTimersByTimeAsync(PERMISSION_TIMEOUT_MINUTES * 60 * 1000);
      await expect(permPromise).resolves.toMatchObject({ behavior: 'deny' });
    } finally {
      vi.useRealTimers();
    }

    const resolved = sessionManager.getEventHistory('test-perm-timeout').filter((e) => e.type === 'permission_resolved');
    expect(resolved[resolved.length - 1]).toMatchObject({ decision: 'deny', reason: 'timeout' });

    await sessionManager.destroySession('test-perm-timeout');
  });

  it('adds tool to alwaysAllowedTools on allowAlways', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-always',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    void mockAdapter.control!.permissionHandler!({
      requestId: 'a1',
      toolName: 'Bash',
      toolUseId: 'tu_2',
      toolInput: {},
      toolCategory: 'bash',
    });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-always');
    const requestId = [...session!.pendingPermissions.keys()][0];

    await sessionManager.respondToPermission('test-always', {
      requestId,
      behavior: 'allowAlways',
    });

    expect(session!.alwaysAllowedTools.has('Bash')).toBe(true);

    await sessionManager.destroySession('test-always');
  });

  it('keeps "Allow all edits" to what Edit mode covers', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-always-edit',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    const answer = mockAdapter.control!.permissionHandler!({
      requestId: 'a1',
      toolName: 'Edit',
      toolUseId: 'tu_2',
      toolInput: {},
      toolCategory: 'edit',
    });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-always-edit');
    const requestId = [...session!.pendingPermissions.keys()][0];

    await sessionManager.respondToPermission('test-always-edit', {
      requestId,
      behavior: 'allowAlways',
    });

    // This edit runs; the window switches the thread to Edit mode for the rest.
    await expect(answer).resolves.toMatchObject({ behavior: 'allow' });
    expect(session!.alwaysAllowedTools.size).toBe(0);

    await sessionManager.destroySession('test-always-edit');
  });

  it('returns false for already-resolved permission', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-double',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    void mockAdapter.control!.permissionHandler!({
      requestId: 'a1',
      toolName: 'Bash',
      toolUseId: 'tu_3',
      toolInput: {},
    });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-double');
    const requestId = [...session!.pendingPermissions.keys()][0];

    // First resolve succeeds
    expect(sessionManager.respondToPermission('test-double', { requestId, behavior: 'allow' })).toBe(true);
    // Second resolve fails (already resolved)
    expect(sessionManager.respondToPermission('test-double', { requestId, behavior: 'allow' })).toBe(false);

    await sessionManager.destroySession('test-double');
  });
});

describe("a project's own agent settings", () => {
  const runs = (id: string) => ({ entries: [{ text: 'Hook (SessionStart): node x.js', id, folder: '/repo' }], fingerprint: id });
  const setRuns = (value: ReturnType<typeof runs> | null) => { (mockAdapter as AgentAdapter).projectRuns = vi.fn(() => Promise.resolve(value)); };
  const open = (id: string) => {
    const win = makeMockWindow();
    const created = sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    return { win, created };
  };
  const events = (win: ReturnType<typeof makeMockWindow>) => win._send.mock.calls.map(([, e]: [string, AgentEvent]) => e);
  const questions = (win: ReturnType<typeof makeMockWindow>) => events(win).filter((e: AgentEvent) => e?.type === 'permission_request');
  const asked = async (id: string) => {
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.pendingPermissions.size).toBe(1));
    return [...sessionManager.getSession(id)!.pendingPermissions.keys()][0];
  };
  const answer = async (id: string, message: string) => sessionManager.respondToPermission(id, { requestId: await asked(id), behavior: 'deny', message });

  it('starts at once when they run nothing', async () => {
    setRuns(null);
    const { win } = open('trust-none');
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(false);
    expect(questions(win)).toEqual([]);
    await sessionManager.destroySession('trust-none');
  });

  it('are asked about before the agent starts, once per project', async () => {
    setRuns(runs('ask-1'));
    const { win } = open('trust-ask');
    await asked('trust-ask');
    expect(mockAdapter.startCallCount).toBe(0);
    expect(questions(win)).toEqual([expect.objectContaining({ toolName: 'GroveProjectSettings', toolCategory: 'question' })]);

    // A message sent meanwhile waits for the start.
    const sent = sessionManager.sendMessage('trust-ask', 'hello');
    await answer('trust-ask', 'Use them');
    await sent;
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(false);
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenCalledOnce();
    await sessionManager.destroySession('trust-ask');

    const second = open('trust-ask-2');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(false);
    expect(questions(second.win)).toEqual([]);
    await sessionManager.destroySession('trust-ask-2');

    // Changed since: asked again.
    setRuns(runs('ask-2'));
    open('trust-ask-3');
    await answer('trust-ask-3', 'Start without them');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(3));
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(true);
    await sessionManager.destroySession('trust-ask-3');
  });

  it('are asked about again when they changed while the question was open', async () => {
    setRuns(runs('open-1'));
    const { win } = open('trust-open');
    await asked('trust-open');
    setRuns(runs('open-2'));
    await answer('trust-open', 'Use them');
    await vi.waitFor(() => expect(questions(win)).toHaveLength(2));
    expect(mockAdapter.startCallCount).toBe(0);
    await answer('trust-open', 'Start without them');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(true);
    await sessionManager.destroySession('trust-open');
  });

  it('are used once you say so, even when the answer cannot be saved', async () => {
    setRuns(runs('unsaved'));
    const { win } = open('trust-unsaved');
    await answer('trust-unsaved', 'Use them');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(false);
    expect(questions(win)).toHaveLength(1);
    await sessionManager.destroySession('trust-unsaved');
  });

  it('are left out when the thread is stopped instead of answering, and asked about in the next thread', async () => {
    setRuns(runs('stop-1'));
    open('trust-stop');
    await asked('trust-stop');
    await sessionManager.interruptQuery('trust-stop');
    await vi.waitFor(() => expect(sessionManager.getSession('trust-stop')?.queryHandle).toBeTruthy());
    expect(mockAdapter.startCallCount).toBe(1);
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(true);
    await sessionManager.destroySession('trust-stop');

    open('trust-stop-2');
    await asked('trust-stop-2');
    await sessionManager.destroySession('trust-stop-2');
  });

  it('are asked about again when the user wants to change the answer', async () => {
    setRuns(runs('again-1'));
    open('trust-again');
    await answer('trust-again', 'Start without them');
    await vi.waitFor(() => expect(sessionManager.getSession('trust-again')?.queryHandle).toBeTruthy());
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(true);

    expect(await sessionManager.askProjectSettingsAgain('trust-again')).toBe(true);
    await answer('trust-again', 'Use them');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(false);

    // Nothing to ask about: the agent goes on.
    setRuns(null);
    expect(await sessionManager.askProjectSettingsAgain('trust-again')).toBe(false);
    expect(mockAdapter.startCallCount).toBe(2);
    await sessionManager.destroySession('trust-again');
  });

  it('do not hold up closing a thread that waits for the answer', async () => {
    setRuns(runs('close-1'));
    open('trust-close');
    await asked('trust-close');
    const started = performance.now();
    await sessionManager.destroySession('trust-close');
    expect(performance.now() - started).toBeLessThan(sessionManager.agentStartWaitMs / 2);
    expect(mockAdapter.startCallCount).toBe(0);
  });

  it('leave the thread as it is when a /clear is refused over them and the agent restarts', async () => {
    setRuns(null);
    const { win } = open('trust-clear');
    await vi.waitFor(() => expect(sessionManager.getSession('trust-clear')?.queryHandle).toBeTruthy());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'mock-model', tools: [] });
    await sessionManager.sendMessage('trust-clear', 'keep me');
    await sessionManager.sendMessage('trust-clear', '/clear');

    setRuns(runs('clear-1'));
    expect(await mockAdapter.lastConfig!.onProjectSettingsChange!()).toBe(false);
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'error_during_execution', isError: true, errors: ['not cleared'] });
    await answer('trust-clear', 'Use them');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    expect(mockAdapter.lastConfig!.resumeSessionId).toBe('mock-session-id');
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'mock-model', tools: [] });
    await vi.waitFor(() => expect(events(win).filter((e: AgentEvent) => e?.type === 'system_init')).toHaveLength(2));

    expect(events(win).some((e: AgentEvent) => e?.type === 'conversation_cleared')).toBe(false);
    expect(sessionManager.getEventHistory('trust-clear')).toContainEqual(expect.objectContaining({ type: 'user_message', text: 'keep me' }));
    await sessionManager.destroySession('trust-clear');
  });

  it('restart the agent to ask when they change under it', async () => {
    setRuns(null);
    const { win } = open('trust-change');
    await vi.waitFor(() => expect(sessionManager.getSession('trust-change')?.queryHandle).toBeTruthy());
    const changed = mockAdapter.lastConfig!.onProjectSettingsChange!;
    expect(await changed()).toBe(true);

    setRuns(runs('change-1'));
    expect(await changed()).toBe(false);
    expect(await changed()).toBe(false);
    const warnings = events(win).filter((e: AgentEvent) => e?.type === 'status' && e.level === 'warning');
    expect(warnings).toEqual([expect.objectContaining({ message: expect.stringContaining('changed') })]);
    await answer('trust-change', 'Use them');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    expect(mockAdapter.lastConfig!.skipProjectSettings).toBe(false);
    // Cleared now, so a later change to the same is let through.
    expect(await mockAdapter.lastConfig!.onProjectSettingsChange!()).toBe(true);
    await sessionManager.destroySession('trust-change');
  });
});

describe('AgentSessionManager.permRequestCounter', () => {
  it('generates unique IDs across permission requests', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-counter',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    // Trigger two permission requests
    void mockAdapter.control!.permissionHandler!({
      requestId: 'a1', toolName: 'Bash', toolUseId: 'tu_1', toolInput: {},
    });
    void mockAdapter.control!.permissionHandler!({
      requestId: 'a2', toolName: 'Read', toolUseId: 'tu_2', toolInput: {},
    });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-counter');
    const ids = [...session!.pendingPermissions.keys()];
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2); // All unique

    await sessionManager.destroySession('test-counter');
  });
});

describe('read-safe sandbox warning', () => {
  const warnings = (win: ReturnType<typeof makeMockWindow>) => win._send.mock.calls
    .map(([, event]: [string, AgentEvent | undefined]) => event)
    .filter((e: AgentEvent | undefined) => e?.type === 'status' && (e as { level?: string }).level === 'warning');

  it('warns once, when a conversation starts in read-safe mode', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rs-warn', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock', permissionMode: 'readSafe',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-rs-warn')?.queryHandle).toBeTruthy());

    expect(warnings(win)).toEqual([{ type: 'status', level: 'warning', message: READ_SAFE_SANDBOX_WARNING }]);

    // A restart doesn't repeat it.
    await sessionManager.stopQuery('test-rs-warn');
    await vi.waitFor(() => expect(sessionManager.getSession('test-rs-warn')?.queryHandle).toBeTruthy());
    expect(warnings(win)).toHaveLength(1);
    await sessionManager.destroySession('test-rs-warn');
  });

  it('warns when switching a running conversation into read-safe mode', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rs-switch', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-rs-switch')?.queryHandle).toBeTruthy());
    expect(warnings(win)).toHaveLength(0);

    await sessionManager.setMode('test-rs-switch', 'readSafe');

    expect(warnings(win).length).toBeGreaterThan(0);
    await sessionManager.destroySession('test-rs-switch');
  });

  it('says it once, however often the mode goes round to read-safe', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rs-round', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-rs-round')?.queryHandle).toBeTruthy());
    await sessionManager.setMode('test-rs-round', 'readSafe');
    const first = warnings(win);
    expect(first.length).toBeGreaterThan(0);

    await sessionManager.setMode('test-rs-round', 'default');
    await sessionManager.setMode('test-rs-round', 'readSafe');
    expect(warnings(win)).toEqual(first);
    await sessionManager.destroySession('test-rs-round');
  });

  it('says there is no sandbox at all for an agent Grove can\'t sandbox', async () => {
    (mockAdapter.capabilities as Record<string, boolean>).sandbox = false;
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rs-acp', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-rs-acp')?.queryHandle).toBeTruthy());

    await sessionManager.setMode('test-rs-acp', 'readSafe');

    // Nothing about a sandbox arriving at the next restart: it never will.
    expect(warnings(win)).toEqual([{ type: 'status', level: 'warning', message: READ_SAFE_NO_SANDBOX_WARNING }]);
    await sessionManager.destroySession('test-rs-acp');
  });

  it('does not warn in other modes', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rs-none', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock', permissionMode: 'acceptEdits',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-rs-none')?.queryHandle).toBeTruthy());
    expect(warnings(win)).toHaveLength(0);
    await sessionManager.destroySession('test-rs-none');
  });
});

describe('a reopened thread\'s permission mode', () => {
  // Restarts it as SESSION_RESUME does, with the mode saved for it.
  async function reopened(savedMode: PermissionMode | undefined, defaultMode: string | undefined, model = 'mock-model') {
    settingsMock.getSettings.mockImplementation(() => ({ ...baseSettings(), ...(defaultMode ? { adapterDefaults: { mock: { permissionMode: defaultMode } } } : {}) }));
    await sessionManager.createSession({
      id: 'test-reopen', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', model, savedMode,
    });
    const mode = sessionManager.getSession('test-reopen')!.permissionMode;
    await sessionManager.destroySession('test-reopen');
    return mode;
  }
  const baseSettings = () => ({ defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: [], workingDirectories: [], cavemanMode: 'off' });
  afterEach(() => {
    settingsMock.getSettings.mockImplementation(baseSettings);
  });

  it('is the one it was in, not the default', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    expect(await reopened('plan', 'acceptEdits')).toBe('plan');
    expect(worktreeManager.savePermissionMode).toHaveBeenLastCalledWith('test-reopen', 'plan');
    expect(await reopened('default', 'acceptEdits')).toBe('default');
    // Saved before modes were.
    expect(await reopened(undefined, 'acceptEdits')).toBe('acceptEdits');
  });

  it('is Auto only when new threads start in it too', async () => {
    expect(await reopened('auto', undefined)).toBe('default');
    expect(await reopened('auto', 'plan')).toBe('plan');
    expect(await reopened('auto', 'auto')).toBe('auto');
  });

  it("is the agent's own default when it no longer offers the saved one", async () => {
    expect(await reopened('auto', 'auto', 'mock-lite')).toBe('default');
  });
});

describe('AgentSessionManager.setMode()', () => {
  it('refuses a mode the app does not offer, such as the SDK\'s bypassPermissions', async () => {
    await sessionManager.createSession({
      id: 'test-mode-bypass', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-mode-bypass')?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession('test-mode-bypass')!;
    const before = session.permissionMode;

    await expect(sessionManager.setMode('test-mode-bypass', 'bypassPermissions')).rejects.toThrow('no such mode');

    expect(session.permissionMode).toBe(before);
    expect(session.queryHandle!.setPermissionMode).not.toHaveBeenCalledWith('bypassPermissions');
    await sessionManager.destroySession('test-mode-bypass');
  });

  it('refuses a mode the agent does not offer on this model', async () => {
    await sessionManager.createSession({
      id: 'test-mode-lite', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', model: 'mock-lite',
    });
    await expect(sessionManager.setMode('test-mode-lite', 'auto')).rejects.toThrow('no such mode');
    expect(sessionManager.getSession('test-mode-lite')!.permissionMode).toBe('default');
    await expect(sessionManager.setMode('test-mode-gone', 'plan')).rejects.toThrow('no agent running');
    await sessionManager.destroySession('test-mode-lite');
  });

  it("goes back to the old mode, and keeps that one, when the agent doesn't take the new one", async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    await sessionManager.createSession({
      id: 'test-mode-fail', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', permissionMode: 'acceptEdits',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-mode-fail')?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession('test-mode-fail')!;
    vi.mocked(session.queryHandle!.setPermissionMode!).mockRejectedValueOnce(new Error('Auto mode is off'));

    await expect(sessionManager.setMode('test-mode-fail', 'plan')).rejects.toThrow('Auto mode is off');

    expect(session.permissionMode).toBe('acceptEdits');
    expect(vi.mocked(worktreeManager.savePermissionMode).mock.calls.filter(([id]) => id === 'test-mode-fail').map(([, mode]) => mode))
      .toEqual(['acceptEdits', 'plan', 'acceptEdits']);
    await sessionManager.destroySession('test-mode-fail');
  });

  it('keeps the new mode for an agent that has ended, which starts in it again', async () => {
    await sessionManager.createSession({
      id: 'test-mode-ended', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-mode-ended')?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession('test-mode-ended')!;
    vi.mocked(session.queryHandle!.setPermissionMode!).mockRejectedValueOnce(new Error('closed'));
    session.agentEnded = true;

    await sessionManager.setMode('test-mode-ended', 'plan');

    expect(session.permissionMode).toBe('plan');
    await sessionManager.destroySession('test-mode-ended');
  });

  it('waits for a thread that is still being set up', async () => {
    let ready!: () => void;
    sessionManager.trackPendingSetup('test-mode-setup', new Promise<void>((resolve) => { ready = resolve; }).then(() => sessionManager.createSession({
      id: 'test-mode-setup', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    })));
    const switching = sessionManager.setMode('test-mode-setup', 'plan');
    ready();
    await switching;
    expect(sessionManager.getSession('test-mode-setup')!.permissionMode).toBe('plan');
    await sessionManager.destroySession('test-mode-setup');
  });

  it('stores permissionMode on session even without queryHandle', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-mode',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await sessionManager.setMode('test-mode', 'acceptEdits');
    const session = sessionManager.getSession('test-mode');
    expect(session?.permissionMode).toBe('acceptEdits');

    await sessionManager.destroySession('test-mode');
  });

  it('passes acceptEdits through to the adapter', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-mode2',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    // Give time for queryHandle to be set
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    await sessionManager.setMode('test-mode2', 'acceptEdits');

    const session = sessionManager.getSession('test-mode2');
    // Every app mode is passed to the adapter, which decides which it offers
    // per model; only modes outside PERMISSION_MODES are refused (test above).
    expect(session?.queryHandle?.setPermissionMode).toHaveBeenCalledWith('acceptEdits');

    await sessionManager.destroySession('test-mode2');
  });
});

describe('AgentSessionManager.stopQuery()', () => {
  describe('a permission still waiting when the agent moves on', () => {
    const id = 'test-perm-left';
    const ask = (toolUseId: string) => mockAdapter.control!.permissionHandler!({
      requestId: '', toolName: 'Bash', toolUseId, toolInput: { command: 'npm test' }, toolCategory: 'execute',
    });
    const call = (toolUseId: string, parentToolUseId?: string): AdapterEvent => ({
      type: 'assistant_tool_use', toolName: 'Bash', toolInput: {}, toolUseId, uuid: `u-${toolUseId}`, ...(parentToolUseId ? { parentToolUseId } : {}),
    });
    const waiting = () => [...sessionManager.getSession(id)!.pendingPermissions.values()].map((p) => p.toolUseId);
    const resolved = () => sessionManager.getSession(id)!.eventHistory
      .flatMap((e) => (e.type === 'permission_resolved' ? [`${e.toolUseId} ${e.decision}`] : []));

    beforeEach(async () => {
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
      await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    });
    afterEach(() => sessionManager.destroySession(id));

    it('is denied with its turn, but not one of a background subagent or of the next turn', async () => {
      mockAdapter.control!.emitEvent(call('own'));
      mockAdapter.control!.emitEvent(call('sub', 'task1'));
      const own = ask('own');
      void ask('sub');
      void ask('next'); // its call hasn't been read yet
      mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
      expect(await own).toMatchObject({ behavior: 'deny', message: 'The turn ended before this was answered' });
      await vi.waitFor(() => expect(sessionManager.getSession(id)!.eventHistory.at(-1)?.type).toBe('result'));
      expect(waiting()).toEqual(['sub', 'next']);
      expect(resolved()).toEqual(['own deny']);
    });

    it('is denied when the agent is gone', async () => {
      mockAdapter.control!.emitEvent(call('own'));
      const own = ask('own');
      mockAdapter.control!.finish();
      expect(await own).toMatchObject({ behavior: 'deny' });
      await vi.waitFor(() => expect(sessionManager.getSession(id)!.eventHistory.at(-1)?.type).toBe('process_exit'));
      expect(waiting()).toEqual([]);
      expect(resolved()).toEqual(['own deny']);
    });
  });

  it('resolves all pending permissions as denied on stop', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-stop',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    let permResolved: PermissionResponse | null = null;
    void mockAdapter.control!.permissionHandler!({
      requestId: 'a1', toolName: 'Bash', toolUseId: 'tu_1', toolInput: {},
    }).then((r) => { permResolved = r; });
    await new Promise((r) => setTimeout(r, 50));
    const modeSyncCount = () => sessionManager.getEventHistory('test-stop').filter((e) => e.type === 'mode_sync').length;
    const beforeStop = modeSyncCount();

    await sessionManager.stopQuery('test-stop');
    await new Promise((r) => setTimeout(r, 50));

    expect(permResolved).toMatchObject({ behavior: 'deny' });

    // Should have emitted mode_sync after stop
    expect(modeSyncCount()).toBeGreaterThan(beforeStop);

    await sessionManager.destroySession('test-stop');
  });

  it('starts a new query after stopping (adapter.start called again)', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-restart',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    expect(mockAdapter.startCallCount).toBe(1);

    await sessionManager.stopQuery('test-restart');
    await new Promise((r) => setTimeout(r, 100));

    // adapter.start() should have been called a second time
    expect(mockAdapter.startCallCount).toBe(2);

    await sessionManager.destroySession('test-restart');
  });
});

describe('AgentSessionManager.stopTask()', () => {
  it('forwards the task id to the live handle without touching the turn', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-stop-task',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const handle = sessionManager.getSession('test-stop-task')?.queryHandle;

    await sessionManager.stopTask('test-stop-task', 'bg-42');

    expect((handle as any).stopTask).toHaveBeenCalledWith('bg-42');
    expect((handle as any).interrupt).not.toHaveBeenCalled();
    expect((handle as any).abort).not.toHaveBeenCalled();
    expect(mockAdapter.startCallCount).toBe(1);
    expect(sessionManager.getSession('test-stop-task')?.queryHandle).toBe(handle);

    await sessionManager.destroySession('test-stop-task');
  });

  it('rejects for an unknown session', async () => {
    await expect(sessionManager.stopTask('nope', 'bg-1')).rejects.toThrow(/not found/i);
  });

  it('rejects when the handle cannot stop tasks', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-stop-task-unsupported',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const session = sessionManager.getSession('test-stop-task-unsupported')!;
    delete (session.queryHandle as any).stopTask;

    await expect(sessionManager.stopTask('test-stop-task-unsupported', 'bg-1')).rejects.toThrow(/cannot stop/i);

    await sessionManager.destroySession('test-stop-task-unsupported');
  });
});

describe('AgentSessionManager.interruptQuery()', () => {
  it('interrupts in place without respawning the query', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-interrupt',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    expect(mockAdapter.startCallCount).toBe(1);
    const handle = sessionManager.getSession('test-interrupt')?.queryHandle;
    const modeSyncCount = () => sessionManager.getEventHistory('test-interrupt').filter((e) => e.type === 'mode_sync').length;
    const beforeInterrupt = modeSyncCount();

    await sessionManager.interruptQuery('test-interrupt');
    await new Promise((r) => setTimeout(r, 50));

    // No respawn: adapter.start() not called again, same handle kept alive.
    expect(mockAdapter.startCallCount).toBe(1);
    expect((handle as any).interrupt).toHaveBeenCalledTimes(1);
    expect(sessionManager.getSession('test-interrupt')?.queryHandle).toBe(handle);

    // mode_sync emitted for parity with stopQuery (clears renderer guard).
    expect(modeSyncCount()).toBeGreaterThan(beforeInterrupt);

    await sessionManager.destroySession('test-interrupt');
  });

  it('resolves pending permissions as denied on interrupt', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-interrupt-perm',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    let permResolved: PermissionResponse | null = null;
    void mockAdapter.control!.permissionHandler!({
      requestId: 'a1', toolName: 'Bash', toolUseId: 'tu_1', toolInput: {},
    }).then((r) => { permResolved = r; });
    await new Promise((r) => setTimeout(r, 50));

    await sessionManager.interruptQuery('test-interrupt-perm');
    await new Promise((r) => setTimeout(r, 50));

    expect(permResolved).toMatchObject({ behavior: 'deny' });
    expect(mockAdapter.startCallCount).toBe(1); // no respawn

    await sessionManager.destroySession('test-interrupt-perm');
  });

  describe('with a background subagent at work', () => {
    const id = 'test-interrupt-agents';
    const baseSettings = () => ({ defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: [], workingDirectories: [], cavemanMode: 'off' });
    const ask = (toolUseId: string, signal?: AbortSignal) => mockAdapter.control!.permissionHandler!({
      requestId: '', toolName: 'Bash', toolUseId, toolInput: { command: 'npm test' }, toolCategory: 'execute',
    }, signal);
    const call = (toolUseId: string, parentToolUseId?: string): AdapterEvent => ({
      type: 'assistant_tool_use', toolName: 'Bash', toolInput: {}, toolUseId, uuid: `u-${toolUseId}`, ...(parentToolUseId ? { parentToolUseId } : {}),
    });
    const running = (taskType: string): AdapterEvent => ({ type: 'background_tasks_changed', tasks: [{ taskId: 't1', taskType, description: 'Explore' }] });
    const waiting = () => sessionManager.turnState(id).pendingPromptIds.length;

    beforeEach(async () => {
      settingsMock.getSettings.mockImplementation(() => ({ ...baseSettings(), turnToolCallLimit: 1 }));
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
      await vi.waitFor(() => expect(mockAdapter.lastConfig?.beforeToolUse).toBeDefined());
      await sessionManager.sendMessage(id, 'go');
    });
    afterEach(async () => {
      await sessionManager.destroySession(id);
      settingsMock.getSettings.mockImplementation(baseSettings);
    });

    it("denies the turn's own request, and leaves the subagent's for the user to answer", async () => {
      mockAdapter.control!.emitEvent(running('local_agent'));
      mockAdapter.control!.emitEvent(call('own'));
      mockAdapter.control!.emitEvent(call('sub', 'agent'));
      const own = ask('own');
      const sub = ask('sub');
      await vi.waitFor(() => expect(sessionManager.getSession(id)!.eventHistory.filter((e) => e.type === 'assistant_tool_use')).toHaveLength(2));

      await sessionManager.interruptQuery(id);
      expect(await own).toMatchObject({ behavior: 'deny', message: 'Query stopped by user' });
      const [requestId] = sessionManager.turnState(id).pendingPromptIds;
      expect(waiting()).toBe(1);
      expect(sessionManager.respondToPermission(id, { requestId, behavior: 'allow' })).toBe(true);
      expect(await sub).toMatchObject({ behavior: 'allow' });
    });

    it('leaves one that nothing says who asked until the agent takes it back', async () => {
      mockAdapter.control!.emitEvent(running('local_workflow'));
      await vi.waitFor(() => expect(sessionManager.isWorking(id)).toBe(true));
      await vi.waitFor(() => expect(sessionManager.getSession(id)!.liveBackgroundTasks).toHaveLength(1));
      const stopped = new AbortController();
      const unknown = ask('unknown', stopped.signal);
      await sessionManager.interruptQuery(id);
      expect(waiting()).toBe(1);
      stopped.abort();
      expect(await unknown).toMatchObject({ behavior: 'deny' });
      expect(waiting()).toBe(0);
    });

    it('leaves an MCP question and a limit question, which the agent takes back if the stopped turn asked', async () => {
      mockAdapter.control!.emitEvent(running('local_agent'));
      await vi.waitFor(() => expect(sessionManager.getSession(id)!.liveBackgroundTasks).toHaveLength(1));
      const before = mockAdapter.lastConfig!.beforeToolUse!;
      await before({ toolName: 'Bash', toolUseId: 'tu_1' });
      const held = before({ toolName: 'Bash', toolUseId: 'tu_2' });
      const turn = new AbortController();
      const asked = mockAdapter.lastConfig!.onElicitation!({ serverName: 'jira', message: 'Which one?' } as never, new AbortController().signal);
      const ownAsked = mockAdapter.lastConfig!.onElicitation!({ serverName: 'jira', message: 'And this?' } as never, turn.signal);
      await sessionManager.interruptQuery(id);
      turn.abort();
      expect(await ownAsked).toEqual({ action: 'cancel' });

      const [mcpId, limitId] = sessionManager.turnState(id).pendingPromptIds;
      expect(waiting()).toBe(2);
      expect(sessionManager.respondToElicitation(id, mcpId, { action: 'decline' })).toBe(true);
      expect(await asked).toEqual({ action: 'decline' });
      sessionManager.respondToLimit(id, limitId, 'continue');
      expect(await held).toBe('continue');
    });

    it('denies all of them when only a shell runs on', async () => {
      mockAdapter.control!.emitEvent(running('local_bash'));
      await vi.waitFor(() => expect(sessionManager.getSession(id)!.liveBackgroundTasks).toHaveLength(1));
      const own = ask('not-read-yet');
      await sessionManager.interruptQuery(id);
      expect(await own).toMatchObject({ behavior: 'deny' });
      expect(waiting()).toBe(0);
    });
  });

  it('falls back to stopQuery (respawn) when interrupt throws', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-interrupt-fail',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const handle = sessionManager.getSession('test-interrupt-fail')?.queryHandle;
    (handle as any).interrupt.mockRejectedValueOnce(new Error('no active turn'));

    await sessionManager.interruptQuery('test-interrupt-fail');
    await new Promise((r) => setTimeout(r, 100));

    // Fallback teardown respawns the query.
    expect(mockAdapter.startCallCount).toBe(2);

    await sessionManager.destroySession('test-interrupt-fail');
  });

  it('falls back to stopQuery when there is no live query handle', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-interrupt-nohandle',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const session = sessionManager.getSession('test-interrupt-nohandle');
    (session as any).queryHandle = null;

    await sessionManager.interruptQuery('test-interrupt-nohandle');
    await new Promise((r) => setTimeout(r, 100));

    // With no handle to interrupt, the teardown path respawns.
    expect(mockAdapter.startCallCount).toBe(2);

    await sessionManager.destroySession('test-interrupt-nohandle');
  });

  it('sanitizes abort/teardown errors from the result of an interrupted turn', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-interrupt-sanitize',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    // User clicks Stop → in-place interrupt.
    await sessionManager.interruptQuery('test-interrupt-sanitize');

    // The interrupted turn reports abort/teardown noise via the result event.
    mockAdapter.control!.emitEvent({
      type: 'result',
      subtype: 'error_during_execution',
      isError: true,
      errors: ['Error: File does not exist.', 'Error: Request was aborted.'],
    });

    await vi.waitFor(() => {
      const history = sessionManager.getEventHistory('test-interrupt-sanitize');
      expect(history.some((e) => e.type === 'result')).toBe(true);
    });

    const result = sessionManager.getEventHistory('test-interrupt-sanitize')
      .find((e) => e.type === 'result') as any;
    expect(result.isError).toBe(false);
    expect(result.errors).toBeUndefined();

    await sessionManager.destroySession('test-interrupt-sanitize');
  });

  it('keeps genuine result errors when the turn was not interrupted', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-result-errors',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    // No interrupt — a real failure must still surface to the user.
    mockAdapter.control!.emitEvent({
      type: 'result',
      subtype: 'error_during_execution',
      isError: true,
      errors: ['Real tool failure'],
    });

    await vi.waitFor(() => {
      const history = sessionManager.getEventHistory('test-result-errors');
      expect(history.some((e) => e.type === 'result')).toBe(true);
    });

    const result = sessionManager.getEventHistory('test-result-errors')
      .find((e) => e.type === 'result') as any;
    expect(result.isError).toBe(true);
    expect(result.errors).toEqual(['Real tool failure']);

    await sessionManager.destroySession('test-result-errors');
  });
});

describe('AgentSessionManager.healthCheckAll()', () => {
  it('marks running sessions with null queryHandle as stopped', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-health',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    // Simulate system_init to move to running
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-health');
    expect(session?.status).toBe('running');

    // Simulate query dying silently (null out queryHandle)
    (session as any).queryHandle = null;

    sessionManager.healthCheckAll();

    expect(session?.status).toBe('stopped');

    await sessionManager.destroySession('test-health');
  });
});

describe('AgentSessionManager.destroySession()', () => {
  it('removes session from the manager', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-destroy',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    expect(sessionManager.getSession('test-destroy')).toBeDefined();

    await sessionManager.destroySession('test-destroy');

    expect(sessionManager.getSession('test-destroy')).toBeUndefined();
  });

  it('waits for Windows to release the agent\'s files after killing it, before it returns', async () => {
    // The worktree is removed right after, which fails on Windows while a
    // killed process still holds a file in it.
    mockAdapter.pid = 4242;
    await sessionManager.createSession({ id: 'test-release', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession('test-release')?.queryHandle).toBeTruthy());
    let killedAt = 0;
    agentTree.kill.mockImplementationOnce(async () => { killedAt = performance.now(); });
    const before = sessionManager.handleReleaseMs;
    sessionManager.handleReleaseMs = 40;
    try {
      await sessionManager.destroySession('test-release');
      expect(agentTree.kill).toHaveBeenCalledWith(4242);
      expect(performance.now() - killedAt).toBeGreaterThanOrEqual(35);
    } finally {
      sessionManager.handleReleaseMs = before;
    }
  });

  it('resolves pending permissions as denied on destroy', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-destroy-perm',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    let permResolved: PermissionResponse | null = null;
    void mockAdapter.control!.permissionHandler!({
      requestId: 'a1', toolName: 'Bash', toolUseId: 'tu_1', toolInput: {},
    }).then((r) => { permResolved = r; });
    await new Promise((r) => setTimeout(r, 50));

    await sessionManager.destroySession('test-destroy-perm');

    expect(permResolved).toMatchObject({ behavior: 'deny', message: 'Session destroyed' });
  });
});

describe('AgentSessionManager.createSession() memory', () => {
  it('archives expired thread notes before building the memory prompt', async () => {
    const compact = await import('./memory-compact.js');
    const mem = await import('./memory.js');
    vi.mocked(compact.expireSessionNotes).mockClear();
    vi.mocked(mem.getMemoryForSystemPrompt).mockClear();

    await sessionManager.createSession({
      id: 'test-expire-notes', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });

    expect(compact.expireSessionNotes).toHaveBeenCalledWith('/repo');
    const expiredAt = vi.mocked(compact.expireSessionNotes).mock.invocationCallOrder[0];
    const promptAt = vi.mocked(mem.getMemoryForSystemPrompt).mock.invocationCallOrder[0];
    expect(expiredAt).toBeLessThan(promptAt);
    await sessionManager.destroySession('test-expire-notes');
  });
});

describe('AgentSessionManager.closeSession()', () => {
  async function startSession(id: string) {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    return { win, session: sessionManager.getSession(id)! };
  }

  it('drops the live session, keeps its checkpoints and reports it stopped', async () => {
    const { win, session } = await startSession('test-close');
    const handle = session.queryHandle!;

    await sessionManager.closeSession('test-close');

    expect(handle.close).toHaveBeenCalled();
    expect(sessionManager.getSession('test-close')).toBeUndefined();
    expect(session.checkpoints.cleanup).not.toHaveBeenCalled();
    expect(win._send).toHaveBeenCalledWith(expect.any(String), 'test-close', 'stopped');
    // No process to clean up when the handle reports none
    expect(agentTree.kill).not.toHaveBeenCalled();
  });

  it('kills the agent process tree before closing its query', async () => {
    mockAdapter.pid = 4242;
    const { session } = await startSession('test-close-tree');
    const handle = session.queryHandle!;

    await sessionManager.closeSession('test-close-tree');

    expect(agentTree.kill).toHaveBeenCalledWith(4242);
    expect(agentTree.kill.mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(handle.close).mock.invocationCallOrder[0]);
  });

  it('does not report the killed agent process as an error', async () => {
    mockAdapter.pid = 4343;
    const { win } = await startSession('test-close-quiet');
    agentTree.kill.mockImplementationOnce(async () => {
      mockAdapter.control!.error(new Error('Claude Code process exited with code 1'));
      await new Promise((r) => setTimeout(r, 10));
    });

    await sessionManager.closeSession('test-close-quiet');

    await new Promise((r) => setTimeout(r, 20));
    const errors = win._send.mock.calls.filter(([, event]: [string, AgentEvent | undefined]) => event?.type === 'error');
    expect(errors).toEqual([]);
  });

  it('does not report an error event the agent sends as it is killed', async () => {
    mockAdapter.pid = 4444;
    const { win, session } = await startSession('test-close-error-event');
    agentTree.kill.mockImplementationOnce(async () => {
      // As an ACP agent does when its process exits before its query closes.
      mockAdapter.control!.emitEvent({ type: 'error', message: 'Mock Agent exited with code 1' });
      await new Promise((r) => setTimeout(r, 10));
    });

    await sessionManager.closeSession('test-close-error-event');

    await new Promise((r) => setTimeout(r, 20));
    const errors = win._send.mock.calls.filter(([, event]: [string, AgentEvent | undefined]) => event?.type === 'error');
    expect(errors).toEqual([]);
    expect(session.eventHistory.some((e) => e.type === 'error')).toBe(false);
  });

  it('ignores a stop, and its restore, that comes while the thread is being deleted', async () => {
    mockAdapter.pid = 4545;
    await startSession('test-delete-stop');
    let releaseKill!: () => void;
    agentTree.kill.mockImplementationOnce(() => new Promise<void>((r) => { releaseKill = r; }));
    const deleting = sessionManager.destroySession('test-delete-stop');
    await vi.waitFor(() => expect(releaseKill).toBeDefined());
    const beforeRestart = vi.fn(async () => {});

    await sessionManager.stopQuery('test-delete-stop', beforeRestart);
    releaseKill();
    await deleting;

    expect(beforeRestart).not.toHaveBeenCalled();
    expect(mockAdapter.startCallCount).toBe(1);
  });

  it('resolves pending permissions as denied', async () => {
    await startSession('test-close-perm');
    let permResolved: PermissionResponse | null = null;
    void mockAdapter.control!.permissionHandler!({
      requestId: 'a1', toolName: 'Bash', toolUseId: 'tu_1', toolInput: {},
    }).then((r) => { permResolved = r; });
    await new Promise((r) => setTimeout(r, 50));

    await sessionManager.closeSession('test-close-perm');

    expect(permResolved).toMatchObject({ behavior: 'deny', message: 'Conversation closed' });
  });

  it('makes a reopen wait until the old agent has shut down', async () => {
    mockAdapter.pid = 5150;
    await startSession('test-reopen');
    let releaseExit!: () => void;
    agentTree.kill.mockImplementationOnce(() => new Promise((r) => { releaseExit = () => r(); }));

    const closing = sessionManager.closeSession('test-reopen');
    expect(sessionManager.getSession('test-reopen')).toBeUndefined();
    const reopening = sessionManager.createSession({
      id: 'test-reopen', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(releaseExit).toBeDefined());
    await new Promise((r) => setTimeout(r, 20));
    expect(mockAdapter.startCallCount).toBe(1);

    releaseExit();
    await closing;
    await reopening;
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));

    await sessionManager.destroySession('test-reopen');
  });

  describe.each([
    ['closed', (id: string) => sessionManager.closeSession(id)],
    ['deleted', (id: string) => sessionManager.destroySession(id)],
  ] as const)('a thread %s while its agent is starting', (_how, endThread) => {
    /** Close or delete the thread, once it is marked as going (a delete
     *  first waits for any setup). */
    async function end(id: string): Promise<{ ending: Promise<void> }> {
      const session = sessionManager.getSession(id)!;
      const ending = endThread(id);
      await vi.waitFor(() => expect(session.destroying).toBe(true));
      return { ending };
    }

    it('kills the agent once start() returns, before the close or delete does', async () => {
      let openGate!: () => void;
      mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
      mockAdapter.pid = 6060;
      await sessionManager.createSession({
        id: 'test-end-starting', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      });
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));

      let ended = false;
      const { ending } = await end('test-end-starting');
      void ending.then(() => { ended = true; });
      await new Promise((r) => setTimeout(r, 20));
      expect(ended).toBe(false);
      openGate();
      await ending;

      const handle = mockAdapter.lastHandle!;
      expect(agentTree.kill).toHaveBeenCalledWith(6060);
      expect(agentTree.kill.mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(handle.close).mock.invocationCallOrder[0]);
    });

    it('goes on with the close when the kill fails, and says so', async () => {
      let openGate!: () => void;
      mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
      mockAdapter.pid = 6161;
      agentTree.kill.mockRejectedValueOnce(new Error('taskkill 6161 failed: ERROR: Access is denied.'));
      await sessionManager.createSession({
        id: 'test-end-kill-fails', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      });
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));

      const { ending } = await end('test-end-kill-fails');
      openGate();
      await ending;

      expect(mockAdapter.lastHandle!.close).toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        "Couldn't kill the agent process tree for test-end-kill-fails:",
        expect.objectContaining({ message: 'taskkill 6161 failed: ERROR: Access is denied.' }),
      );
    });

    it('kills the agent, and starts no second one, for a stop that came during startup', async () => {
      let openGate!: () => void;
      mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
      mockAdapter.pid = 6363;
      await sessionManager.createSession({
        id: 'test-end-restart', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      });
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
      await sessionManager.stopQuery('test-end-restart');

      const { ending } = await end('test-end-restart');
      openGate();
      await ending;
      await new Promise((r) => setTimeout(r, 20));

      expect(mockAdapter.startCallCount).toBe(1);
      expect(agentTree.kill).toHaveBeenCalledWith(6363);
      expect(mockAdapter.lastHandle!.close).toHaveBeenCalled();
    });

    it('starts nothing when it comes while a stop during startup is killing the agent it replaced', async () => {
      let openGate!: () => void;
      mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
      mockAdapter.pid = 6464;
      let releaseKill!: () => void;
      agentTree.kill.mockImplementationOnce(() => new Promise<void>((r) => { releaseKill = r; }));
      await sessionManager.createSession({
        id: 'test-end-replacing', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      });
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
      await sessionManager.stopQuery('test-end-replacing');
      openGate();
      await vi.waitFor(() => expect(releaseKill).toBeDefined());
      const setUps = vi.mocked(getGitIdentity).mock.calls.length;

      const { ending } = await end('test-end-replacing');
      releaseKill();
      await ending;
      await new Promise((r) => setTimeout(r, 20));

      expect(mockAdapter.startCallCount).toBe(1);
      // The relaunch didn't even get as far as setting up.
      expect(vi.mocked(getGitIdentity).mock.calls.length).toBe(setUps);
    });

    it('starts no agent when it happens before start() is reached', async () => {
      let identity!: (value: null) => void;
      vi.mocked(getGitIdentity).mockImplementationOnce(() => new Promise((r) => { identity = r; }));
      await sessionManager.createSession({
        id: 'test-end-early', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      });
      await vi.waitFor(() => expect(identity).toBeDefined());

      const { ending } = await end('test-end-early');
      identity(null);
      await ending;
      await new Promise((r) => setTimeout(r, 20));

      expect(mockAdapter.startCallCount).toBe(0);
    });

    it('reports no error when start() fails after it', async () => {
      let failStart!: () => void;
      mockAdapter.start = vi.fn(() => new Promise<never>((_, reject) => { failStart = () => reject(new Error('spawn failed')); }));
      const win = makeMockWindow();
      await sessionManager.createSession({
        id: 'test-end-failing', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
      });
      await vi.waitFor(() => expect(failStart).toBeDefined());

      const { ending } = await end('test-end-failing');
      failStart();
      await ending;
      await new Promise((r) => setTimeout(r, 20));

      const errors = win._send.mock.calls.filter(([, event]: [string, AgentEvent | undefined]) => event?.type === 'error');
      expect(errors).toEqual([]);
      expect(mockAdapter.start).toHaveBeenCalledTimes(1);
    });
  });

  it('waits for the agent host to kill a deleted agent before closing it', async () => {
    mockAdapter.pid = 6262;
    let finishKill!: () => void;
    agentTree.kill.mockImplementationOnce(() => new Promise<void>((r) => { finishKill = r; }));
    const { session } = await startSession('test-delete-launched');
    const handle = session.queryHandle!;

    const deleting = sessionManager.destroySession('test-delete-launched');
    await vi.waitFor(() => expect(agentTree.kill).toHaveBeenCalledWith(6262));
    await new Promise((r) => setTimeout(r, 20));
    expect(handle.close).not.toHaveBeenCalled();
    finishKill();
    await deleting;

    expect(agentTree.kill.mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(handle.close).mock.invocationCallOrder[0]);
  });

  it('destroying a closed conversation cancels its pending auto-save, without reading its log', async () => {
    await startSession('test-close-memory');
    await sessionManager.closeSession('test-close-memory');
    const { worktreeManager } = await import('./worktree-manager.js');
    vi.mocked(worktreeManager.getWorktreeOrManifest).mockResolvedValueOnce({
      id: 'test-close-memory', path: '/wt/test-close-memory', branch: 'feat-x', repoPath: '/repo', createdAt: 0,
    });
    const autosave = await import('./memory-autosave.js');
    vi.mocked(autosave.cancelAutoSave).mockClear();
    const readsLog = vi.spyOn(sessionManager, 'getEventHistory');

    await sessionManager.destroySession('test-close-memory');

    expect(autosave.cancelAutoSave).toHaveBeenCalledWith('test-close-memory');
    expect(readsLog).not.toHaveBeenCalled();
    readsLog.mockRestore();
  });

  it('destroying a live conversation cancels its auto-save too', async () => {
    await startSession('test-live-memory');
    const autosave = await import('./memory-autosave.js');
    vi.mocked(autosave.cancelAutoSave).mockClear();

    await sessionManager.destroySession('test-live-memory');

    expect(autosave.cancelAutoSave).toHaveBeenCalledWith('test-live-memory');
  });

  it('destroying a closed conversation still removes its checkpoint refs', async () => {
    await startSession('test-close-destroy');
    await sessionManager.closeSession('test-close-destroy');
    const { worktreeManager } = await import('./worktree-manager.js');
    vi.mocked(worktreeManager.getWorktreeOrManifest).mockResolvedValueOnce({
      id: 'test-close-destroy', path: '/wt/test-close-destroy', branch: 'main', repoPath: '/repo', createdAt: 0,
    });

    await sessionManager.destroySession('test-close-destroy');

    const { CheckpointManager } = await import('./checkpoints.js');
    const instances = (CheckpointManager as unknown as { instances: { cleanup: ReturnType<typeof vi.fn> }[] }).instances;
    expect(instances.at(-1)!.cleanup).toHaveBeenCalledWith('test-close-destroy', '/wt/test-close-destroy');
  });
});

describe('AgentSessionManager close/destroy during setup', () => {
  /** A setup (worktree, npm install) that creates the session when released. */
  function pendingSetup(id: string, abort?: AbortController) {
    let release!: () => void;
    const gate = new Promise<void>((r, reject) => {
      release = r;
      abort?.signal.addEventListener('abort', () => reject(new Error('Setup stopped')));
    });
    const setup = gate.then(() => sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    }));
    setup.catch(() => {});
    sessionManager.trackPendingSetup(id, setup, abort);
    return { release, setup };
  }

  it('closing a conversation still being set up closes it once setup creates it', async () => {
    const { release } = pendingSetup('test-close-setup');

    const closing = sessionManager.closeSession('test-close-setup');
    release();
    await closing;

    expect(sessionManager.getSession('test-close-setup')).toBeUndefined();
    expect(mockAdapter.lastHandle?.close).toHaveBeenCalled();
  });

  it('tells a setup that its thread was closed, also in the step before it', async () => {
    const id = 'test-close-setup-skip';
    let checked!: () => void;
    let made!: () => void;
    const closes = [new AbortController(), new AbortController()];
    sessionManager.trackPendingSetup(id, new Promise<void>((r) => { checked = r; }), new AbortController(), closes[0]);
    const closing = sessionManager.closeSession(id);
    expect(closes[0].signal.aborted).toBe(true);
    sessionManager.trackPendingSetup(id, new Promise<void>((r) => { made = r; }), new AbortController(), closes[1]);
    expect(closes[1].signal.aborted).toBe(true);
    checked();
    made();
    await closing;
  });

  /** Open the thread again after closing it, as SESSION_RESUME does. */
  function reopen(id: string) {
    const closing = sessionManager.waitingClose(id);
    expect(closing).toBeDefined();
    const setup = closing!.then(() => sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    }));
    sessionManager.trackReopen(id, setup);
    return setup;
  }

  it('closing one still being set up spares the agent of the thread opened again', async () => {
    const id = 'test-close-reopen';
    const { release, setup } = pendingSetup(id);
    const closing = sessionManager.closeSession(id);
    const reopened = reopen(id);
    release();
    await setup;
    const first = sessionManager.getSession(id);
    await closing;
    await reopened;

    expect(first?.destroying).toBe(true);
    const second = sessionManager.getSession(id);
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(second!.destroying).toBe(false);
    expect(sessionManager.waitingClose(id)).toBeUndefined();
    await sessionManager.destroySession(id);
  });

  it('gives a thread no second agent while it has one, or while one starts', async () => {
    const id = 'test-one-agent';
    const { release, setup } = pendingSetup(id);
    const underway = sessionManager.startUnderway(id);
    expect(underway).toBeDefined();
    release();
    await setup;
    await underway;
    expect(sessionManager.startUnderway(id)).toBeUndefined();
    const first = sessionManager.getSession(id);
    await expect(sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    })).rejects.toThrow('has an agent already');
    expect(sessionManager.getSession(id)).toBe(first);
    await sessionManager.destroySession(id);
  });

  it('gives a thread one agent when two are started at once', async () => {
    const id = 'test-one-agent-at-once';
    const start = () => sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    const outcomes = await Promise.allSettled([start(), start()]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(outcomes.find((o) => o.status === 'rejected')?.reason).toMatchObject({ message: 'This thread has an agent already.' });
    await sessionManager.destroySession(id);
  });

  it('waits for the reopening of a thread closed during its setup, not for that setup', async () => {
    const id = 'test-start-underway';
    const { release, setup } = pendingSetup(id);
    const closing = sessionManager.closeSession(id);
    expect(sessionManager.startUnderway(id)).toBeUndefined();
    const reopened = reopen(id);
    const underway = sessionManager.startUnderway(id);
    expect(underway).toBeDefined();
    release();
    await setup;
    await closing;
    await underway;
    expect(sessionManager.getSession(id)).toBeDefined();
    await reopened;
    await sessionManager.destroySession(id);
  });

  it('closing it again closes the one opened again, but not one opened after that', async () => {
    const id = 'test-close-reopen-twice';
    const { release } = pendingSetup(id);
    void sessionManager.closeSession(id);
    const second = reopen(id);
    const closing = sessionManager.closeSession(id);
    const third = reopen(id);
    release();
    await second;
    const middle = sessionManager.getSession(id);
    await closing;
    await third;

    expect(middle?.destroying).toBe(true);
    expect(sessionManager.getSession(id)).toBeDefined();
    expect(sessionManager.getSession(id)).not.toBe(middle);
    await sessionManager.destroySession(id);
  });

  // Neither ends if the setup isn't stopped: it is never released.
  it.each([
    ['deleting', (id: string) => sessionManager.destroySession(id)],
    ['quitting', () => sessionManager.closeAll()],
  ] as const)('%s stops the setup of a thread closed and opened again meanwhile', async (_how, end) => {
    for (const times of [1, 2]) {
      const id = `test-stop-reopened-${_how}-${times}`;
      const abort = new AbortController();
      const { setup } = pendingSetup(id, abort);
      for (let i = 0; i < times; i++) {
        void sessionManager.closeSession(id);
        reopen(id).catch(() => {});
      }
      await end(id);

      await expect(setup).rejects.toThrow('Setup stopped');
      expect(abort.signal.aborted).toBe(true);
      expect(sessionManager.getSession(id)).toBeUndefined();
      expect(sessionManager.pendingSetupCount).toBe(0);
    }
  });

  it('an old setup\'s end leaves the thread opened again, and what follows it, alone', async () => {
    const id = 'test-reopen-own-setup';
    const abort = new AbortController();
    const { release } = pendingSetup(id, abort);
    void sessionManager.closeSession(id);
    const second = reopen(id);
    // A new thread's setup follows its checks as a step of its own.
    const next = pendingSetup(id, new AbortController());
    release();
    next.release();
    // Closed again by then: that is for the one opened again, too.
    const closing = sessionManager.closeSession(id);
    expect(sessionManager.hasPendingSetup(id)).toBe(true);
    await second;
    await closing;

    expect(sessionManager.getSession(id)).toBeUndefined();
    expect(sessionManager.pendingSetupCount).toBe(0);
    expect(abort.signal.aborted).toBe(false);
  });

  it('a stopped setup doesn\'t stop the thread opened again', async () => {
    const id = 'test-reopen-after-abort';
    const abort = new AbortController();
    const { setup } = pendingSetup(id, abort);
    void sessionManager.closeSession(id);
    const second = reopen(id);
    abort.abort();
    await expect(setup).rejects.toThrow('Setup stopped');
    await second;

    expect(sessionManager.getSession(id)?.destroying).toBe(false);
    await sessionManager.destroySession(id);
  });

  it('closes a thread opened again while its old agent was still shutting down', async () => {
    const id = 'test-close-closing';
    const start = () => sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await start();
    const first = sessionManager.closeSession(id);
    sessionManager.trackPendingSetup(id, start());
    await sessionManager.closeSession(id);
    await first;

    expect(sessionManager.getSession(id)).toBeUndefined();
    expect(sessionManager.pendingSetupCount).toBe(0);
  });

  it('opening one again whose first setup failed still starts it', async () => {
    const id = 'test-close-failed-reopen';
    let fail!: (e: Error) => void;
    sessionManager.trackPendingSetup(id, new Promise((_r, reject) => { fail = reject; }));
    void sessionManager.closeSession(id);
    const reopened = reopen(id);
    fail(new Error('no worktree'));
    await reopened;

    expect(sessionManager.getSession(id)).toBeDefined();
    await sessionManager.destroySession(id);
  });

  it('destroying a conversation still being set up waits and destroys what setup created', async () => {
    const { release, setup } = pendingSetup('test-destroy-setup');
    let destroyed = false;

    const destroying = sessionManager.destroySession('test-destroy-setup').then(() => { destroyed = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(destroyed).toBe(false);

    release();
    await setup;
    const session = sessionManager.getSession('test-destroy-setup')!;
    await destroying;

    expect(sessionManager.getSession('test-destroy-setup')).toBeUndefined();
    expect(session.checkpoints.cleanup).toHaveBeenCalledWith('test-destroy-setup', '/repo');
  });

  it('deleting a conversation stops a setup that can stop', async () => {
    const abort = new AbortController();
    // Like a setup killed mid-install: it settles once aborted.
    const setup = new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve()));
    sessionManager.trackPendingSetup('test-destroy-abort', setup, abort);

    await sessionManager.destroySession('test-destroy-abort');

    expect(abort.signal.aborted).toBe(true);
  });

  it('closing a conversation lets its setup finish instead of stopping it', async () => {
    const abort = new AbortController();
    let release!: () => void;
    const setup = new Promise<void>((r) => { release = r; });
    sessionManager.trackPendingSetup('test-close-noabort', setup, abort);

    const closing = sessionManager.closeSession('test-close-noabort');
    release();
    await closing;

    expect(abort.signal.aborted).toBe(false);
  });

  it('hands out the setup in flight to wait on, which settles even when it fails', async () => {
    let fail!: (e: Error) => void;
    sessionManager.trackPendingSetup('test-settled', new Promise((_r, reject) => { fail = reject; }));
    const settled = sessionManager.setupSettled('test-settled');
    expect(settled).toBeDefined();
    fail(new Error('worktree failed'));
    await expect(settled).resolves.toBeUndefined();
    expect(sessionManager.setupSettled('test-settled')).toBeUndefined();
  });

  it('a failed setup leaves nothing to close', async () => {
    sessionManager.trackPendingSetup('test-close-failed', Promise.reject(new Error('worktree failed')));
    await expect(sessionManager.closeSession('test-close-failed')).resolves.toBeUndefined();
    expect(sessionManager.getSession('test-close-failed')).toBeUndefined();
  });
});

describe('a project being added to a thread', () => {
  const open = async (id: string) => {
    const window = makeMockWindow();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window, adapterType: 'mock' });
    linkProject.underway = [{ threadId: id, project: 'web' }, { threadId: 'another', project: 'docs' }];
    return window;
  };
  afterEach(() => { linkProject.underway = []; });

  it('counts as a thread at work, which closing the window asks about', async () => {
    const before = sessionManager.workingCount;
    await open('test-count-link');
    // The thread, idle, and the other one.
    expect(sessionManager.workingCount).toBe(before + 2);
    linkProject.underway.push({ threadId: 'test-count-link', project: 'docs' });
    expect(sessionManager.workingCount).toBe(before + 2);
    await sessionManager.destroySession('test-count-link');
  });

  it('is cut short as the thread is closed, which waits for it and says so', async () => {
    const window = await open('test-close-link');
    let stopped!: () => void;
    linkProject.close.mockImplementationOnce(() => new Promise<void>((r) => { stopped = r; }));
    let closed = false;
    const closing = sessionManager.closeSession('test-close-link').then(() => { closed = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(linkProject.close).toHaveBeenCalledWith('test-close-link');
    expect(closed).toBe(false);
    stopped();
    await closing;
    const said = window._send.mock.calls.map((call: unknown[]) => call[1] as { message?: string } | undefined).filter((e: { message?: string } | undefined) => e?.message?.includes('closed while'));
    expect(said).toEqual([{ type: 'status', level: 'warning', message: expect.stringMatching(/^This thread was closed while web was being added/) }]);
  });

  it('goes on when only the agent died and another takes its place', async () => {
    const id = 'test-restart-link';
    const window = await open(id);
    linkProject.close.mockClear();
    await sessionManager.closeSession(id, undefined, { restarting: true });
    expect(linkProject.close).not.toHaveBeenCalled();
    expect(JSON.stringify(window._send.mock.calls)).not.toContain('closed while');

    // Its setup is under way here, so no crash cut it off. Another's was.
    vi.mocked(worktreeManager.getSettingUp).mockResolvedValueOnce(['web', 'docs']);
    vi.mocked(worktreeManager.saveSettingUp).mockClear();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    const session = sessionManager.getSession(id)!;
    expect(session.linkNote).toContain('closed while docs was being added');
    expect(session.linkNote).not.toContain('web');
    expect(worktreeManager.saveSettingUp).toHaveBeenCalledWith(id, ['docs'], false);
    await sessionManager.destroySession(id);
  });

  it('is cut short by a close while the agent starts again, and after that failed', async () => {
    linkProject.underway = [];
    linkProject.close.mockClear();
    let fail!: (e: Error) => void;
    sessionManager.trackPendingSetup('test-close-failed-link', new Promise((_, reject) => { fail = reject; }));
    const closing = sessionManager.closeSession('test-close-failed-link');
    fail(new Error('no agent'));
    await closing;
    expect(linkProject.close).toHaveBeenCalledTimes(1);
    await sessionManager.closeSession('test-close-failed-link');
    expect(linkProject.close).toHaveBeenCalledTimes(2);
  });
});

describe('AgentSessionManager.closeAll()', () => {
  it('stops a project being added to a thread, waits for it, and says so in the thread', async () => {
    const window = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-quit-link', branch: 'main', cwd: '/repo', repoPath: '/repo', window, adapterType: 'mock',
    });
    linkProject.underway = [{ threadId: 'test-quit-link', project: 'web' }];
    let stopped!: () => void;
    linkProject.stopAll.mockImplementationOnce(() => new Promise((r) => { stopped = () => r([]); }));
    let closed = false;
    try {
      const closing = sessionManager.closeAll().then(() => { closed = true; });
      await new Promise((r) => setTimeout(r, 20));
      expect(closed).toBe(false);
      stopped();
      await closing;
    } finally {
      linkProject.underway = [];
    }
    expect(window._send.mock.calls.map((call: unknown[]) => call[1])).toContainEqual({ type: 'status', level: 'warning', message: expect.stringMatching(/^Grove Bench closed while web was being added/) });
  });

  it('stops new threads being set up and starts no agent, however many steps are left', async () => {
    const checks = new AbortController();
    const setup = new AbortController();
    let checked!: () => void;
    let started: Promise<unknown> | undefined;
    sessionManager.trackPendingSetup('test-quit-setup', new Promise<void>((r) => { checked = r; }).then(() => {
      // The checks are done: the setup itself takes over, as in SESSION_CREATE.
      sessionManager.trackPendingSetup('test-quit-setup', new Promise<void>((resolve) => {
        setup.signal.addEventListener('abort', () => {
          // A step that can't stop goes on to the agent.
          started = sessionManager.createSession({
            id: 'test-quit-setup', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
          });
          started.then(() => resolve(), () => resolve());
        });
      }), setup);
    }), checks);
    // Closing the window stops it, so it asks.
    expect(sessionManager.workingCount).toBe(1);
    expect(sessionManager.pendingSetupCount).toBe(1);
    const message = sessionManager.sendMessage('test-quit-setup', 'fix the login page');

    let closed = false;
    const closing = sessionManager.closeAll().then(() => { closed = true; });
    expect(checks.signal.reason).toBe(SETUP_QUIT);
    await new Promise((r) => setTimeout(r, 10));
    expect(closed).toBe(false);
    checked();
    await closing;

    expect(setup.signal.reason).toBe(SETUP_QUIT);
    await expect(started).rejects.toBe(SETUP_QUIT);
    expect(await message).toBe(false);
    expect(sessionManager.getSession('test-quit-setup')).toBeUndefined();
    expect(sessionManager.workingCount).toBe(0);
  });

  it('closes a thread whose agent started just as its setup was stopped', async () => {
    let release!: () => void;
    await sessionManager.createSession({
      id: 'test-quit-late', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    const late = sessionManager.getSession('test-quit-late')!;
    const sessions = (sessionManager as unknown as { sessions: Map<string, typeof late> }).sessions;
    sessions.delete('test-quit-late');
    sessionManager.trackPendingSetup('test-quit-late', new Promise<void>((r) => { release = r; }).then(() => { sessions.set('test-quit-late', late); }));
    const closing = sessionManager.closeAll();
    release();
    await closing;
    expect(sessionManager.count).toBe(0);
    expect(late.status).toBe('stopped');
  });

  it("says in a thread's history that a quit stopped its setup", async () => {
    vi.mocked(fs.appendFileSync).mockClear();
    void sessionManager.noteSetupCutOff('test-quit-note');
    const [file, line] = vi.mocked(fs.appendFileSync).mock.calls.at(-1)!;
    expect(String(file)).toContain('test-quit-note');
    expect(JSON.parse(String(line))).toMatchObject({ type: 'status', level: 'warning', message: expect.stringContaining('was being set up') });
    await vi.waitFor(() => expect(worktreeManager.saveLinkNote).toHaveBeenCalledWith('test-quit-note', expect.stringContaining('was being set up')));

    void sessionManager.noteSetupCutOff('test-quit-note', ['web', 'docs']);
    const [, named] = vi.mocked(fs.appendFileSync).mock.calls.at(-1)!;
    expect(JSON.parse(String(named)).message).toMatch(/doesn't work in web, docs yet: to add them, .* Add a project…$/);
  });

  it.each(['quits', 'is ended by Windows'])("writes what a closed thread's log still lacks when Grove Bench %s", async (how) => {
    const id = `test-left-${how === 'quits' ? 'quit' : 'windows'}`;
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const written: string[] = [];
    const open = vi.mocked(fs.promises.open);
    const before = open.getMockImplementation();
    let locked = true;
    open.mockImplementation((file) => (locked
      ? Promise.reject(Object.assign(new Error('locked'), { code: 'EBUSY' }))
      : Promise.resolve({ stat: async () => ({ size: 0 }), appendFile: async (data: string) => { written.push(`${String(file)} ${data}`); }, close: async () => {} })) as never);
    vi.mocked(fs.appendFileSync).mockClear();
    try {
      await sessionManager.closeSession(id);
      expect(sessionManager.threadsUnsaved).toBe(true);
      locked = false;
      if (how === 'quits') {
        await sessionManager.closeAll();
      } else {
        sessionManager.endWithWindows();
        written.push(...vi.mocked(fs.appendFileSync).mock.calls.map(([file, data]) => `${String(file)} ${String(data)}`));
      }
      expect(written.filter((w) => w.includes(id))).toHaveLength(1);
      expect(sessionManager.threadsUnsaved).toBe(false);
    } finally {
      open.mockImplementation(before!);
    }
  });

  it('stops every live agent on quit and keeps their checkpoints', async () => {
    const sessions = [];
    for (const id of ['test-quit-a', 'test-quit-b']) {
      await sessionManager.createSession({
        id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      });
      await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
      sessions.push(sessionManager.getSession(id)!);
    }
    await sessionManager.closeAll();

    expect(sessionManager.count).toBe(0);
    expect(sessionManager.closingCount).toBe(0);
    for (const session of sessions) {
      expect(session.queryHandle!.close).toHaveBeenCalled();
      expect(session.checkpoints.cleanup).not.toHaveBeenCalled();
    }
  });
});

describe('AgentSessionManager turn state for a loading history', () => {
  async function startSession(id: string, win = makeMockWindow()) {
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    return { win, session: sessionManager.getSession(id)! };
  }
  /** A live agent between turns. */
  const idle = { midTurn: false, pendingPromptIds: [], agentLive: true };
  /** No agent: closed, or not up yet. */
  const none = { midTurn: false, pendingPromptIds: [], agentLive: false };
  const sentTypes = (win: ReturnType<typeof makeMockWindow>) =>
    win._send.mock.calls.map(([, event]: [string, AgentEvent | undefined]) => event?.type).filter(Boolean);
  /** Hold the next checkpoint capture of `session` until the returned call. */
  function holdCheckpoint(session: ManagedSession): (ok: boolean) => void {
    let release!: (ok: boolean) => void;
    vi.mocked(session.checkpoints.capture).mockImplementationOnce(() => new Promise<boolean>((r) => { release = r; }));
    return (ok) => release(ok);
  }

  it('says a thread with no live agent runs nothing and asks nothing', () => {
    expect(sessionManager.turnState('test-turn-none')).toEqual(none);
  });

  it('follows a turn from the prompt to its result, with the questions it waits on', async () => {
    await startSession('test-turn-state');
    expect(sessionManager.turnState('test-turn-state')).toEqual(idle);

    await sessionManager.sendMessage('test-turn-state', 'run the tests');
    expect(sessionManager.turnState('test-turn-state')).toEqual({ midTurn: true, pendingPromptIds: [], agentLive: true });

    void mockAdapter.control!.permissionHandler!({ requestId: 'a1', toolName: 'Bash', toolUseId: 'tu_1', toolInput: {} });
    const asked = sessionManager.getEventHistory('test-turn-state').find((e) => e.type === 'permission_request');
    const requestId = (asked as Extract<AgentEvent, { type: 'permission_request' }>).requestId;
    expect(sessionManager.turnState('test-turn-state')).toEqual({ midTurn: true, pendingPromptIds: [requestId], agentLive: true });
    // Read with the page, so the renderer gets both as of the same moment.
    expect(sessionManager.getEventHistoryPage('test-turn-state', 200).turn).toEqual({ midTurn: true, pendingPromptIds: [requestId], agentLive: true });

    await sessionManager.respondToPermission('test-turn-state', { requestId, behavior: 'allow' });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(sessionManager.turnState('test-turn-state')).toEqual(idle));

    await sessionManager.destroySession('test-turn-state');
  });

  it("sends the agent's live background tasks with the page, and drops them with a new process", async () => {
    await startSession('test-turn-tasks');
    const devServer = { taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' };
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [devServer] });
    await vi.waitFor(() => expect(sessionManager.turnState('test-turn-tasks')).toEqual({ ...idle, backgroundTasks: [devServer] }));
    // With the page however short it is: the event that listed it may be older.
    expect(sessionManager.getEventHistoryPage('test-turn-tasks', 1).turn.backgroundTasks).toEqual([devServer]);

    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [] });
    await vi.waitFor(() => expect(sessionManager.turnState('test-turn-tasks')).toEqual(idle));

    await sessionManager.destroySession('test-turn-tasks');
    expect(sessionManager.turnState('test-turn-tasks')).toEqual(none);
  });

  it('lists MCP questions and limit questions too', async () => {
    const limitSettings = { defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: [], workingDirectories: [], cavemanMode: 'off', turnToolCallLimit: 1 };
    settingsMock.getSettings.mockImplementation(() => limitSettings);
    try {
      await startSession('test-turn-asks');
      await sessionManager.sendMessage('test-turn-asks', 'go');
      const before = mockAdapter.lastConfig!.beforeToolUse!;
      await before({ toolName: 'Bash', toolUseId: 'tu_1' });
      void before({ toolName: 'Bash', toolUseId: 'tu_2' });
      void mockAdapter.lastConfig!.onElicitation!(
        { serverName: 'deploy', message: 'Which env?', mode: 'form', requestedSchema: { type: 'object' } },
        new AbortController().signal,
      );

      const history = sessionManager.getEventHistory('test-turn-asks');
      const ids = history.filter((e) => e.type === 'limit_request' || e.type === 'elicitation_request')
        .map((e) => (e as { requestId: string }).requestId);
      expect(ids).toHaveLength(2);
      expect(new Set(sessionManager.turnState('test-turn-asks').pendingPromptIds)).toEqual(new Set(ids));

      await sessionManager.destroySession('test-turn-asks');
    } finally {
      settingsMock.getSettings.mockImplementation(() => ({ defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: [], workingDirectories: [], cavemanMode: 'off' }));
    }
  });

  it('counts an agent still starting up as idle, though idle sleep waits for it', async () => {
    let openGate!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
    await sessionManager.createSession({
      id: 'test-turn-starting', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));

    expect(sessionManager.isMidTurn('test-turn-starting')).toBe(true);
    expect(sessionManager.turnState('test-turn-starting')).toEqual(none);

    openGate();
    await vi.waitFor(() => expect(sessionManager.getSession('test-turn-starting')?.queryHandle).toBeTruthy());
    await sessionManager.destroySession('test-turn-starting');
  });

  it('ends the history of a turn cut short by a close, after its unanswered prompt', async () => {
    const { win, session } = await startSession('test-turn-close');
    await sessionManager.sendMessage('test-turn-close', 'run the tests');
    void mockAdapter.control!.permissionHandler!({ requestId: 'a1', toolName: 'Bash', toolUseId: 'tu_1', toolInput: {} });

    await sessionManager.closeSession('test-turn-close');

    expect(session.eventHistory.slice(-2).map((e) => e.type)).toEqual(['permission_resolved', 'process_exit']);
    expect(sentTypes(win)).toContain('process_exit');
    expect(sessionManager.turnState('test-turn-close')).toEqual(none);
  });

  // Its background tasks (a dev server) run on between turns, and go with it.
  it('says whether the agent is up, between turns too', async () => {
    await startSession('test-turn-live');
    await sessionManager.sendMessage('test-turn-live', 'start the dev server');
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(sessionManager.turnState('test-turn-live')).toEqual(idle));

    // The agent ends by itself: its handle stays, but its process is gone.
    mockAdapter.control!.finish();
    await vi.waitFor(() => expect(sessionManager.getSession('test-turn-live')?.status).toBe('stopped'));
    expect(sessionManager.getSession('test-turn-live')?.queryHandle).toBeTruthy();
    expect(sessionManager.turnState('test-turn-live')).toEqual(none);

    await sessionManager.destroySession('test-turn-live');
  });

  describe('a prompt for a thread whose agent has gone', () => {
    const sentTo = (handle: AgentQueryHandle) => vi.mocked(handle.sendMessage).mock.calls.map(([m]) => m.text);
    /** The agent ends by itself, between turns. */
    async function ended(id: string) {
      const { session, win } = await startSession(id);
      mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'provider-1', model: 'mock-model', tools: [] });
      await vi.waitFor(() => expect(session.status).toBe('running'));
      mockAdapter.control!.finish();
      await vi.waitFor(() => expect(session.status).toBe('stopped'));
      return { session, win };
    }

    it('starts a new agent on the same conversation, and gives it the prompt', async () => {
      const { session, win } = await ended('test-gone-send');
      win._send.mockClear();

      expect(await sessionManager.sendMessage('test-gone-send', 'still there?')).toBe(true);

      expect(mockAdapter.startCallCount).toBe(2);
      expect(mockAdapter.lastConfig?.resumeSessionId).toBe('mock-session-id');
      expect(mockAdapter.handles.map(sentTo)).toEqual([[], ['still there?']]);
      expect(mockAdapter.handles[0].close).toHaveBeenCalled();
      // The window sees it running, so it doesn't resume it as well.
      expect(win._send).toHaveBeenCalledWith(IPC.SESSION_STATUS, 'test-gone-send', 'running');
      expect(sessionManager.turnState('test-gone-send').midTurn).toBe(true);
      expect(session.queryHandle).toBe(mockAdapter.handles[1]);

      // Up again: the next prompt goes to the same agent.
      await sessionManager.sendMessage('test-gone-send', 'and now?');
      expect(mockAdapter.startCallCount).toBe(2);
      await sessionManager.destroySession('test-gone-send');
    });

    it('starts one agent for prompts sent together', async () => {
      await ended('test-gone-two');
      expect(await Promise.all(['one', 'two'].map((t) => sessionManager.sendMessage('test-gone-two', t)))).toEqual([true, true]);
      expect(mockAdapter.startCallCount).toBe(2);
      expect(sentTo(mockAdapter.lastHandle!)).toEqual(['one', 'two']);
      await sessionManager.destroySession('test-gone-two');
    });

    it('gives it to the new agent when the old one ends while the checkpoint is taken', async () => {
      const { session } = await startSession('test-gone-checkpoint');
      const release = holdCheckpoint(session);
      const sent = sessionManager.sendMessage('test-gone-checkpoint', 'run the tests');
      await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('user_message'));
      mockAdapter.control!.finish();
      await vi.waitFor(() => expect(session.status).toBe('stopped'));
      release(true);

      expect(await sent).toBe(true);
      expect(mockAdapter.handles.map(sentTo)).toEqual([[], ['run the tests']]);
      await sessionManager.destroySession('test-gone-checkpoint');
    });

    it("says it didn't go when no agent starts, and tries again for the next", async () => {
      const { session } = await ended('test-gone-failing');
      const start = vi.spyOn(mockAdapter, 'start').mockRejectedValueOnce(new Error('agent not found'));

      expect(await sessionManager.sendMessage('test-gone-failing', 'one')).toBe(false);
      expect(start).toHaveBeenCalledOnce();
      expect(session.status).toBe('error');
      expect(session.eventHistory.some((e) => e.type === 'user_message')).toBe(false);

      expect(await sessionManager.sendMessage('test-gone-failing', 'two')).toBe(true);
      expect(sentTo(mockAdapter.lastHandle!)).toEqual(['two']);
      await sessionManager.destroySession('test-gone-failing');
    });

    it("leaves alone an agent started since, though the status still says 'stopped'", async () => {
      const { session } = await ended('test-gone-restarted');
      await sessionManager.stopQuery('test-gone-restarted');
      await vi.waitFor(() => expect(session.queryHandle).toBe(mockAdapter.handles[1]));
      expect(session.status).toBe('stopped');

      expect(await sessionManager.sendMessage('test-gone-restarted', 'hello')).toBe(true);
      expect(mockAdapter.startCallCount).toBe(2);
      expect(sentTo(mockAdapter.handles[1])).toEqual(['hello']);
      await sessionManager.destroySession('test-gone-restarted');
    });
  });

  it('ends the history of every thread quitting mid-turn, and only those', async () => {
    const { session: busy } = await startSession('test-turn-quit-busy');
    await sessionManager.sendMessage('test-turn-quit-busy', 'run the tests');
    // Its prompt is in the history, but the checkpoint isn't taken yet.
    const { session: sending } = await startSession('test-turn-quit-sending');
    const captured = holdCheckpoint(sending);
    const send = sessionManager.sendMessage('test-turn-quit-sending', 'and the linter');
    await vi.waitFor(() => expect(sending.eventHistory.at(-1)?.type).toBe('user_message'));
    const { session: done } = await startSession('test-turn-quit-done');
    await sessionManager.sendMessage('test-turn-quit-done', 'what changed?');
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(done.eventHistory.at(-1)?.type).toBe('result'));
    const { session: quiet } = await startSession('test-turn-quit-idle');

    await sessionManager.closeAll();

    for (const session of [busy, sending]) {
      expect(session.eventHistory.at(-1)).toEqual({ type: 'process_exit' });
      // Cut off by the quit, which the next start offers to continue.
      expect(session.eventHistory.at(-2)).toEqual({ type: 'turn_cut_off', reason: 'quit', at: expect.any(Number) });
      // Before the log was flushed, which took everything.
      expect(session.logBuffer).toEqual([]);
    }
    for (const session of [done, quiet]) {
      expect(session.eventHistory.map((e) => e.type)).not.toContain('process_exit');
      expect(session.eventHistory.map((e) => e.type)).not.toContain('turn_cut_off');
    }

    // The send that was still on its way gives up, adding nothing.
    captured(true);
    expect(await send).toBe(false);
    expect(sending.eventHistory.at(-1)).toEqual({ type: 'process_exit' });
    expect(sending.logBuffer).toEqual([]);
    expect(sending.queryHandle!.sendMessage).not.toHaveBeenCalled();
  });

  it('counts a thread as working while a background agent runs on after its turn, and quitting cuts it off', async () => {
    const running = (tasks: { taskId: string; taskType: string }[]) => ({ type: 'background_tasks_changed', tasks: tasks.map((t) => ({ ...t, description: '' })) }) as AgentEvent;
    const before = sessionManager.workingCount;
    const { session } = await startSession('test-turn-agent-left');
    const agent = mockAdapter.control!;
    await sessionManager.sendMessage('test-turn-agent-left', 'look into it');
    agent.emitEvent(running([{ taskId: 'a1', taskType: 'local_agent' }]));
    agent.emitEvent({ type: 'result', subtype: 'success', isError: false });
    // A dev server isn't the agent at work.
    const { session: server } = await startSession('test-turn-server-left');
    mockAdapter.control!.emitEvent(running([{ taskId: 'b1', taskType: 'local_bash' }]));
    await vi.waitFor(() => {
      expect(session.eventHistory.at(-1)?.type).toBe('result');
      expect(server.backgroundTasks?.size).toBe(1);
    });

    expect(sessionManager.isMidTurn('test-turn-agent-left')).toBe(false);
    expect(sessionManager.isWorking('test-turn-agent-left')).toBe(true);
    expect(sessionManager.isWorking('test-turn-server-left')).toBe(false);
    expect(sessionManager.workingCount).toBe(before + 1);

    await sessionManager.closeAll();

    expect(session.eventHistory.slice(-2)).toEqual([{ type: 'turn_cut_off', reason: 'quit', at: expect.any(Number) }, { type: 'process_exit' }]);
    expect(server.eventHistory.map((e) => e.type)).not.toContain('turn_cut_off');
  });

  it('says why a quit cut a turn off: an update, or Windows ending the session', async () => {
    const { session } = await startSession('test-turn-quit-update');
    await sessionManager.sendMessage('test-turn-quit-update', 'run the tests');

    await sessionManager.closeAll('update');

    expect(session.eventHistory.slice(-2)).toEqual([
      { type: 'turn_cut_off', reason: 'update', at: expect.any(Number) },
      { type: 'process_exit' },
    ]);
  });

  describe('Windows ending its session', () => {
    /** What was appended to the thread's log at once, not in the background. */
    const written = (id: string) => vi.mocked(fs.appendFileSync).mock.calls
      .filter(([file]) => String(file).includes(id)).flatMap(([, data]) => String(data).trimEnd().split('\n').map((l) => JSON.parse(l) as AgentEvent));
    const cutOff = { type: 'turn_cut_off', reason: 'windows', at: expect.any(Number) };

    it('has the turns it cuts off in their logs before it returns, once, even if a quit follows', async () => {
      const { session: busy } = await startSession('test-end-busy');
      await sessionManager.sendMessage('test-end-busy', 'run the tests');
      const { session: agents } = await startSession('test-end-agents');
      mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [{ taskId: 'a1', taskType: 'local_agent', description: '' }] });
      await vi.waitFor(() => expect(sessionManager.isWorking('test-end-agents')).toBe(true));
      const { session: idle } = await startSession('test-end-idle');
      vi.mocked(fs.appendFileSync).mockClear();

      sessionManager.noteWorking();
      expect(fs.appendFileSync).not.toHaveBeenCalled();
      sessionManager.endWithWindows();

      expect(written('test-end-busy').slice(-2)).toEqual([cutOff, { type: 'process_exit' }]);
      expect(written('test-end-agents').slice(-2)).toEqual([cutOff, { type: 'process_exit' }]);
      expect(written('test-end-idle').map((e) => e.type)).not.toContain('turn_cut_off');
      for (const s of [busy, agents, idle]) expect(s.logBuffer).toEqual([]);

      sessionManager.endWithWindows();
      await sessionManager.closeAll('windows');
      for (const s of [busy, agents]) expect(s.eventHistory.filter((e) => e.type === 'turn_cut_off')).toHaveLength(1);
      expect(openCutOff(busy.eventHistory)).toEqual({ reason: 'windows', at: expect.any(Number) });
    });

    it('counts a turn whose agent Windows ended first, but not one that finished', async () => {
      const { session: killed } = await startSession('test-end-killed');
      await sessionManager.sendMessage('test-end-killed', 'run the tests');
      const killedAgent = mockAdapter.control!;
      const { session: finished } = await startSession('test-end-finished');
      await sessionManager.sendMessage('test-end-finished', 'what changed?');
      const finishedAgent = mockAdapter.control!;

      sessionManager.noteWorking();
      finishedAgent.emitEvent({ type: 'result', subtype: 'success', isError: false });
      await vi.waitFor(() => expect(finished.eventHistory.at(-1)?.type).toBe('result'));
      killedAgent.error(new Error('Claude Code process exited with code 1'));
      finishedAgent.error(new Error('Claude Code process exited with code 1'));
      await vi.waitFor(() => { for (const s of [killed, finished]) expect(s.agentEnded).toBe(true); });
      sessionManager.endWithWindows();

      expect(openCutOff(killed.eventHistory)).toEqual({ reason: 'windows', at: expect.any(Number) });
      expect(openCutOff(finished.eventHistory)).toBeNull();
      await sessionManager.closeAll('windows');
    });
  });

  it("doesn't call a turn cut off when the user closes its thread", async () => {
    const { session } = await startSession('test-turn-close-one');
    await sessionManager.sendMessage('test-turn-close-one', 'run the tests');

    await sessionManager.closeSession('test-turn-close-one');

    expect(session.eventHistory.at(-1)).toEqual({ type: 'process_exit' });
    expect(session.eventHistory.map((e) => e.type)).not.toContain('turn_cut_off');
  });

  it("logs the end of a prompt that didn't reach the agent, so the next start doesn't take it for a crash", async () => {
    const { session } = await startSession('test-turn-send-failed');
    vi.mocked(session.queryHandle!.sendMessage).mockImplementationOnce(() => { throw new Error('pipe closed'); });

    expect(await sessionManager.sendMessage('test-turn-send-failed', 'run the tests')).toBe(false);

    expect(session.eventHistory.slice(-2).map((e) => e.type)).toEqual(['user_message', 'process_exit']);
    expect(sessionManager.turnState('test-turn-send-failed').midTurn).toBe(false);
  });

  it('counts a thread still closing as live, so its unfinished turn is not taken for a crash', async () => {
    await startSession('test-turn-closing');
    await sessionManager.sendMessage('test-turn-closing', 'run the tests');
    const closed = sessionManager.closeSession('test-turn-closing');
    expect(sessionManager.isLive('test-turn-closing')).toBe(true);
    await closed;
    expect(sessionManager.isLive('test-turn-closing')).toBe(false);
  });

  it('sends Continue marked as such, and dismisses a cut-off turn once', async () => {
    const { session } = await startSession('test-turn-continue');
    await sessionManager.sendMessage('test-turn-continue', 'run the tests');
    session.emit!({ type: 'turn_cut_off', reason: 'quit' });
    session.emit!({ type: 'process_exit' });
    session.turnHandle = null;

    expect(await sessionManager.dismissCutOff('test-turn-continue')).toBe(true);
    expect(session.eventHistory.at(-1)).toEqual({ type: 'turn_cut_off_dismissed' });
    // Nothing left to dismiss.
    expect(await sessionManager.dismissCutOff('test-turn-continue')).toBe(false);
    expect(await sessionManager.dismissCutOff('no-such-thread')).toBe(false);

    await sessionManager.sendMessage('test-turn-continue', 'carry on', undefined, undefined, { continued: true });
    expect(session.eventHistory.filter((e) => e.type === 'user_message').at(-1)).toMatchObject({ text: 'carry on', continued: true });
  });

  it('ends the history of a turn cut short by a delete', async () => {
    const { session } = await startSession('test-turn-destroy');
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'Working on it', uuid: 'u1' });
    await vi.waitFor(() => expect(sessionManager.turnState('test-turn-destroy').midTurn).toBe(true));

    await sessionManager.destroySession('test-turn-destroy');

    expect(session.eventHistory.at(-1)).toEqual({ type: 'process_exit' });
  });

  it('counts the turn from its prompt in the history, while the checkpoint is still being taken', async () => {
    const { session } = await startSession('test-turn-gap');
    const release = holdCheckpoint(session);
    const sent = sessionManager.sendMessage('test-turn-gap', 'run the tests');
    await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('user_message'));

    // A window reload now: the page ends with the prompt, and its turn agrees.
    const page = sessionManager.getEventHistoryPage('test-turn-gap', 200);
    expect(page.events.at(-1)?.type).toBe('user_message');
    expect(page.turn).toEqual({ midTurn: true, pendingPromptIds: [], agentLive: true });
    expect(sessionManager.isMidTurn('test-turn-gap')).toBe(true);
    expect(session.queryHandle!.sendMessage).not.toHaveBeenCalled();
    // Idle sleep would kill the agent the prompt is about to go to.
    expect(await sessionManager.sleepSession('test-turn-gap')).toBe(false);
    expect(session.sleepRefusal).toBe('mid-turn');
    expect(session.status).not.toBe('sleeping');

    release(true);
    expect(await sent).toBe(true);
    expect(session.queryHandle!.sendMessage).toHaveBeenCalledTimes(1);
    // The agent has it now, and the turn carries on.
    expect(session.unsentPrompts?.size).toBe(0);
    expect(sessionManager.turnState('test-turn-gap').midTurn).toBe(true);

    await sessionManager.destroySession('test-turn-gap');
  });

  it('ends the turn a prompt began when the prompt never reaches the agent', async () => {
    const { session } = await startSession('test-turn-unsent');

    // The agent is restarted while the checkpoint is taken, and doesn't come back.
    const release = holdCheckpoint(session);
    const sent = sessionManager.sendMessage('test-turn-unsent', 'run the tests');
    await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('user_message'));
    expect(sessionManager.turnState('test-turn-unsent').midTurn).toBe(true);
    mockAdapter.start = vi.fn(async () => { throw new Error('agent not found'); });
    await sessionManager.stopQuery('test-turn-unsent');
    release(true);
    expect(await sent).toBe(false);
    expect(sessionManager.turnState('test-turn-unsent').midTurn).toBe(false);
    expect(sessionManager.isMidTurn('test-turn-unsent')).toBe(false);

    await sessionManager.destroySession('test-turn-unsent');
  });

  describe('a Stop before the agent has the prompt', () => {
    const texts = () => mockAdapter.handles.flatMap((h) => vi.mocked(h.sendMessage).mock.calls.map(([m]) => m.text));

    it('keeps it from the agent while the checkpoint is taken, and ends its turn', async () => {
      const { session } = await startSession('test-stop-unsent');
      const release = holdCheckpoint(session);
      const sent = sessionManager.sendMessage('test-stop-unsent', 'delete everything');
      await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('user_message'));

      await sessionManager.interruptQuery('test-stop-unsent');
      release(true);

      expect(await sent).toBe('stopped');
      expect(texts()).toEqual([]);
      expect(sessionManager.turnState('test-stop-unsent').midTurn).toBe(false);
      // Its text stays in the thread, and a restart doesn't take the turn for a cut-off one.
      expect(session.eventHistory.some((e) => e.type === 'user_message' && e.text === 'delete everything')).toBe(true);
      expect(openCutOff(session.eventHistory, true)).toBeNull();

      // Only that one: the next goes.
      expect(await sessionManager.sendMessage('test-stop-unsent', 'list the files')).toBe(true);
      expect(texts()).toEqual(['list the files']);
      await sessionManager.destroySession('test-stop-unsent');
    });

    it('leaves a prompt sent after the Stop running', async () => {
      const { session } = await startSession('test-stop-then-send');
      const release = holdCheckpoint(session);
      const first = sessionManager.sendMessage('test-stop-then-send', 'oops');
      await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('user_message'));
      await sessionManager.interruptQuery('test-stop-then-send');

      expect(await sessionManager.sendMessage('test-stop-then-send', 'what I meant')).toBe(true);
      release(true);
      expect(await first).toBe('stopped');

      expect(texts()).toEqual(['what I meant']);
      expect(sessionManager.turnState('test-stop-then-send').midTurn).toBe(true);
      expect(session.eventHistory.some((e) => e.type === 'process_exit')).toBe(false);
      await sessionManager.destroySession('test-stop-then-send');
    });

    it("doesn't end a turn that isn't in the history yet, when the next prompt is on its way", async () => {
      const { session } = await startSession('test-stop-next-coming');
      const release = holdCheckpoint(session);
      const first = sessionManager.sendMessage('test-stop-next-coming', 'oops');
      await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('user_message'));
      let interrupted!: () => void;
      vi.mocked(session.queryHandle!.interrupt!).mockImplementationOnce(() => new Promise<void>((r) => { interrupted = r; }));
      const stopping = sessionManager.interruptQuery('test-stop-next-coming');
      const second = sessionManager.sendMessage('test-stop-next-coming', 'what I meant');
      release(true);
      expect(await first).toBe('stopped');
      interrupted();
      await stopping;

      expect(await second).toBe(true);
      expect(session.eventHistory.some((e) => e.type === 'process_exit')).toBe(false);
      await sessionManager.destroySession('test-stop-next-coming');
    });

    it('nor when the adapter drops it', async () => {
      const { session } = await startSession('test-stop-dropped-next');
      await sessionManager.sendMessage('test-stop-dropped-next', 'oops');
      let interrupted!: () => void;
      vi.mocked(session.queryHandle!.interrupt!).mockImplementationOnce(() => new Promise((r) => { interrupted = () => r('unsent'); }));
      const stopping = sessionManager.interruptQuery('test-stop-dropped-next');
      const second = sessionManager.sendMessage('test-stop-dropped-next', 'what I meant');
      interrupted();
      await stopping;

      expect(await second).toBe(true);
      expect(session.eventHistory.some((e) => e.type === 'process_exit')).toBe(false);
      expect(sessionManager.turnState('test-stop-dropped-next').midTurn).toBe(true);
      await sessionManager.destroySession('test-stop-dropped-next');
    });

    it('keeps it from an agent still starting, and from the one started in its place', async () => {
      let open!: () => void;
      mockAdapter.startGate = new Promise<void>((r) => { open = r; });
      await sessionManager.createSession({ id: 'test-stop-starting', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
      const sent = sessionManager.sendMessage('test-stop-starting', 'oops');

      await sessionManager.interruptQuery('test-stop-starting');
      open();

      expect(await sent).toBe('stopped');
      expect(mockAdapter.startCallCount).toBe(2);
      expect(texts()).toEqual([]);
      await sessionManager.destroySession('test-stop-starting');
    });

    it('keeps it from a new thread that is still being set up', async () => {
      let ready!: () => void;
      sessionManager.trackPendingSetup('test-stop-setup', new Promise<void>((r) => { ready = r; }));
      const sent = sessionManager.sendMessage('test-stop-setup', 'oops');
      await sessionManager.interruptQuery('test-stop-setup');

      const { session } = await startSession('test-stop-setup');
      ready();

      expect(await sent).toBe('stopped');
      expect(texts()).toEqual([]);
      expect(session.eventHistory.some((e) => e.type === 'user_message' && e.text === 'oops')).toBe(true);
      await sessionManager.destroySession('test-stop-setup');
    });

    it("ends the turn when the adapter drops it, and says a linked project's note again", async () => {
      const { session } = await startSession('test-stop-dropped');
      session.linkNote = 'Note: b is linked.\n';
      await sessionManager.sendMessage('test-stop-dropped', 'oops');
      vi.mocked(session.queryHandle!.interrupt!).mockResolvedValueOnce('unsent');

      await sessionManager.interruptQuery('test-stop-dropped');
      expect(openCutOff(session.eventHistory, true)).toBeNull();

      await sessionManager.sendMessage('test-stop-dropped', 'go on');
      expect(texts()).toEqual(['Note: b is linked.\noops', 'Note: b is linked.\ngo on']);
      await sessionManager.destroySession('test-stop-dropped');
    });

    it.each([
      ['an agent that was still starting', new PromptUnsentError('had not finished starting'), 'Note: b is linked.\ngo on'],
      ["an agent that had it and wouldn't stop", new Error('timed out'), 'go on'],
    ])("says a linked project's note again only if it was dropped: %s", async (_name, error, next) => {
      const { session } = await startSession('test-stop-note');
      session.linkNote = 'Note: b is linked.\n';
      await sessionManager.sendMessage('test-stop-note', 'oops');
      vi.mocked(session.queryHandle!.interrupt!).mockRejectedValueOnce(error);
      const starts = mockAdapter.startCallCount;

      await sessionManager.interruptQuery('test-stop-note');
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
      await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());
      await sessionManager.sendMessage('test-stop-note', 'go on');
      expect(texts().at(-1)).toBe(next);
      await sessionManager.destroySession('test-stop-note');
    });

    it('still hands it to the new agent when the user switches agents', async () => {
      const other = new MockAdapter();
      (other as { id: string }).id = 'other';
      extraAdapters = { other };
      const { session } = await startSession('test-switch-unsent');
      const release = holdCheckpoint(session);
      const sent = sessionManager.sendMessage('test-switch-unsent', 'run the tests');
      await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('user_message'));

      await sessionManager.switchAgent('test-switch-unsent', 'other', { transcript: false });
      release(true);

      expect(await sent).toBe(true);
      expect(texts()).toEqual([]);
      expect(other.handles.flatMap((h) => vi.mocked(h.sendMessage).mock.calls.map(([m]) => m.text))).toEqual(['run the tests']);
      await sessionManager.destroySession('test-switch-unsent');
    });
  });

  describe('says whose result it is when a message was sent after the Stop', () => {
    const results = (session: ManagedSession) => session.eventHistory.flatMap((e) => (e.type === 'result' ? [!!e.overtaken] : []));
    const end = () => mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });

    it("the stopped turn's, reported late", async () => {
      const { session } = await startSession('test-late-result');
      await sessionManager.sendMessage('test-late-result', 'oops');
      await sessionManager.interruptQuery('test-late-result');
      await sessionManager.sendMessage('test-late-result', 'what I meant');

      end();
      await vi.waitFor(() => expect(results(session)).toEqual([true]));
      expect(sessionManager.turnState('test-late-result').midTurn).toBe(true);
      end();
      await vi.waitFor(() => expect(results(session)).toEqual([true, false]));
      expect(sessionManager.turnState('test-late-result').midTurn).toBe(false);
      await sessionManager.destroySession('test-late-result');
    });

    it("the new one's, when the stopped prompt never reached the agent, which reports nothing for it", async () => {
      const { session } = await startSession('test-unsent-result');
      const release = holdCheckpoint(session);
      const first = sessionManager.sendMessage('test-unsent-result', 'oops');
      await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('user_message'));
      await sessionManager.interruptQuery('test-unsent-result');
      release(true);
      await first;
      await sessionManager.sendMessage('test-unsent-result', 'what I meant');

      end();
      await vi.waitFor(() => expect(results(session)).toEqual([false]));
      await sessionManager.destroySession('test-unsent-result');
    });

    it("the new one's, when the agent says its turn begins and reported none for the stopped one", async () => {
      const { session } = await startSession('test-no-result');
      await sessionManager.sendMessage('test-no-result', 'oops');
      await sessionManager.interruptQuery('test-no-result');
      await sessionManager.sendMessage('test-no-result', 'what I meant');
      mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'mock-model', tools: [] });

      end();
      await vi.waitFor(() => expect(results(session)).toEqual([false]));
      expect(sessionManager.turnState('test-no-result').midTurn).toBe(false);
      await sessionManager.destroySession('test-no-result');
    });

    it("a turn's that had ended, while its files were listed", async () => {
      const { session } = await startSession('test-ended-result');
      await sessionManager.sendMessage('test-ended-result', 'make a chart');
      turnFiles.found = [{ path: 'chart.png', absPath: '/repo/chart.png', kind: 'image', size: 70 }];
      let listed!: () => void;
      turnFiles.listing = new Promise<void>((r) => { listed = r; });
      end();
      await vi.waitFor(() => expect(turnFiles.instances[0]?.finished).toBe(true));
      await sessionManager.interruptQuery('test-ended-result');
      await sessionManager.sendMessage('test-ended-result', 'now a table');
      listed();

      await vi.waitFor(() => expect(results(session)).toEqual([true]));
      end();
      await vi.waitFor(() => expect(results(session)).toEqual([true, false]));
      await sessionManager.destroySession('test-ended-result');
    });
  });

  it('puts a message sent again in place of the try a usage limit turned away', async () => {
    const { session } = await startSession('test-sent-again');
    const texts = () => session.eventHistory.flatMap((e) => (e.type === 'user_message' ? [e.text] : []));
    await sessionManager.sendMessage('test-sent-again', 'hello');
    await sessionManager.sendMessage('test-sent-again', 'fix it');
    const first = session.eventHistory.findLast((e) => e.type === 'user_message')!.uuid!;

    await sessionManager.sendMessage('test-sent-again', 'fix it', undefined, undefined, { replaces: [first] });

    expect(texts()).toEqual(['hello', 'fix it']);
    expect(session.eventHistory.some((e) => 'uuid' in e && e.uuid === first)).toBe(false);
    await sessionManager.destroySession('test-sent-again');
  });

  it('gives the window each older event once after a message in them was sent again', async () => {
    const id = 'test-sent-again-pages';
    const { session } = await startSession(id);
    for (const text of ['hello', 'fix it', 'newer']) await sessionManager.sendMessage(id, text);
    const before = [...session.eventHistory];
    const first = before.find((e) => e.type === 'user_message' && e.text === 'fix it') as Extract<AgentEvent, { type: 'user_message' }>;
    const shown = sessionManager.getEventHistoryPage(id, before.length - before.indexOf(first) - 1);

    await sessionManager.sendMessage(id, 'fix it', undefined, undefined, { replaces: [first.uuid!] });

    const older = sessionManager.getEventHistoryPage(id, 200, shown.startIndex);
    expect([...older.events.filter((e) => e.type !== 'sent_again'), ...shown.events]).toEqual(before.filter((e) => e !== first));
    await sessionManager.destroySession(id);
  });

  it('ends the turn a prompt began when the agent refuses it', async () => {
    const { session } = await startSession('test-turn-refused');
    vi.mocked(session.queryHandle!.sendMessage).mockImplementationOnce(() => { throw new Error('transport closed'); });

    expect(await sessionManager.sendMessage('test-turn-refused', 'run the tests')).toBe(false);
    expect(sessionManager.turnState('test-turn-refused').midTurn).toBe(false);

    // A prompt the agent refuses mid-turn leaves that turn running.
    await sessionManager.sendMessage('test-turn-refused', 'run the tests');
    vi.mocked(session.queryHandle!.sendMessage).mockImplementationOnce(() => { throw new Error('transport closed'); });
    expect(await sessionManager.sendMessage('test-turn-refused', 'and the linter')).toBe(false);
    expect(sessionManager.turnState('test-turn-refused').midTurn).toBe(true);

    await sessionManager.destroySession('test-turn-refused');
  });

  it('ends the turn only once its result is in the history, so a page and its turn agree throughout', async () => {
    const { session } = await startSession('test-turn-result');
    await sessionManager.sendMessage('test-turn-result', 'make a chart');
    turnFiles.found = [{ path: 'chart.png', absPath: '/repo/chart.png', kind: 'image', size: 70 }];
    let listed!: () => void;
    turnFiles.listing = new Promise<void>((r) => { listed = r; });
    /** Whether a page read now ends with the result, checking its turn says the same. */
    const ended = () => {
      const page = sessionManager.getEventHistoryPage('test-turn-result', 200);
      const over = page.events.at(-1)?.type === 'result';
      expect(page.turn.midTurn).toBe(!over);
      return over;
    };
    expect(ended()).toBe(false);

    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(turnFiles.instances[0]?.finished).toBe(true));
    // The turn's files are still being listed: no result yet, so still mid-turn.
    expect(ended()).toBe(false);
    expect(await sessionManager.sleepSession('test-turn-result')).toBe(false);

    listed();
    for (let i = 0; i < 50 && !ended(); i++) await new Promise((r) => setTimeout(r, 0));
    expect(ended()).toBe(true);
    expect(session.eventHistory.slice(-2).map((e) => e.type)).toEqual(['files_made', 'result']);

    await sessionManager.destroySession('test-turn-result');
  });

  it('keeps the next turn going when its prompt is sent while the last result is logged', async () => {
    await startSession('test-turn-next');
    await sessionManager.sendMessage('test-turn-next', 'make a chart');
    turnFiles.found = [{ path: 'chart.png', absPath: '/repo/chart.png', kind: 'image', size: 70 }];
    let listed!: () => void;
    turnFiles.listing = new Promise<void>((r) => { listed = r; });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(turnFiles.instances[0]?.finished).toBe(true));

    expect(await sessionManager.sendMessage('test-turn-next', 'now a table')).toBe(true);
    listed();
    await vi.waitFor(() => expect(sessionManager.getEventHistory('test-turn-next').at(-1)?.type).toBe('result'));
    expect(sessionManager.turnState('test-turn-next').midTurn).toBe(true);

    await sessionManager.destroySession('test-turn-next');
  });

  it('writes no process_exit when the result lands while the agent is killed, and nothing after the close', async () => {
    mockAdapter.pid = 7100;
    const { win, session } = await startSession('test-turn-kill-result');
    await sessionManager.sendMessage('test-turn-kill-result', 'make a chart');
    turnFiles.found = [{ path: 'chart.png', absPath: '/repo/chart.png', kind: 'image', size: 70 }];
    let listed!: () => void;
    turnFiles.listing = new Promise<void>((r) => { listed = r; });
    agentTree.kill.mockImplementationOnce(async () => {
      // The agent finishes the turn as it is killed, and the turn's files
      // are still being listed when the kill ends.
      mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
      await vi.waitFor(() => expect(turnFiles.instances[0]?.finished).toBe(true));
      setTimeout(listed, 20);
    });

    await sessionManager.closeSession('test-turn-kill-result');

    const types = session.eventHistory.map((e) => e.type);
    expect(types.slice(-2)).toEqual(['files_made', 'result']);
    expect(types).not.toContain('process_exit');
    expect(session.logBuffer).toEqual([]);
    // Nothing more lands once it's closed.
    const sent = win._send.mock.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(session.eventHistory.map((e) => e.type)).toEqual(types);
    expect(session.logBuffer).toEqual([]);
    expect(win._send.mock.calls.slice(sent).filter(([channel]: [string]) => channel !== IPC.SESSION_STATUS)).toEqual([]);
  });

  it('ends a turn the agent starts by itself while it is killed, with nothing from it after', async () => {
    mockAdapter.pid = 7200;
    const { session } = await startSession('test-turn-kill-start');
    expect(sessionManager.turnState('test-turn-kill-start').midTurn).toBe(false);
    let saved!: () => void;
    attachments.storeToolImages.mockImplementationOnce(async (_id: string, event: any) => {
      await new Promise<void>((r) => { saved = r; });
      const { imageData: _images, ...rest } = event;
      return { ...rest, images: [{ file: 'tool0.png' }] };
    });
    agentTree.kill.mockImplementationOnce(async () => {
      // A background task finished: the agent takes it up by itself as it
      // is killed, and a screenshot it took is still being saved after.
      mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'The build finished', uuid: 'u1' });
      mockAdapter.control!.emitEvent({
        type: 'tool_result', toolUseId: 'tu1', content: '', imageData: [{ data: 'iVBOR', mediaType: 'image/png' }],
      });
      await vi.waitFor(() => expect(attachments.storeToolImages).toHaveBeenCalled());
    });

    await sessionManager.closeSession('test-turn-kill-start');

    expect(session.eventHistory.slice(-2).map((e) => e.type)).toEqual(['assistant_text', 'process_exit']);
    saved();
    await new Promise((r) => setTimeout(r, 20));
    expect(session.eventHistory.at(-1)).toEqual({ type: 'process_exit' });
    expect(session.logBuffer).toEqual([]);
  });
});

describe('AgentSessionManager sleep and wake', () => {
  /** A live session whose provider session has initialised (status 'running'). */
  async function startSession(id: string) {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'provider-1', model: 'mock-model', tools: [] });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.status).toBe('running'));
    return { win, session: sessionManager.getSession(id)! };
  }

  const statusesSent = (win: ReturnType<typeof makeMockWindow>, id: string) =>
    win._send.mock.calls
      .filter(([channel, sessionId]: [string, string]) => channel === IPC.SESSION_STATUS && sessionId === id)
      .map(([, , status]: [string, string, string]) => status);

  it('kills the agent but keeps the session open and reports it sleeping', async () => {
    mockAdapter.pid = 6100;
    const { win, session } = await startSession('test-sleep');
    const handle = session.queryHandle!;

    expect(await sessionManager.sleepSession('test-sleep')).toBe(true);

    expect(agentTree.kill).toHaveBeenCalledWith(6100);
    expect(agentTree.kill.mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(handle.close).mock.invocationCallOrder[0]);
    expect(sessionManager.getSession('test-sleep')).toBe(session);
    expect(session.status).toBe('sleeping');
    expect(session.queryHandle).toBeNull();
    expect(statusesSent(win, 'test-sleep').at(-1)).toBe('sleeping');

    await sessionManager.destroySession('test-sleep');
  });

  it('starts its agent again for the next message once the API key has changed, and lets the new key be', async () => {
    const { session } = await startSession('test-key-changed');
    const starts = vi.spyOn(mockAdapter, 'start');
    vi.mocked(markApiKeyRejected).mockClear();
    vi.mocked(apiKeyVersion).mockReturnValue(1);
    try {
      // The old key, turned down after the new one was saved.
      session.emit!({ type: 'error', message: 'Invalid API key', keyRejected: true });
      expect(markApiKeyRejected).not.toHaveBeenCalled();

      await sessionManager.sendMessage('test-key-changed', 'again');
      expect(starts).toHaveBeenCalledOnce();
      session.emit!({ type: 'error', message: 'Invalid API key', keyRejected: true });
      expect(markApiKeyRejected).toHaveBeenCalledExactlyOnceWith('mock');
    } finally {
      vi.mocked(apiKeyVersion).mockReturnValue(0);
      starts.mockRestore();
      await sessionManager.destroySession('test-key-changed');
    }
  });

  it("lists a thread's agent process, with its executable, while it runs, and not once asleep", async () => {
    mockAdapter.pid = 6150;
    await startSession('test-sleep-pids');
    const mine = () => sessionManager.agentProcesses().filter((a) => a.thread === 'test-sleep-pids');
    expect(mine()).toEqual([{ thread: 'test-sleep-pids', pid: 6150, exe: 'claude.exe' }]);

    await sessionManager.sleepSession('test-sleep-pids');
    expect(mine()).toEqual([]);

    await sessionManager.destroySession('test-sleep-pids');
  });

  it('is not reported as the conversation ending or as an error', async () => {
    mockAdapter.pid = 6200;
    const { win } = await startSession('test-sleep-quiet');
    agentTree.kill.mockImplementationOnce(async () => {
      mockAdapter.control!.error(new Error('Claude Code process exited with code 1'));
      await new Promise((r) => setTimeout(r, 10));
    });

    await sessionManager.sleepSession('test-sleep-quiet');
    await new Promise((r) => setTimeout(r, 20));

    const events = win._send.mock.calls.map(([, event]: [string, AgentEvent | undefined]) => event?.type);
    expect(events).not.toContain('error');
    expect(events).not.toContain('process_exit');
    expect(statusesSent(win, 'test-sleep-quiet')).not.toContain('stopped');
    const { triggerTurnAutoSave } = await import('./memory-autosave.js');
    expect(triggerTurnAutoSave).not.toHaveBeenCalled();

    await sessionManager.destroySession('test-sleep-quiet');
  });

  const mcpStatusesSent = (win: ReturnType<typeof makeMockWindow>, id: string): McpServerInfo[][] =>
    win._send.mock.calls
      .filter(([channel, sessionId]: [string, string]) => channel === IPC.AGENT_MCP_STATUS && sessionId === id)
      .map(([, , servers]: [string, string, McpServerInfo[]]) => servers);

  it("tells the renderer the agent's MCP servers when it wakes, without waiting for a message", async () => {
    // Claude Code reports them (system_init) only with the first prompt.
    mockAdapter.mcpServers = async () => [{ name: 'linear', status: 'connected' }];
    const { win } = await startSession('test-wake-mcp');
    await sessionManager.sleepSession('test-wake-mcp');
    win._send.mockClear();

    sessionManager.wakeSession('test-wake-mcp');

    await vi.waitFor(() => expect(mcpStatusesSent(win, 'test-wake-mcp')).toEqual([[{ name: 'linear', status: 'connected' }]]));
    expect(mockAdapter.lastHandle!.sendMessage).not.toHaveBeenCalled();

    await sessionManager.destroySession('test-wake-mcp');
  });

  /** Run `body` with the start-up asks `pollMs` apart, `polls` at most. */
  async function withPolls(pollMs: number, polls: number, body: () => Promise<void>) {
    const { mcpStartPollMs, mcpStartPolls } = sessionManager;
    Object.assign(sessionManager, { mcpStartPollMs: pollMs, mcpStartPolls: polls });
    try {
      await body();
    } finally {
      Object.assign(sessionManager, { mcpStartPollMs, mcpStartPolls });
    }
  }

  it('asks again while a server is still connecting, sending only what changed', () => withPolls(1, 15, async () => {
    const answers: McpServerInfo[][] = [
      [{ name: 'linear', status: 'pending' }],
      [{ name: 'linear', status: 'pending' }],
      [{ name: 'linear', status: 'connected' }],
    ];
    mockAdapter.mcpServers = async () => answers.shift() ?? [{ name: 'linear', status: 'failed' }];
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-mcp-poll', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });

    await vi.waitFor(() => expect(answers).toHaveLength(0));
    await new Promise((r) => setTimeout(r, 20));
    // Once none is connecting it stops.
    expect(mcpStatusesSent(win, 'test-mcp-poll')).toEqual([
      [{ name: 'linear', status: 'pending' }],
      [{ name: 'linear', status: 'connected' }],
    ]);
    expect(mockAdapter.lastHandle!.listMcpServers).toHaveBeenCalledTimes(3);

    await sessionManager.destroySession('test-mcp-poll');
  }));

  it('asks an agent with no MCP servers once, and says it has none', () => withPolls(1, 15, async () => {
    mockAdapter.mcpServers = async () => [];
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-mcp-none', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });

    await vi.waitFor(() => expect(mcpStatusesSent(win, 'test-mcp-none')).toEqual([[]]));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockAdapter.lastHandle!.listMcpServers).toHaveBeenCalledTimes(1);

    await sessionManager.destroySession('test-mcp-none');
  }));

  const systemInfoSent = (win: ReturnType<typeof makeMockWindow>, id: string): AgentSystemInfo[] =>
    win._send.mock.calls
      .filter(([channel, sessionId]: [string, string]) => channel === IPC.AGENT_SYSTEM_INFO_CHANGED && sessionId === id)
      .map(([, , info]: [string, string, AgentSystemInfo]) => info);

  /** A session whose agent has reported `report` (its system_init). */
  async function reported(id: string, report: Partial<Extract<AgentEvent, { type: 'system_init' }>>) {
    const win = makeMockWindow();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'provider-1', model: 'mock-model', tools: [], ...report });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.status).toBe('running'));
    return win;
  }

  it("keeps what the agent has from its report, and tells the renderer", async () => {
    const win = await reported('test-info-init', { tools: ['Read'], skills: ['review'], slashCommands: ['review'], mcpServers: [{ name: 'linear', status: 'connected' }] });
    const info = { tools: ['Read'], agents: [], skills: ['review'], slashCommands: ['review'], mcpServers: [{ name: 'linear', status: 'connected' }] };

    expect(sessionManager.getSystemInfo('test-info-init')).toEqual(info);
    expect(systemInfoSent(win, 'test-info-init').at(-1)).toEqual(info);

    await sessionManager.destroySession('test-info-init');
  });

  it("asks a woken agent for its slash commands, given its last report's, and keeps its live MCP status", () => withPolls(1, 15, async () => {
    const win = await reported('test-wake-cmds', { skills: ['review'], slashCommands: ['review', 'mcp__tiny__greet'], mcpServers: [{ name: 'linear', status: 'needs-auth' }] });
    await sessionManager.sleepSession('test-wake-cmds');
    mockAdapter.slashCommands = async (last) => ['new-skill', ...last];
    mockAdapter.mcpServers = async () => [{ name: 'linear', status: 'connected' }];
    win._send.mockClear();

    sessionManager.wakeSession('test-wake-cmds');

    const info = { tools: [], agents: [], skills: ['review'], slashCommands: ['new-skill', 'review', 'mcp__tiny__greet'], mcpServers: [{ name: 'linear', status: 'connected' }] };
    await vi.waitFor(() => expect(systemInfoSent(win, 'test-wake-cmds')).toEqual([info]));
    expect(mockAdapter.lastHandle!.listSlashCommands).toHaveBeenCalledWith(['review', 'mcp__tiny__greet']);
    expect(sessionManager.getSystemInfo('test-wake-cmds')).toEqual(info);
    // Asked once more a poll later, in case it hadn't loaded them all; no more.
    await new Promise((r) => setTimeout(r, 20));
    expect(mockAdapter.lastHandle!.listSlashCommands).toHaveBeenCalledTimes(2);
    expect(mockAdapter.lastHandle!.sendMessage).not.toHaveBeenCalled();

    await sessionManager.destroySession('test-wake-cmds');
  }));

  it('stops asking for slash commands once the agent has reported its own', () => withPolls(200, 1_000, async () => {
    // A server connecting forever: the asks go on, commands' don't.
    mockAdapter.mcpServers = async () => [{ name: 'linear', status: 'pending' }];
    mockAdapter.slashCommands = async () => ['early-skill'];
    const win = makeMockWindow();
    await sessionManager.createSession({ id: 'test-cmds-init', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastHandle?.listSlashCommands).toHaveBeenCalledTimes(1));

    // A prompt went: the agent's report is the newest now.
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'provider-1', model: 'mock-model', tools: [], slashCommands: ['review'] });
    await vi.waitFor(() => expect(sessionManager.getSession('test-cmds-init')?.status).toBe('running'));
    const asked = vi.mocked(mockAdapter.lastHandle!.listMcpServers!).mock.calls.length;
    // Past the second ask's poll.
    await new Promise((r) => setTimeout(r, 450));

    expect(vi.mocked(mockAdapter.lastHandle!.listMcpServers!).mock.calls.length).toBeGreaterThan(asked);
    expect(mockAdapter.lastHandle!.listSlashCommands).toHaveBeenCalledTimes(1);
    expect(sessionManager.getSystemInfo('test-cmds-init')?.slashCommands).toEqual(['review']);
    expect(systemInfoSent(win, 'test-cmds-init').at(-1)?.slashCommands).toEqual(['review']);

    await sessionManager.destroySession('test-cmds-init');
  }));

  it('keeps the MCP status the renderer reads, but not an asleep agent\'s none', async () => {
    await reported('test-info-drawer', { mcpServers: [{ name: 'linear', status: 'needs-auth' }] });
    const handle = sessionManager.getSession('test-info-drawer')!.queryHandle!;
    handle.listMcpServers = vi.fn(async () => [{ name: 'linear', status: 'connected' as const }]);

    await sessionManager.listMcpServers('test-info-drawer');
    expect(sessionManager.getSystemInfo('test-info-drawer')?.mcpServers).toEqual([{ name: 'linear', status: 'connected' }]);

    await sessionManager.sleepSession('test-info-drawer');
    expect(await sessionManager.listMcpServers('test-info-drawer')).toEqual([]);
    expect(sessionManager.getSystemInfo('test-info-drawer')?.mcpServers).toEqual([{ name: 'linear', status: 'connected' }]);

    await sessionManager.destroySession('test-info-drawer');
  });

  it('stops asking once the agent is put to sleep', () => withPolls(5, 1_000, async () => {
    mockAdapter.mcpServers = async () => [{ name: 'linear', status: 'pending' }];
    await startSession('test-mcp-poll-sleep');
    const handle = mockAdapter.lastHandle!;
    await vi.waitFor(() => expect(handle.listMcpServers).toHaveBeenCalled());

    await sessionManager.sleepSession('test-mcp-poll-sleep');
    const asked = vi.mocked(handle.listMcpServers!).mock.calls.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(vi.mocked(handle.listMcpServers!).mock.calls.length).toBe(asked);

    await sessionManager.destroySession('test-mcp-poll-sleep');
  }));

  it('wakes on the same transcript with its mode, controls and always-allowed tools', async () => {
    const { win, session } = await startSession('test-wake');
    await sessionManager.setMode('test-wake', 'plan');
    await sessionManager.setControl('test-wake', 'thinking', 'low');
    session.alwaysAllowedTools.add('Bash(npm test)');

    await sessionManager.sleepSession('test-wake');
    sessionManager.wakeSession('test-wake');

    expect(session.status).toBe('running');
    expect(statusesSent(win, 'test-wake').at(-1)).toBe('running');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    expect(mockAdapter.lastConfig).toMatchObject({
      resumeSessionId: 'mock-session-id',
      permissionMode: 'plan',
      controls: expect.objectContaining({ thinking: 'low' }),
    });
    expect(mockAdapter.lastConfig!.alwaysAllowedTools).toBe(session.alwaysAllowedTools);
    expect(session.alwaysAllowedTools.has('Bash(npm test)')).toBe(true);

    await sessionManager.destroySession('test-wake');
  });

  it("won't sleep mid-turn, whatever the renderer thinks", async () => {
    await startSession('test-sleep-turn');

    await sessionManager.sendMessage('test-sleep-turn', 'run the tests');
    expect(await sessionManager.sleepSession('test-sleep-turn')).toBe(false);

    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(async () => expect(await sessionManager.sleepSession('test-sleep-turn')).toBe(true));

    await sessionManager.destroySession('test-sleep-turn');
  });

  it('counts a turn the agent starts itself, and an interrupt ends it', async () => {
    await startSession('test-sleep-own-turn');

    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'A background task finished.', uuid: 'u1' });
    await vi.waitFor(() => expect(sessionManager.getSession('test-sleep-own-turn')!.turnHandle).not.toBeNull());
    expect(await sessionManager.sleepSession('test-sleep-own-turn')).toBe(false);

    await sessionManager.interruptQuery('test-sleep-own-turn');
    expect(await sessionManager.sleepSession('test-sleep-own-turn')).toBe(true);

    await sessionManager.destroySession('test-sleep-own-turn');
  });

  it('counts a turn from its start, before the agent has said anything', async () => {
    const { session } = await startSession('test-sleep-turn-start');

    mockAdapter.control!.emitEvent({ type: 'turn_started' });
    await vi.waitFor(() => expect(sessionManager.turnState('test-sleep-turn-start').midTurn).toBe(true));
    expect(await sessionManager.sleepSession('test-sleep-turn-start')).toBe(false);
    // The session manager's own: not for the thread.
    expect(session.eventHistory.map((e) => e.type)).not.toContain('turn_started');

    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(async () => expect(await sessionManager.sleepSession('test-sleep-turn-start')).toBe(true));

    await sessionManager.destroySession('test-sleep-turn-start');
  });

  it('an empty turn ends without a result', async () => {
    const { session } = await startSession('test-sleep-empty-turn');

    mockAdapter.control!.emitEvent({ type: 'turn_started' });
    await vi.waitFor(() => expect(sessionManager.turnState('test-sleep-empty-turn').midTurn).toBe(true));
    mockAdapter.control!.emitEvent({ type: 'turn_empty' });
    await vi.waitFor(() => expect(sessionManager.turnState('test-sleep-empty-turn').midTurn).toBe(false));

    expect(session.eventHistory.map((e) => e.type)).not.toContain('result');
    expect(await sessionManager.sleepSession('test-sleep-empty-turn')).toBe(true);
    await sessionManager.destroySession('test-sleep-empty-turn');
  });

  it('a background subagent working after the turn ends does not start one', async () => {
    const { win } = await startSession('test-sleep-subagent');

    mockAdapter.control!.emitEvent({
      type: 'assistant_tool_use', toolName: 'Grep', toolInput: {}, toolUseId: 'tu-sub', uuid: 'sub-1', parentToolUseId: 'tu-agent',
    });
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'Report', uuid: 'sub-2', parentToolUseId: 'tu-agent' });
    // Drained in order: once this marker shows, the subagent's events were handled.
    mockAdapter.control!.emitEvent({ type: 'status', message: 'marker' });
    await vi.waitFor(() => expect(win._send.mock.calls.some(
      ([, event]: [string, AgentEvent | undefined]) => event?.type === 'status' && event.message === 'marker',
    )).toBe(true));

    expect(sessionManager.getSession('test-sleep-subagent')!.turnHandle).toBeNull();
    expect(await sessionManager.sleepSession('test-sleep-subagent')).toBe(true);

    await sessionManager.destroySession('test-sleep-subagent');
  });

  it('a stop while waking waits for the old agent and leaves one agent running', async () => {
    mockAdapter.pid = 7100;
    const { session } = await startSession('test-wake-stop');
    let releaseKill!: () => void;
    agentTree.kill.mockImplementationOnce(() => new Promise<void>((r) => { releaseKill = () => r(); }));
    const sleeping = sessionManager.sleepSession('test-wake-stop');
    await vi.waitFor(() => expect(releaseKill).toBeDefined());
    const startsBefore = mockAdapter.startCallCount;

    sessionManager.wakeSession('test-wake-stop');
    const sent = sessionManager.sendMessage('test-wake-stop', 'still there?');
    const stopping = sessionManager.interruptQuery('test-wake-stop');
    await new Promise((r) => setTimeout(r, 30));
    // Nothing starts while the old agent is still being killed
    expect(mockAdapter.startCallCount).toBe(startsBefore);

    releaseKill();
    await sleeping;
    await stopping;
    // Sent before the Stop, so the new agent doesn't get it.
    await expect(sent).resolves.toBe('stopped');
    expect(session.queryHandle!.sendMessage).not.toHaveBeenCalled();
    const running = mockAdapter.handles.filter((h) => vi.mocked(h.close).mock.calls.length === 0);
    expect(running).toEqual([session.queryHandle]);

    await sessionManager.destroySession('test-wake-stop');
  });

  it('wakes when sent a message and delivers it to the new agent', async () => {
    const { session } = await startSession('test-wake-send');
    await sessionManager.sleepSession('test-wake-send');

    const sent = await sessionManager.sendMessage('test-wake-send', 'Are you there?');

    expect(sent).toBe(true);
    expect(mockAdapter.startCallCount).toBe(2);
    expect(session.status).toBe('running');
    expect(session.queryHandle).toBe(mockAdapter.lastHandle);
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Are you there?' }));

    await sessionManager.destroySession('test-wake-send');
  });

  it('keeps the time a message was sent, not when the wake let it through', async () => {
    await startSession('test-wake-time');
    await sessionManager.sleepSession('test-wake-time');
    let now = 1_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const sending = sessionManager.sendMessage('test-wake-time', 'Are you there?');
      // The wake takes a minute.
      now = 61_000;
      expect(await sending).toBe(true);
    } finally {
      clock.mockRestore();
    }

    const prompt = sessionManager.getEventHistory('test-wake-time').find((e) => e.type === 'user_message');
    expect(prompt).toMatchObject({ text: 'Are you there?', at: 1_000 });

    await sessionManager.destroySession('test-wake-time');
  });

  it('wakes back into starting when the agent had not initialised yet', async () => {
    await sessionManager.createSession({
      id: 'test-wake-starting', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-wake-starting')?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession('test-wake-starting')!;
    expect(session.status).toBe('starting');

    expect(await sessionManager.sleepSession('test-wake-starting')).toBe(true);
    sessionManager.wakeSession('test-wake-starting');

    expect(session.status).toBe('starting');
    await sessionManager.destroySession('test-wake-starting');
  });

  it('stays awake while a permission is pending', async () => {
    const { session } = await startSession('test-sleep-perm');
    void mockAdapter.control!.permissionHandler!({
      requestId: 'a1', toolName: 'Bash', toolUseId: 'tu_1', toolInput: {},
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(await sessionManager.sleepSession('test-sleep-perm')).toBe(false);
    expect(session.status).toBe('running');
    expect(session.queryHandle).not.toBeNull();

    await sessionManager.destroySession('test-sleep-perm');
  });

  it('stays awake while the agent reports a background task, and sleeps once none is left', async () => {
    const { session } = await startSession('test-sleep-bg');
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [{ taskId: 'b1', description: 'npm run dev' }] });
    await vi.waitFor(() => expect(session.backgroundTasks?.size).toBe(1));

    expect(await sessionManager.sleepSession('test-sleep-bg')).toBe(false);
    expect(session.status).toBe('running');

    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [] });
    await vi.waitFor(() => expect(session.backgroundTasks?.size).toBe(0));
    // The agent is about to start a turn to report on it.
    expect(await sessionManager.sleepSession('test-sleep-bg')).toBe(false);
    const later = Date.now() + 31_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      expect(await sessionManager.sleepSession('test-sleep-bg')).toBe(true);
    } finally {
      clock.mockRestore();
    }

    await sessionManager.destroySession('test-sleep-bg');
  });

  it('stays awake while the agent has a prompt scheduled for itself', async () => {
    const { session } = await startSession('test-sleep-scheduled');
    mockAdapter.control!.emitEvent({ type: 'scheduled_prompts', prompts: [{ id: 'c1', recurring: true }] });
    await vi.waitFor(() => expect(session.scheduledPrompts).toHaveLength(1));
    expect(await sessionManager.sleepSession('test-sleep-scheduled')).toBe(false);

    mockAdapter.control!.emitEvent({ type: 'scheduled_prompts', prompts: [] });
    await vi.waitFor(async () => expect(await sessionManager.sleepSession('test-sleep-scheduled')).toBe(true));
    await sessionManager.destroySession('test-sleep-scheduled');
  });

  it('keeps only the scheduled prompts a restarted agent brings back', async () => {
    const { session } = await startSession('test-scheduled-restart');
    mockAdapter.control!.emitEvent({ type: 'scheduled_prompts', prompts: [
      { id: 'c1', recurring: true }, { id: 'wakeup', dueAt: Date.now() + 60_000, untilExit: true },
    ] });
    await vi.waitFor(() => expect(session.scheduledPrompts).toHaveLength(2));

    await sessionManager.stopQuery('test-scheduled-restart');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());

    expect(session.scheduledPrompts).toEqual([{ id: 'c1', recurring: true }]);
    expect(mockAdapter.lastConfig!.scheduledPrompts).toEqual([{ id: 'c1', recurring: true }]);
    await sessionManager.destroySession('test-scheduled-restart');
  });

  it("doesn't expect Claude's from the agent the thread switches to", async () => {
    const { session } = await startSession('test-scheduled-switch');
    mockAdapter.control!.emitEvent({ type: 'scheduled_prompts', prompts: [{ id: 'c1', recurring: true }] });
    await vi.waitFor(() => expect(session.scheduledPrompts).toHaveLength(1));
    const other = new MockAdapter();
    (other as { id: string }).id = 'other';
    extraAdapters = { other };
    await sessionManager.switchAgent('test-scheduled-switch', 'other', { transcript: false });
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());

    // It resumes a conversation of its own from here on.
    session.providerSessionId = 'other-1';
    await sessionManager.stopQuery('test-scheduled-switch');
    await vi.waitFor(() => expect(other.startCallCount).toBe(2));
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());

    expect(session.scheduledPrompts).toEqual([]);
    expect(await sessionManager.sleepSession('test-scheduled-switch')).toBe(true);
    await sessionManager.destroySession('test-scheduled-switch');
  });

  it('expects none of them in a new conversation', async () => {
    const { session } = await startSession('test-scheduled-new');
    mockAdapter.control!.emitEvent({ type: 'scheduled_prompts', prompts: [{ id: 'c1', recurring: true }] });
    await vi.waitFor(() => expect(session.scheduledPrompts).toHaveLength(1));

    session.providerSessionId = null;
    await sessionManager.stopQuery('test-scheduled-new');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());

    expect(session.scheduledPrompts).toEqual([]);
    await sessionManager.destroySession('test-scheduled-new');
  });

  it("is not kept awake by a background task of an agent that has since restarted", async () => {
    const { session } = await startSession('test-sleep-bg-restart');
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [{ taskId: 'b1', description: 'npm run dev' }] });
    await vi.waitFor(() => expect(session.backgroundTasks?.size).toBe(1));

    // A stop or model switch restarts the agent: its tasks went with it.
    await sessionManager.stopQuery('test-sleep-bg-restart');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());

    expect(await sessionManager.sleepSession('test-sleep-bg-restart')).toBe(true);
    await sessionManager.destroySession('test-sleep-bg-restart');
  });

  it('tells the renderer the old background tasks are gone when the agent restarts, once', async () => {
    const { session } = await startSession('test-bg-reset');
    const resets = () => session.eventHistory.filter((e) => e.type === 'background_tasks_changed' && e.tasks.length === 0).length;
    mockAdapter.control!.emitEvent({ type: 'task_started', taskId: 'a1', description: 'Explore', taskType: 'local_agent' });
    await vi.waitFor(() => expect(session.eventHistory.some((e) => e.type === 'task_started')).toBe(true));
    expect(resets()).toBe(0);

    // A rewind or agent switch restarts the agent without a process_exit.
    await sessionManager.stopQuery('test-bg-reset');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await vi.waitFor(() => expect(resets()).toBe(1));
    const history = session.eventHistory;
    expect(history.findIndex((e) => e.type === 'background_tasks_changed')).toBeGreaterThan(history.findIndex((e) => e.type === 'task_started'));

    // Nothing left to clear: the next restart adds none.
    await sessionManager.stopQuery('test-bg-reset');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(3));
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());
    expect(resets()).toBe(1);
    await sessionManager.destroySession('test-bg-reset');
  });

  it('sends no empty task list for a thread that never ran a background task', async () => {
    const { session } = await startSession('test-bg-none');
    await sessionManager.stopQuery('test-bg-none');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());
    expect(session.eventHistory.some((e) => e.type === 'background_tasks_changed')).toBe(false);
    await sessionManager.destroySession('test-bg-none');
  });

  it('logs why it stays awake, once per reason', async () => {
    await startSession('test-sleep-why');
    vi.mocked(logger.debug).mockClear();
    const refusals = () => vi.mocked(logger.debug).mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.includes('test-sleep-why') && line.includes('stays awake'));

    await sessionManager.sendMessage('test-sleep-why', 'run the tests');
    await sessionManager.sleepSession('test-sleep-why');
    await sessionManager.sleepSession('test-sleep-why');
    expect(refusals()).toEqual([expect.stringContaining('mid-turn')]);

    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [
      { taskId: 'b1', taskType: 'local_bash', description: 'OPENAI_API_KEY=sk-secret npm run dev' },
      { taskId: 'b2', taskType: 'local_bash', description: 'npm test -- --watch' },
    ] });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(sessionManager.getSession('test-sleep-why')!.turnHandle).toBeNull());
    await sessionManager.sleepSession('test-sleep-why');
    await sessionManager.sleepSession('test-sleep-why');
    expect(refusals()).toEqual([
      expect.stringContaining('mid-turn'),
      expect.stringMatching(/stays awake: 2 background tasks running \(local_bash\)$/),
    ]);

    await sessionManager.destroySession('test-sleep-why');
  });

  it('never logs what a background task runs, which can hold a secret', async () => {
    await startSession('test-sleep-secret');
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [
      { taskId: 'b1', description: 'OPENAI_API_KEY=sk-secret npm run dev' },
    ] });
    await vi.waitFor(() => expect(sessionManager.getSession('test-sleep-secret')!.backgroundTasks?.size).toBe(1));

    expect(await sessionManager.sleepSession('test-sleep-secret')).toBe(false);

    const lines = [logger.debug, logger.info, logger.warn, logger.error]
      .flatMap((log) => vi.mocked(log).mock.calls.map((args) => args.map(String).join(' ')));
    // No task type given: the count alone.
    expect(lines).toContainEqual(expect.stringMatching(/test-sleep-secret stays awake: 1 background task running$/));
    expect(lines.join('\n')).not.toMatch(/sk-secret|npm run dev/);

    await sessionManager.destroySession('test-sleep-secret');
  });

  it('stays awake while its agent is still starting', async () => {
    let openGate!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
    await sessionManager.createSession({
      id: 'test-sleep-starting', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));

    expect(await sessionManager.sleepSession('test-sleep-starting')).toBe(false);
    expect(sessionManager.getSession('test-sleep-starting')!.status).toBe('starting');

    openGate();
    await vi.waitFor(() => expect(sessionManager.getSession('test-sleep-starting')?.queryHandle).toBeTruthy());
    await sessionManager.destroySession('test-sleep-starting');
  });

  it('is left alone by the wake-from-suspend health check', async () => {
    await startSession('test-sleep-health');
    sessionManager.captureSuspendState();
    await sessionManager.sleepSession('test-sleep-health');

    sessionManager.healthCheckAll();

    expect(sessionManager.getSession('test-sleep-health')!.status).toBe('sleeping');
    await sessionManager.destroySession('test-sleep-health');
  });

  it('a stop does not wake it', async () => {
    await startSession('test-sleep-stop');
    await sessionManager.sleepSession('test-sleep-stop');

    await sessionManager.interruptQuery('test-sleep-stop');
    await new Promise((r) => setTimeout(r, 20));

    expect(mockAdapter.startCallCount).toBe(1);
    expect(sessionManager.getSession('test-sleep-stop')!.status).toBe('sleeping');
    await sessionManager.destroySession('test-sleep-stop');
  });

  it('can be closed while asleep', async () => {
    const { win } = await startSession('test-sleep-close');
    await sessionManager.sleepSession('test-sleep-close');

    await sessionManager.closeSession('test-sleep-close');

    expect(sessionManager.getSession('test-sleep-close')).toBeUndefined();
    expect(statusesSent(win, 'test-sleep-close').at(-1)).toBe('stopped');
  });

  it('a close during the sleep waits for the agent to be killed', async () => {
    mockAdapter.pid = 6300;
    await startSession('test-sleep-close-race');
    let releaseKill!: () => void;
    agentTree.kill.mockImplementationOnce(() => new Promise((r) => { releaseKill = () => r(); }));

    const sleeping = sessionManager.sleepSession('test-sleep-close-race');
    const closing = sessionManager.closeSession('test-sleep-close-race');
    let closed = false;
    void closing.then(() => { closed = true; });
    await vi.waitFor(() => expect(releaseKill).toBeDefined());
    await new Promise((r) => setTimeout(r, 20));
    expect(closed).toBe(false);

    releaseKill();
    await sleeping;
    await closing;
    expect(closed).toBe(true);
    expect(mockAdapter.startCallCount).toBe(1);
  });
});

describe('AgentSessionManager.searchEventHistory()', () => {
  const log = (...texts: string[]) => texts.map((text) => JSON.stringify({ type: 'user_message', text })).join('\n') + '\n';

  afterEach(() => {
    vi.mocked(fs.statSync).mockImplementation(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); });
    vi.mocked(fs.readFileSync).mockImplementation(() => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); });
  });

  it('indexes a live session and picks up events emitted since the last search', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-search-live',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'fixed the parser', uuid: 'u1' });
    await new Promise((r) => setTimeout(r, 50));
    expect(sessionManager.searchEventHistory('test-search-live', 'parser', 10).map((h) => h.snippet))
      .toEqual(['fixed the parser']);

    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'parser tests pass', uuid: 'u2' });
    await new Promise((r) => setTimeout(r, 50));
    expect(sessionManager.searchEventHistory('test-search-live', 'parser', 10).map((h) => h.snippet))
      .toEqual(['parser tests pass', 'fixed the parser']);

    await sessionManager.destroySession('test-search-live');
    expect(sessionManager.searchEventHistory('test-search-live', 'parser', 10)).toEqual([]);
  });

  it('parses a stopped session log once and re-reads it only when it changes', () => {
    let content = log('investigate the parser bug', 'unrelated');
    vi.mocked(fs.statSync).mockImplementation(() => ({ mtimeMs: 1, size: content.length }) as fs.Stats);
    vi.mocked(fs.readFileSync).mockImplementation(() => content);

    sessionManager.beginSearch();
    expect(sessionManager.searchEventHistory('test-search-disk', 'parser', 10).map((h) => h.eventIndex)).toEqual([0]);
    sessionManager.beginSearch();
    expect(sessionManager.searchEventHistory('test-search-disk', 'bug', 10).map((h) => h.eventIndex)).toEqual([0]);
    expect(fs.readFileSync).toHaveBeenCalledTimes(1);

    content = log('investigate the parser bug', 'unrelated', 'parser fixed');
    sessionManager.beginSearch();
    expect(sessionManager.searchEventHistory('test-search-disk', 'parser', 10).map((h) => h.eventIndex)).toEqual([2, 0]);
    expect(fs.readFileSync).toHaveBeenCalledTimes(2);
  });

  it('retries a log that failed to read instead of caching it as empty', () => {
    const content = log('parser');
    vi.mocked(fs.statSync).mockImplementation(() => ({ mtimeMs: 1, size: content.length }) as fs.Stats);
    vi.mocked(fs.readFileSync)
      .mockImplementationOnce(() => { throw new Error('EBUSY'); })
      .mockImplementationOnce(() => { throw new Error('EBUSY'); })
      .mockImplementation(() => content);

    expect(() => sessionManager.getEventHistory('test-read-busy')).toThrow("can't be read");
    sessionManager.beginSearch();
    expect(() => sessionManager.searchEventHistory('test-search-busy', 'parser', 10)).toThrow("can't be read");

    expect(sessionManager.getEventHistory('test-read-busy')).toHaveLength(1);
    sessionManager.beginSearch();
    expect(sessionManager.searchEventHistory('test-search-busy', 'parser', 10)).toHaveLength(1);
  });
});

describe('AgentSessionManager.sendMessage()', () => {
  it('forwards message to adapter queryHandle', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-send',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    const before = Date.now();
    const sent = await sessionManager.sendMessage('test-send', 'Hello agent');
    expect(sent).toBe(true);

    // Verify it was recorded in event history
    const history = sessionManager.getEventHistory('test-send');
    const userMsgs = history.filter((e) => e.type === 'user_message');
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0]).toMatchObject({ type: 'user_message', text: 'Hello agent' });
    expect(userMsgs[0]).toHaveProperty('uuid');
    // When it was sent, for the thread to show.
    const at = userMsgs[0].at!;
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());

    await sessionManager.destroySession('test-send');
  });

  it('saves attached images and records references to them, not the image data', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-send-images',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    const images = [{ data: 'iVBOR', mediaType: 'image/png' as const, name: 'shot.png' }];
    expect(await sessionManager.sendMessage('test-send-images', 'What is this?', images)).toBe(true);

    expect(attachments.saveImages).toHaveBeenCalledWith('test-send-images', images);
    const userMsgs = sessionManager.getEventHistory('test-send-images').filter((e) => e.type === 'user_message');
    expect(userMsgs[0]).toMatchObject({ text: 'What is this?', images: [{ file: 'img0.png', name: 'shot.png' }] });
    // The agent still gets the image data itself, and the saved copy's path
    // for an agent that can't take images.
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenCalledWith({
      text: 'What is this?',
      images: [{ ...images[0], path: '/attachments/test-send-images/img0.png' }],
    });

    await sessionManager.destroySession('test-send-images');
  });

  it('saves attached files, records them on the message and gives the agent their paths and data', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-send-files', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    expect(mockAdapter.lastConfig?.attachmentsDir).toBe('/attachments/test-send-files');
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    const files = [{ data: 'JVBE', mediaType: 'application/pdf', name: 'spec.pdf' }];
    expect(await sessionManager.sendMessage('test-send-files', 'Summarise', undefined, files)).toBe(true);

    expect(attachments.saveFiles).toHaveBeenCalledWith('test-send-files', files);
    const userMsgs = sessionManager.getEventHistory('test-send-files').filter((e) => e.type === 'user_message');
    expect(userMsgs[0]).toMatchObject({
      text: 'Summarise',
      files: [{ file: 'file0', name: 'spec.pdf', mediaType: 'application/pdf', size: 3 }],
    });
    // A PDF goes by path, so it doesn't carry its data.
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenCalledWith({
      text: 'Summarise',
      images: undefined,
      files: [{ name: 'spec.pdf', mediaType: 'application/pdf', size: 3, path: '/attachments/test-send-files/file0' }],
    });
    // The checkpoint is labelled as the chat shows the message.
    const session = sessionManager.getSession('test-send-files')!;
    expect(session.checkpoints.capture).toHaveBeenLastCalledWith('test-send-files', expect.any(String), expect.any(String), '[spec.pdf] Summarise', expect.any(Function));

    await sessionManager.destroySession('test-send-files');
  });

  it('gives a clip that may go inline its data, and the audio already in the conversation', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-send-audio', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    const clip = [{ data: 'SUQz', mediaType: 'audio/mpeg', name: 'memo.mp3' }];
    expect(await sessionManager.sendMessage('test-send-audio', 'first', undefined, clip)).toBe(true);
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenLastCalledWith({
      text: 'first', images: undefined,
      files: [{ name: 'memo.mp3', mediaType: 'audio/mpeg', size: 3, path: '/attachments/test-send-audio/file0', data: 'SUQz' }],
    });

    // The first clip is in the history now, and counts toward the inline budget.
    expect(await sessionManager.sendMessage('test-send-audio', 'second', undefined, clip)).toBe(true);
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'second', audioInHistory: 3 }));

    await sessionManager.destroySession('test-send-audio');
  });

  it('says so when an attached file could not be saved, and sends the rest', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-lost-file', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    attachments.saveFiles.mockResolvedValueOnce([]);

    expect(await sessionManager.sendMessage('test-lost-file', 'Read it', undefined, [{ data: 'AA', mediaType: '', name: 'a.bin' }])).toBe(true);

    const history = sessionManager.getEventHistory('test-lost-file');
    expect(history.some((e) => e.type === 'status' && /An attached file could not be saved/.test(e.message))).toBe(true);
    expect(history.find((e) => e.type === 'user_message')).not.toHaveProperty('files');
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenCalledWith({ text: 'Read it', images: undefined });

    await sessionManager.destroySession('test-lost-file');
  });

  it('sends nothing when every attachment was left out and nothing was typed', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-lost-only-file', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    attachments.saveFiles.mockResolvedValueOnce([]);

    expect(await sessionManager.sendMessage('test-lost-only-file', '', undefined, [{ data: 'AA', mediaType: '', name: 'a.bin' }])).toBe('nothing-to-send');

    const history = sessionManager.getEventHistory('test-lost-only-file');
    expect(history.some((e) => e.type === 'status' && /An attached file could not be saved/.test(e.message))).toBe(true);
    expect(history.some((e) => e.type === 'user_message')).toBe(false);
    expect(mockAdapter.lastHandle!.sendMessage).not.toHaveBeenCalled();

    await sessionManager.destroySession('test-lost-only-file');
  });

  it('leaves images out for an agent that can\'t take them, and says so', async () => {
    (mockAdapter.capabilities as Record<string, boolean>).imageAttachments = false;
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-no-images', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    const images = [{ data: 'iVBOR', mediaType: 'image/png' as const, name: 'shot.png' }];
    expect(await sessionManager.sendMessage('test-no-images', 'Look', images)).toBe(true);

    expect(attachments.saveImages).not.toHaveBeenCalled();
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenCalledWith({ text: 'Look', images: undefined });
    const history = sessionManager.getEventHistory('test-no-images');
    expect(history.some((e) => e.type === 'status' && /can't take images/.test(e.message))).toBe(true);

    await sessionManager.destroySession('test-no-images');
  });

  it("caps what a tool returned, whichever agent ran it", async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-tool-cap', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.emitEvent({ type: 'tool_result', toolUseId: 'tu1', content: 'a'.repeat(300_000) });
    await vi.waitFor(() => {
      const result = sessionManager.getEventHistory('test-tool-cap').find((e) => e.type === 'tool_result');
      expect(result).toBeDefined();
      expect((result as { content: string }).content.length).toBeLessThan(300_000);
      expect((result as { content: string }).content).toContain('characters omitted');
    });
    await sessionManager.destroySession('test-tool-cap');
  });

  it('records a tool result with references to the images the tool returned', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-tool-images',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    mockAdapter.control!.emitEvent({
      type: 'tool_result', toolUseId: 'tu1', content: '', imageData: [{ data: 'iVBOR', mediaType: 'image/png' }],
    });

    await vi.waitFor(() => {
      const results = sessionManager.getEventHistory('test-tool-images').filter((e) => e.type === 'tool_result');
      expect(results).toEqual([{ type: 'tool_result', toolUseId: 'tu1', content: '', images: [{ file: 'tool0.png' }] }]);
    });
    // Only tool results with images go through the save.
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'Looks fine', uuid: 'a1' });
    await vi.waitFor(() => expect(sessionManager.getEventHistory('test-tool-images').some((e) => e.type === 'assistant_text')).toBe(true));
    expect(attachments.storeToolImages).toHaveBeenCalledTimes(1);

    await sessionManager.destroySession('test-tool-images');
  });

  it('returns false for non-existent session', async () => {
    expect(await sessionManager.sendMessage('nonexistent', 'hello')).toBe(false);
  });

  it('waits for the first queryHandle instead of dropping a prompt sent during startup', async () => {
    // Hold adapter.start() open so the session exists with no handle yet —
    // the window in which the renderer's always-live input can already send.
    let openGate!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });

    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-send-early',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    expect(mockAdapter.control).toBeNull();

    const pending = sessionManager.sendMessage('test-send-early', 'Hello before connect');
    // Not resolved (false) yet — it is waiting, not dropped
    let settled = false;
    void pending.then(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);

    openGate();
    expect(await pending).toBe(true);
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const userMsgs = sessionManager.getEventHistory('test-send-early').filter((e) => e.type === 'user_message');
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0]).toMatchObject({ type: 'user_message', text: 'Hello before connect' });

    await sessionManager.destroySession('test-send-early');
  });

  it('holds a prompt sent before setup has registered the session, then delivers it', async () => {
    // Worktree creation / npm install run before createSession(), but the
    // renderer already has the id and a live input. A prompt sent in that
    // window must wait for setup rather than bounce with "not connected".
    let finishSetup!: () => void;
    const setup = new Promise<void>((r) => { finishSetup = r; });
    sessionManager.trackPendingSetup('test-send-presetup', setup);

    const pending = sessionManager.sendMessage('test-send-presetup', 'Hello before setup');
    let settled = false;
    void pending.then(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);

    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-send-presetup',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    finishSetup();

    expect(await pending).toBe(true);
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const userMsgs = sessionManager.getEventHistory('test-send-presetup').filter((e) => e.type === 'user_message');
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0]).toMatchObject({ type: 'user_message', text: 'Hello before setup' });

    await sessionManager.destroySession('test-send-presetup');
  });

  it('keeps the order of prompts held during setup', async () => {
    let finishSetup!: () => void;
    const setup = new Promise<void>((r) => { finishSetup = r; });
    sessionManager.trackPendingSetup('test-send-order', setup);

    const first = sessionManager.sendMessage('test-send-order', 'first');
    const second = sessionManager.sendMessage('test-send-order', 'second');

    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-send-order',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    finishSetup();

    expect(await Promise.all([first, second])).toEqual([true, true]);
    const texts = sessionManager.getEventHistory('test-send-order')
      .filter((e) => e.type === 'user_message')
      .map((e) => (e as { text: string }).text);
    expect(texts).toEqual(['first', 'second']);

    await sessionManager.destroySession('test-send-order');
  });

  it('holds a prompt from the checks of a new thread through the rest of its setup', async () => {
    const id = 'test-send-checks';
    let checked!: () => void;
    let made!: () => void;
    sessionManager.trackPendingSetup(id, new Promise<void>((r) => { checked = r; }));
    const sent = sessionManager.sendMessage(id, 'early');
    sessionManager.trackPendingSetup(id, new Promise<void>((r) => { made = r; }));
    checked();
    await new Promise((r) => setTimeout(r, 20));
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    made();
    expect(await sent).toBe(true);
    await sessionManager.destroySession(id);
  });

  it('returns false when the pending setup fails without creating the session', async () => {
    let failSetup!: (err: Error) => void;
    const setup = new Promise<void>((_, reject) => { failSetup = reject; });
    sessionManager.trackPendingSetup('test-send-failed-setup', setup);

    const pending = sessionManager.sendMessage('test-send-failed-setup', 'Hello');
    failSetup(new Error('npm install failed'));
    expect(await pending).toBe(false);

    // The entry is cleared once settled: later sends fail fast, not hang.
    expect(await sessionManager.sendMessage('test-send-failed-setup', 'Hello again')).toBe(false);
  });

  it("logs a message under the window's uuid, and sends it once however often it comes", async () => {
    const id = 'test-send-uuid';
    const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    let openGate!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    const first = sessionManager.sendMessage(id, 'fix it', undefined, undefined, { uuid });
    // The window was reloaded, and the user sent its copy.
    expect(await sessionManager.sendMessage(id, 'fix it', undefined, undefined, { uuid })).toBe('sending');
    openGate();
    expect(await first).toBe(true);
    expect(await sessionManager.sendMessage(id, 'fix it', undefined, undefined, { uuid })).toBe('sent-before');
    const sent = () => sessionManager.getEventHistory(id).filter((e) => e.type === 'user_message');
    expect(sent()).toMatchObject([{ text: 'fix it', uuid }]);

    // Not a uuid: it gets one.
    expect(await sessionManager.sendMessage(id, 'next', undefined, undefined, { uuid: '../x' })).toBe(true);
    expect(sent()[1]).toMatchObject({ text: 'next', uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    await sessionManager.destroySession(id);
  });

  it('says a thread is closing while messages on their way give up', async () => {
    const id = 'test-send-closing';
    let openGate!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    expect(sessionManager.isClosing(id)).toBe(false);
    const closed = sessionManager.closeSession(id);
    expect(sessionManager.isClosing(id)).toBe(true);
    expect(sessionManager.isClosing('another')).toBe(false);
    openGate();
    await closed;
    expect(sessionManager.isClosing(id)).toBe(false);
  });
});

describe('AgentSessionManager.steerMessage()', () => {
  const UUID = '0b6a2f4e-1c3d-4e5f-8a9b-0c1d2e3f4a5b';

  async function running(id: string) {
    const win = makeMockWindow();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    return win;
  }
  const steerOn = () => { (mockAdapter.capabilities as Record<string, boolean>).steering = true; };

  it("says 'unsupported' for an agent that can't steer", async () => {
    await running('test-steer-unsupported');
    await sessionManager.sendMessage('test-steer-unsupported', 'go');

    expect(sessionManager.steerMessage('test-steer-unsupported', 'also this', UUID)).toBe('unsupported');

    await sessionManager.destroySession('test-steer-unsupported');
  });

  it("says 'not-running' with no turn running, or for a uuid that isn't one", async () => {
    steerOn();
    await running('test-steer-idle');

    expect(sessionManager.steerMessage('test-steer-idle', 'also this', UUID)).toBe('not-running');
    await sessionManager.sendMessage('test-steer-idle', 'go');
    expect(sessionManager.steerMessage('test-steer-idle', 'also this', 'not-a-uuid')).toBe('not-running');
    expect(mockAdapter.lastHandle!.steer).not.toHaveBeenCalled();

    await sessionManager.destroySession('test-steer-idle');
  });

  it('steers into the running turn, and records it in the history only once it is read', async () => {
    steerOn();
    await running('test-steer-read');
    await sessionManager.sendMessage('test-steer-read', 'go');

    expect(sessionManager.steerMessage('test-steer-read', 'use date-fns', UUID)).toBe('steered');
    expect(mockAdapter.lastHandle!.steer).toHaveBeenCalledWith({ text: 'use date-fns' }, UUID);
    const steers = () => sessionManager.getEventHistory('test-steer-read').filter((e) => e.type === 'user_message' && e.steer);
    expect(steers()).toEqual([]);

    mockAdapter.control!.emitEvent({ type: 'steer_read', uuid: UUID });
    await vi.waitFor(() => expect(steers()).toEqual([expect.objectContaining({ type: 'user_message', text: 'use date-fns', uuid: UUID, steer: true })]));
    // A second steer with the same uuid would be a different message.
    expect(sessionManager.getEventHistory('test-steer-read').some((e) => e.type === ('steer_read' as string))).toBe(false);

    await sessionManager.destroySession('test-steer-read');
  });

  it('says in the thread what went with the agent when a Stop has to end it for an unread steer', async () => {
    const id = 'test-steer-stop-ends';
    steerOn();
    await running(id);
    await sessionManager.sendMessage(id, 'go');
    const warnings = () => sessionManager.getEventHistory(id).flatMap((e) => (e.type === 'status' && e.level === 'warning' ? [e.message] : []));
    const stop = async () => {
      const starts = mockAdapter.startCallCount;
      expect(sessionManager.steerMessage(id, 'also this', crypto.randomUUID())).toBe('steered');
      await sessionManager.interruptQuery(id);
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
    };
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [
      { taskId: 'a1', taskType: 'local_agent', description: 'Check the\nlight theme' },
      { taskId: 'b1', taskType: 'local_bash', description: 'npm run dev' },
      { taskId: 'm1', taskType: 'local_bash', shellKind: 'monitor', description: 'Watch CI' },
      { taskId: 'o1', taskType: 'local_bash', description: 'observer watch', observerOwned: true },
    ] });
    mockAdapter.control!.emitEvent({ type: 'scheduled_prompts', prompts: [
      { id: 'wakeup', dueAt: Date.now() + 600_000, untilExit: true },
      // Comes back with the conversation.
      { id: 'cron', recurring: true },
    ] });
    await vi.waitFor(() => expect(sessionManager.getSession(id)!.scheduledPrompts).toHaveLength(2));

    await stop();
    expect(warnings()).toEqual([
      'To stop the turn, Mock Agent had to be restarted. That also ended what it had in the background: subagent "Check the light theme", shell "npm run dev", monitor "Watch CI", 1 prompt it had scheduled.',
    ]);

    // Nothing to tell when nothing else went.
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    await sessionManager.sendMessage(id, 'again');
    await stop();
    expect(warnings()).toHaveLength(1);
    await sessionManager.destroySession(id);
  });

  it('gives a dropped steer back to the window, unread', async () => {
    steerOn();
    const win = await running('test-steer-dropped');
    await sessionManager.sendMessage('test-steer-dropped', 'go');
    sessionManager.steerMessage('test-steer-dropped', 'never mind', UUID);

    mockAdapter.control!.emitEvent({ type: 'steer_dropped', uuid: UUID });

    await vi.waitFor(() => expect(win._send.mock.calls.map(([, e]: [string, AgentEvent]) => e)).toContainEqual(
      { type: 'steer_returned', steers: [{ uuid: UUID, text: 'never mind' }] },
    ));
    await sessionManager.destroySession('test-steer-dropped');
  });

  it('takes a steer the agent still has as sent, not twice, and one it let go as not', async () => {
    steerOn();
    await running('test-steer-again');
    await sessionManager.sendMessage('test-steer-again', 'go');
    const { steer } = mockAdapter.lastHandle!;
    const again = () => sessionManager.steerMessage('test-steer-again', 'wait', UUID);
    expect(again()).toBe('steered');
    // The window was reloaded meanwhile, and sends it again.
    expect(again()).toBe('steered');
    expect(steer).toHaveBeenCalledTimes(1);

    // The agent passes over a uuid it has had, so it goes as a message.
    mockAdapter.control!.emitEvent({ type: 'steer_dropped', uuid: UUID });
    await vi.waitFor(() => expect(again()).toBe('not-running'));
    expect(steer).toHaveBeenCalledTimes(1);

    await sessionManager.destroySession('test-steer-again');
  });

  it('ignores a steer read reported by a run that was stopped', async () => {
    steerOn();
    await running('test-steer-retired');
    await sessionManager.sendMessage('test-steer-retired', 'go');
    sessionManager.steerMessage('test-steer-retired', 'wait', UUID);
    const oldControl = mockAdapter.control!;

    await sessionManager.interruptQuery('test-steer-retired');
    await new Promise((r) => setTimeout(r, 100));
    oldControl.emitEvent({ type: 'steer_read', uuid: UUID });
    await new Promise((r) => setTimeout(r, 50));

    expect(sessionManager.getEventHistory('test-steer-retired').some((e) => e.type === 'user_message' && e.steer)).toBe(false);
    await sessionManager.destroySession('test-steer-retired');
  });

  it('Stop ends the agent process when a prompt went out behind the running turn, until that turn ends', async () => {
    steerOn();
    await running('test-steer-behind');
    // A turn the agent started itself, which the window doesn't show yet.
    mockAdapter.control!.emitEvent({ type: 'turn_started' });
    await vi.waitFor(() => expect(sessionManager.turnState('test-steer-behind').midTurn).toBe(true));
    await sessionManager.sendMessage('test-steer-behind', 'go');
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(sessionManager.turnState('test-steer-behind').midTurn).toBe(false));
    mockAdapter.control!.emitEvent({ type: 'turn_started' });
    await vi.waitFor(() => expect(sessionManager.turnState('test-steer-behind').midTurn).toBe(true));
    const handle = mockAdapter.lastHandle!;
    await sessionManager.interruptQuery('test-steer-behind');
    expect(handle.interrupt).toHaveBeenCalledOnce();

    mockAdapter.control!.emitEvent({ type: 'turn_started' });
    await vi.waitFor(() => expect(sessionManager.turnState('test-steer-behind').midTurn).toBe(true));
    await sessionManager.sendMessage('test-steer-behind', 'and this');
    await sessionManager.interruptQuery('test-steer-behind');
    // An interrupt would leave it to run as the next turn.
    expect(handle.interrupt).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await sessionManager.destroySession('test-steer-behind');
  });

  it('Stop with an unread steer ends the agent process instead of interrupting, and gives the steer back', async () => {
    steerOn();
    const win = await running('test-steer-stop');
    await sessionManager.sendMessage('test-steer-stop', 'go');
    const handle = mockAdapter.lastHandle!;
    const kill = vi.spyOn(handle, 'killProcessTree');
    sessionManager.steerMessage('test-steer-stop', 'wait', UUID);

    await sessionManager.interruptQuery('test-steer-stop');
    await new Promise((r) => setTimeout(r, 100));

    expect(handle.interrupt).not.toHaveBeenCalled();
    // The old agent can't read the steer beside the resumed one.
    expect(kill).toHaveBeenCalledOnce();
    expect(mockAdapter.startCallCount).toBe(2);
    expect(win._send.mock.calls.map(([, e]: [string, AgentEvent]) => e)).toContainEqual(
      { type: 'steer_returned', steers: [{ uuid: UUID, text: 'wait' }], stopped: true },
    );

    await sessionManager.destroySession('test-steer-stop');
  });

  it("says a linked project's note again when the prompt it was in waited behind a turn at a Stop", async () => {
    steerOn();
    await running('test-behind-note');
    const session = sessionManager.getSession('test-behind-note')!;
    mockAdapter.control!.emitEvent({ type: 'turn_started' });
    await vi.waitFor(() => expect(session.turnHandle).toBeTruthy());
    session.linkNote = 'Note: b is linked.\n';
    await sessionManager.sendMessage('test-behind-note', 'go');
    expect(session.linkNote).toBeNull();

    await sessionManager.interruptQuery('test-behind-note');
    expect(session.linkNote).toBe('Note: b is linked.\n');
    await sessionManager.destroySession('test-behind-note');
  });
});

describe('AgentSessionManager.listSessions()', () => {
  it('returns info for all sessions', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'list-1', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await sessionManager.createSession({
      id: 'list-2', branch: 'feat', cwd: '/repo2', repoPath: '/repo2', window: win, adapterType: 'mock',
    });

    const sessions = sessionManager.listSessions();
    const ids = sessions.map((s) => s.id);
    expect(ids).toContain('list-1');
    expect(ids).toContain('list-2');

    await sessionManager.destroySession('list-1');
    await sessionManager.destroySession('list-2');
  });
});

describe('AgentSessionManager.listCheckpoints()', () => {
  // rewindFiles restores only the files of a checkpoint whose message has
  // left the thread, so the Checkpoints tab must know which ones those are.
  it('flags the checkpoints whose message has left the thread', async () => {
    await sessionManager.createSession({
      id: 'test-list-cp', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-list-cp')?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession('test-list-cp')!;
    await sessionManager.sendMessage('test-list-cp', 'Add polling');
    const uuid = (session.eventHistory.find((e) => e.type === 'user_message') as { uuid: string }).uuid;
    vi.mocked(session.checkpoints.list).mockResolvedValueOnce([
      { uuid, turn: 2, ref: 'r2', text: 'Add polling' },
      { uuid: 'rewound-away', turn: 1, ref: 'r1', text: 'Initial change' },
    ]);

    expect(await sessionManager.listCheckpoints('test-list-cp')).toEqual([
      { uuid, turn: 2, ref: 'r2', text: 'Add polling' },
      { uuid: 'rewound-away', turn: 1, ref: 'r1', text: 'Initial change', inThread: false },
    ]);

    // The messages a checkpoint was due for, to tell which have none. A
    // steer joins the turn already running.
    session.eventHistory.push({ type: 'user_message', text: 'Faster', uuid: 'steer', at: 5, steer: true });
    await sessionManager.listCheckpoints('test-list-cp');
    expect(session.checkpoints.list).toHaveBeenLastCalledWith('test-list-cp', '/repo', [{ uuid, text: 'Add polling', at: expect.any(Number) }]);
    await sessionManager.destroySession('test-list-cp');
  });
});

describe('AgentSessionManager.bringBackFiles()', () => {
  async function thread(id: string) {
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    return sessionManager.getSession(id)!;
  }

  it('puts the given copy back and offers the files it replaced', async () => {
    const session = await thread('test-bring-back');

    await sessionManager.bringBackFiles('test-bring-back', 'kept-copy');

    expect(session.checkpoints.restoreKept).toHaveBeenCalledWith('test-bring-back', expect.any(String), 'kept-copy');
    expect(session.eventHistory.at(-1)).toMatchObject({ type: 'files_kept', reason: 'bring_back', copy: 'kept-copy-2' });
    await sessionManager.destroySession('test-bring-back');
  });

  it('stops a running turn first, as a rewind does', async () => {
    const session = await thread('test-bring-back-midturn');
    await sessionManager.sendMessage('test-bring-back-midturn', 'Refactor everything');
    const handle = session.queryHandle!;

    await sessionManager.bringBackFiles('test-bring-back-midturn', 'kept-copy');

    expect(vi.mocked(handle.interrupt!).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(session.checkpoints.restoreKept).mock.invocationCallOrder[0]);
    await sessionManager.destroySession('test-bring-back-midturn');
  });

  // Right after a rewind the agent is starting again: it edits nothing yet,
  // and stopping it would only start it once more.
  it('leaves an agent that is only starting alone', async () => {
    const session = await thread('test-bring-back-starting');
    session.isStartingQuery = true;
    const handle = session.queryHandle!;

    await sessionManager.bringBackFiles('test-bring-back-starting', 'kept-copy');

    expect(handle.interrupt).not.toHaveBeenCalled();
    session.isStartingQuery = false;
    await sessionManager.destroySession('test-bring-back-starting');
  });

  it('adds no line when there was nothing to bring back', async () => {
    const session = await thread('test-bring-back-none');
    vi.mocked(session.checkpoints.restoreKept).mockRejectedValueOnce(new Error('That copy of the files is no longer kept.'));

    await expect(sessionManager.bringBackFiles('test-bring-back-none', 'gone')).rejects.toThrow('no longer kept');
    expect(session.eventHistory.some((e) => e.type === 'files_kept')).toBe(false);
    await sessionManager.destroySession('test-bring-back-none');
  });

  // Some files may have changed: the copy made just before is the way back.
  it('offers the copy from just before when restoring fails partway', async () => {
    const session = await thread('test-bring-back-partway');
    vi.mocked(session.checkpoints.restoreKept).mockRejectedValueOnce(
      Object.assign(new Error("Couldn't finish restoring the files, so some may have changed: EBUSY"), { copy: 'before-attempt' }),
    );

    await expect(sessionManager.bringBackFiles('test-bring-back-partway', 'kept-copy')).rejects.toThrow("Couldn't finish restoring");
    expect(session.eventHistory.at(-1)).toMatchObject({ type: 'files_kept', reason: 'unfinished', copy: 'before-attempt' });
    await sessionManager.destroySession('test-bring-back-partway');
  });
});

describe('a restore Grove Bench quit during', () => {
  const missing = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
  /** Open a thread whose log holds `events`. */
  async function reopen(id: string, events: AgentEvent[]) {
    const log = events.map((e) => `${JSON.stringify(e)}\n`).join('');
    const isLog = (p: unknown) => String(p).endsWith(`${id}.jsonl`);
    vi.mocked(fs.statSync).mockImplementation(((p: fs.PathLike) => isLog(p) ? { mtimeMs: 1, size: log.length } : missing()) as typeof fs.statSync);
    vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathOrFileDescriptor) => isLog(p) ? log : missing());
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    return sessionManager.getSession(id)!;
  }
  const offers = (events: AgentEvent[]) => events.filter((e) => e.type === 'files_kept');

  beforeEach(() => { leftRestore.value = { copy: 'left-copy', at: 1234 }; });
  afterEach(() => {
    leftRestore.value = null;
    vi.mocked(fs.statSync).mockImplementation(missing);
    vi.mocked(fs.readFileSync).mockImplementation(missing);
  });

  it('is offered back when the thread opens', async () => {
    const session = await reopen('test-left', [{ type: 'user_message', text: 'hi', uuid: 'u1' }]);
    await vi.waitFor(() => expect(session.checkpoints.restoreNoted).toHaveBeenCalledWith('test-left', '/repo', 'left-copy'));
    expect(offers(session.eventHistory)).toEqual([{ type: 'files_kept', reason: 'unfinished', copy: 'left-copy', at: 1234 }]);
    await sessionManager.destroySession('test-left');
  });

  it('is not offered twice when the thread has it already', async () => {
    const offered: AgentEvent = { type: 'files_kept', reason: 'rewind', copy: 'left-copy', at: 1234 };
    const session = await reopen('test-left-known', [{ type: 'user_message', text: 'hi', uuid: 'u1' }, offered]);
    await vi.waitFor(() => expect(session.checkpoints.restoreNoted).toHaveBeenCalledWith('test-left-known', '/repo', 'left-copy'));
    expect(offers(session.eventHistory)).toEqual([offered]);
    await sessionManager.destroySession('test-left-known');
  });

  // Git's marker is all that leads to the copy until the offer is on disk.
  it('forgets a restore only once its offer is written', async () => {
    leftRestore.value = null;
    const session = await reopen('test-left-order', []);
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());
    await sessionManager.bringBackFiles('test-left-order', 'kept-copy');
    expect(session.checkpoints.restoreNoted).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(session.checkpoints.restoreNoted).toHaveBeenCalledWith('test-left-order', '/repo', 'kept-copy-2'));
    expect(session.logBuffer).toEqual([]);
    await sessionManager.destroySession('test-left-order');
  });
});

describe('AgentSessionManager.rewindFiles()', () => {
  it('forgets how full the context was, unless only files go back', async () => {
    const id = 'test-rewind-context';
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const session = sessionManager.getSession(id)!;
    await sessionManager.sendMessage(id, 'First');
    const { uuid } = session.eventHistory.find((e) => e.type === 'user_message') as { uuid: string };
    mockAdapter.control!.emitEvent({ type: 'usage', inputTokens: 10, outputTokens: 5, cacheReadTokens: 180_000 });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false, contextWindow: 200_000 });
    await vi.waitFor(() => expect(session.contextUsage).toMatchObject({ cacheReadTokens: 180_000 }));

    await sessionManager.rewindFiles(id, uuid, { filesOnly: true });
    expect(await sessionManager.contextUsage(id)).toMatchObject({ cacheReadTokens: 180_000 });
    await sessionManager.rewindFiles(id, uuid, { conversationOnly: true });
    expect(await sessionManager.contextUsage(id)).toBeNull();
    expect(worktreeManager.saveContextUsage).toHaveBeenLastCalledWith(id, null);
    await sessionManager.destroySession(id);
  });

  it('offers the replaced files back after a rewind of files and thread, but not of the thread only', async () => {
    await sessionManager.createSession({
      id: 'test-rewind-kept', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-rewind-kept')?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession('test-rewind-kept')!;
    await sessionManager.sendMessage('test-rewind-kept', 'First');
    await sessionManager.sendMessage('test-rewind-kept', 'Second');
    const [first, second] = session.eventHistory.filter((e) => e.type === 'user_message') as { uuid: string }[];

    await sessionManager.rewindFiles('test-rewind-kept', second.uuid, { conversationOnly: true });
    expect(session.eventHistory.some((e) => e.type === 'files_kept')).toBe(false);

    await sessionManager.rewindFiles('test-rewind-kept', first.uuid);
    // After the cut, so the line stays in the thread
    const rewindAt = session.eventHistory.findIndex((e) => e.type === 'rewind' && !('conversationOnly' in e && e.conversationOnly));
    const keptAt = session.eventHistory.findIndex((e) => e.type === 'files_kept');
    expect(keptAt).toBeGreaterThan(rewindAt);
    expect(session.eventHistory[keptAt]).toMatchObject({ type: 'files_kept', reason: 'rewind', copy: 'kept-copy' });
    await sessionManager.destroySession('test-rewind-kept');
  });

  it('still offers the files from an earlier rewind after one further back, of the thread only too', async () => {
    const id = 'test-rewind-twice';
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession(id)!;
    for (const text of ['First', 'Second', 'Third']) await sessionManager.sendMessage(id, text);
    const [first, second, third] = session.eventHistory.filter((e) => e.type === 'user_message') as { uuid: string }[];
    const offers = () => session.eventHistory.flatMap((e) => (e.type === 'files_kept' ? [{ copy: e.copy, at: e.at }] : []));

    vi.mocked(session.checkpoints.restore).mockResolvedValueOnce('from-third').mockResolvedValueOnce('from-second');
    await sessionManager.rewindFiles(id, third.uuid);
    const [fromThird] = offers();
    expect(fromThird).toEqual({ copy: 'from-third', at: expect.any(Number) });

    // Oldest first, each once, and the earlier one keeps its time.
    await sessionManager.rewindFiles(id, second.uuid);
    expect(offers()).toEqual([fromThird, { copy: 'from-second', at: expect.any(Number) }]);
    const both = offers();

    await sessionManager.rewindFiles(id, first.uuid, { conversationOnly: true });
    expect(offers()).toEqual(both);
    // After the rewind's own event: the window cuts the thread on that one.
    const types = session.eventHistory.map((e) => e.type);
    expect(types.indexOf('files_kept')).toBeGreaterThan(types.lastIndexOf('rewind'));
    await sessionManager.destroySession(id);
  });

  it('still offers the files after /clear, in the window and in the log', async () => {
    const id = 'test-clear-kept';
    const win = makeMockWindow();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession(id)!;
    await sessionManager.sendMessage(id, 'First');
    const first = session.eventHistory.find((e) => e.type === 'user_message') as { uuid: string };
    await sessionManager.rewindFiles(id, first.uuid);
    await sessionManager.bringBackFiles(id, 'kept-copy');
    await sessionManager.sendMessage(id, 'Again');
    const offers = session.eventHistory.filter((e) => e.type === 'files_kept');
    expect(offers.map((e) => e.reason)).toEqual(['rewind', 'bring_back']);

    // The window has emptied the thread by the time it asks for this.
    vi.mocked(win.webContents.send).mockClear();
    sessionManager.clearEventHistory(id);
    expect(session.eventHistory).toEqual(offers);
    await vi.waitFor(() => expect(JSON.stringify(vi.mocked(win.webContents.send).mock.calls).match(/"files_kept"/g)).toHaveLength(2));

    // Still each once when the thread is cleared again.
    sessionManager.clearEventHistory(id);
    expect(session.eventHistory).toEqual(offers);
    await sessionManager.destroySession(id);
  });

  it('stops a running turn before restoring files', async () => {
    await sessionManager.createSession({
      id: 'test-rewind-midturn', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-rewind-midturn')?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession('test-rewind-midturn')!;
    await sessionManager.sendMessage('test-rewind-midturn', 'Refactor everything');
    const uuid = (session.eventHistory.find((e) => e.type === 'user_message') as { uuid: string }).uuid;
    const handle = session.queryHandle!;
    expect(sessionManager.isMidTurn('test-rewind-midturn')).toBe(true);

    await sessionManager.rewindFiles('test-rewind-midturn', uuid, { filesOnly: true });

    expect(handle.interrupt).toHaveBeenCalled();
    expect(vi.mocked(handle.interrupt!).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(session.checkpoints.restore).mock.invocationCallOrder[0]);
    await sessionManager.destroySession('test-rewind-midturn');
  });

  /** A thread between turns, with a subagent still at work. */
  async function withBackgroundAgent(id: string) {
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession(id)!;
    await sessionManager.sendMessage(id, 'Explore');
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [{ taskId: 'a1', taskType: 'local_agent', description: 'Explore' }] });
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(sessionManager.isMidTurn(id)).toBe(false));
    const { uuid } = session.eventHistory.find((e) => e.type === 'user_message') as { uuid: string };
    return { session, uuid, handle: session.queryHandle! };
  }

  it('puts no files back on their own while a background agent of the thread works', async () => {
    const { session, uuid, handle } = await withBackgroundAgent('test-rewind-agents');
    const why = /background agents are still working/;
    await expect(sessionManager.rewindFiles('test-rewind-agents', uuid, { filesOnly: true })).rejects.toThrow(why);
    await expect(sessionManager.rewindFiles('test-rewind-agents', 'long-gone')).rejects.toThrow(why);
    await expect(sessionManager.bringBackFiles('test-rewind-agents', 'kept-copy')).rejects.toThrow(why);
    expect(session.checkpoints.restore).not.toHaveBeenCalled();
    expect(session.checkpoints.restoreKept).not.toHaveBeenCalled();
    expect(session.queryHandle).toBe(handle);

    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [] });
    await vi.waitFor(() => expect(sessionManager.isWorking('test-rewind-agents')).toBe(false));
    await sessionManager.bringBackFiles('test-rewind-agents', 'kept-copy');
    expect(session.checkpoints.restoreKept).toHaveBeenCalled();
    await sessionManager.destroySession('test-rewind-agents');
  });

  it('ends the background agents before a rewind restores files, and says they are gone', async () => {
    const { session, uuid, handle } = await withBackgroundAgent('test-rewind-ends-agents');
    const close = vi.spyOn(handle, 'close');
    await sessionManager.rewindFiles('test-rewind-ends-agents', uuid);
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(session.checkpoints.restore).mock.invocationCallOrder[0]);
    const sent = vi.mocked(session.window.webContents.send).mock.calls.map((c) => c[1] as unknown);
    expect(sent).toContainEqual({ type: 'background_tasks_changed', tasks: [], restarted: true });
    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());
    expect(session.queryHandle).not.toBe(handle);
    await sessionManager.destroySession('test-rewind-ends-agents');
  });

  it('leaves the background agents running when the files can\'t be restored', async () => {
    const { session, uuid, handle } = await withBackgroundAgent('test-rewind-refused');
    vi.mocked(session.checkpoints.checkRestore).mockRejectedValueOnce(new Error("A merge started since then isn't finished."));
    await expect(sessionManager.rewindFiles('test-rewind-refused', uuid)).rejects.toThrow("isn't finished");
    expect(session.queryHandle).toBe(handle);
    expect(session.checkpoints.restore).not.toHaveBeenCalled();
    expect(session.eventHistory.some((e) => e.type === 'user_message' && e.uuid === uuid)).toBe(true);
    await sessionManager.destroySession('test-rewind-refused');
  });

  it('says what a rewind ended when it fails after that', async () => {
    const { session, uuid } = await withBackgroundAgent('test-rewind-fails-late');
    vi.mocked(session.checkpoints.restore).mockRejectedValueOnce(new Error('disk full'));
    await expect(sessionManager.rewindFiles('test-rewind-fails-late', uuid)).rejects.toThrow('disk full');
    const said = session.eventHistory.flatMap((e) => (e.type === 'status' && e.message.includes('in the background') ? [e.message] : []));
    expect(said).toEqual([expect.stringMatching(/^The rewind didn't finish, but it ended what .+ had in the background: subagent/)]);
    await sessionManager.destroySession('test-rewind-fails-late');
  });

  it('leaves an idle agent alone when restoring files only', async () => {
    await sessionManager.createSession({
      id: 'test-rewind-idle', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession('test-rewind-idle')?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession('test-rewind-idle')!;

    await sessionManager.rewindFiles('test-rewind-idle', 'gone-uuid', { filesOnly: true });

    expect(session.queryHandle!.interrupt).not.toHaveBeenCalled();
    expect(session.checkpoints.restore).toHaveBeenCalled();
    await sessionManager.destroySession('test-rewind-idle');
  });

  it('clears providerSessionId so the next query starts fresh', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rewind',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());

    // Simulate system_init to set providerSessionId
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-rewind');
    expect(session?.providerSessionId).toBe('mock-session-id');

    // Send a user message to create event history with a UUID
    await sessionManager.sendMessage('test-rewind', 'Hello');
    await new Promise((r) => setTimeout(r, 50));

    const userMsg = session!.eventHistory.find((e) => e.type === 'user_message');
    expect(userMsg).toBeDefined();
    const uuid = userMsg!.uuid!;

    // Rewind to that message
    await sessionManager.rewindFiles('test-rewind', uuid);
    await new Promise((r) => setTimeout(r, 50));

    // providerSessionId should be cleared
    expect(session?.providerSessionId).toBeNull();

    await sessionManager.destroySession('test-rewind');
  });

  it('restarts the query after rewind so SDK context is fresh', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rewind-restart',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    expect(mockAdapter.startCallCount).toBe(1);

    // Simulate system_init
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    // Send a user message
    await sessionManager.sendMessage('test-rewind-restart', 'Hello');
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-rewind-restart');
    const userMsg = session!.eventHistory.find((e) => e.type === 'user_message');
    const uuid = userMsg!.uuid!;

    // Rewind
    await sessionManager.rewindFiles('test-rewind-restart', uuid);
    await new Promise((r) => setTimeout(r, 100));

    // adapter.start() should be called again (query restarted)
    expect(mockAdapter.startCallCount).toBe(2);

    // Rewinding to the first message keeps no provider content, so the new
    // query starts a fresh conversation: no resume, no truncated fork.
    expect(mockAdapter.lastConfig?.resumeSessionId).toBeFalsy();
    expect(mockAdapter.lastConfig?.resumeAtUuid).toBeFalsy();

    await sessionManager.destroySession('test-rewind-restart');
  });

  it('truncates event history up to (excluding) the rewind target', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rewind-history',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    // Send two user messages
    await sessionManager.sendMessage('test-rewind-history', 'First message');
    await new Promise((r) => setTimeout(r, 50));
    await sessionManager.sendMessage('test-rewind-history', 'Second message');
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-rewind-history');
    const userMsgs = session!.eventHistory.filter((e) => e.type === 'user_message');
    expect(userMsgs).toHaveLength(2);

    // Rewind to the second message — should remove it from history
    const secondUuid = userMsgs[1].uuid!;
    await sessionManager.rewindFiles('test-rewind-history', secondUuid);
    await new Promise((r) => setTimeout(r, 50));

    const remainingUserMsgs = session!.eventHistory.filter((e) => e.type === 'user_message');
    expect(remainingUserMsgs).toHaveLength(1);
    expect((remainingUserMsgs[0] as any).text).toBe('First message');

    // Images only the rewound turns showed are deleted: pruned against what's
    // left, and the message itself, which goes back in the message box.
    const [prunedId, keptEvents] = attachments.pruneAttachments.mock.calls.at(-1) as unknown as [string, AgentEvent[]];
    expect(prunedId).toBe('test-rewind-history');
    expect(keptEvents.filter((e) => e.type === 'user_message').map((e: any) => e.text)).toEqual(['First message', 'Second message']);

    await sessionManager.destroySession('test-rewind-history');
  });

  it('emits rewind event to renderer', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rewind-emit',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    await sessionManager.sendMessage('test-rewind-emit', 'Hello');
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-rewind-emit');
    const userMsg = session!.eventHistory.find((e) => e.type === 'user_message');
    const uuid = userMsg!.uuid!;

    await sessionManager.rewindFiles('test-rewind-emit', uuid);
    await new Promise((r) => setTimeout(r, 50));

    // Check that rewind event was emitted
    const agentEventCalls = win._send.mock.calls.filter(
      (c: any[]) => c[0].includes('agent:event'),
    );
    const rewindEvent = agentEventCalls.find(
      (c: any[]) => c[1]?.type === 'rewind',
    );
    expect(rewindEvent).toBeDefined();
    expect(rewindEvent![1]).toMatchObject({ type: 'rewind', toMessageId: uuid });
    // The window gets the whole message, for a rewind to one it hasn't loaded.
    // The log doesn't: the rewind took that message out of it.
    expect(rewindEvent![1].message).toEqual({ text: 'Hello' });
    expect(session!.eventHistory.filter((e) => e.type === 'rewind')).toEqual([{ type: 'rewind', toMessageId: uuid }]);
    expect(JSON.stringify(session!.eventHistory)).not.toContain('Hello');

    await sessionManager.destroySession('test-rewind-emit');
  });

  it('sends each kept event with its place in the history, after a rewind and a /clear too', async () => {
    const id = 'test-event-index';
    const win = makeMockWindow();
    /** Events sent with an index that isn't their place in the history then. */
    const misplaced: unknown[] = [];
    win._send.mockImplementation((channel: string, event: AgentEvent, index?: number) => {
      if (channel !== `agent:event:${id}`) return;
      const history = sessionManager.getEventHistory(id);
      const right = TRANSIENT_EVENT_TYPES.has(event.type) ? index === undefined
        : index === history.length - 1 && history[index].type === event.type;
      if (!right) misplaced.push([event, index]);
    });
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await sessionManager.sendMessage(id, 'Hello');
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'Hi', uuid: 'a1' });
    sessionManager.injectEvent(id, { type: 'status', message: 'noted' });
    await vi.waitFor(() => expect(sessionManager.getEventHistory(id)).toContainEqual({ type: 'assistant_text', text: 'Hi', uuid: 'a1' }));
    const sent = sessionManager.getEventHistory(id).find((e) => e.type === 'user_message')!;
    await sessionManager.rewindFiles(id, (sent as { uuid: string }).uuid);
    expect(win._send.mock.calls.some(([, event]: [string, AgentEvent]) => event?.type === 'rewind')).toBe(true);

    sessionManager.clearEventHistory(id);
    sessionManager.injectEvent(id, { type: 'status', message: 'after the clear' });
    expect(win._send).toHaveBeenCalledWith(`agent:event:${id}`, { type: 'status', message: 'after the clear' }, expect.any(Number));
    expect(misplaced).toEqual([]);

    await sessionManager.destroySession(id);
  });

  it('filesOnly restores the working tree and leaves the conversation, history and refs alone', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rewind-files-only',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'keep-me', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    await sessionManager.sendMessage('test-rewind-files-only', 'Hello');
    // The turn has finished: nothing to interrupt before the restore.
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-rewind-files-only')!;
    const historyBefore = session.eventHistory.length;
    const providerBefore = session.providerSessionId;
    expect(providerBefore).not.toBeNull();
    const control = mockAdapter.control;

    await sessionManager.rewindFiles('test-rewind-files-only', 'pre-clear-uuid', { filesOnly: true });
    await new Promise((r) => setTimeout(r, 50));

    expect(session.checkpoints.restore).toHaveBeenCalledWith('test-rewind-files-only', expect.any(String), 'pre-clear-uuid');
    expect(session.checkpoints.pruneAfter).not.toHaveBeenCalled();
    expect(session.providerSessionId).toBe(providerBefore);
    // Nothing truncated: only the rewind marker, and the line offering the
    // replaced files back, were appended
    expect(session.eventHistory.length).toBe(historyBefore + 2);
    expect(session.eventHistory.slice(-2)).toMatchObject([{ type: 'rewind', filesOnly: true }, { type: 'files_kept', reason: 'rewind', copy: 'kept-copy' }]);
    expect(session.eventHistory.some((e) => e.type === 'user_message')).toBe(true);
    // The query was not restarted
    expect(mockAdapter.control).toBe(control);

    const rewindEvent = win._send.mock.calls.find(
      (c: any[]) => c[0].includes('agent:event') && c[1]?.type === 'rewind',
    );
    expect(rewindEvent![1]).toMatchObject({ type: 'rewind', toMessageId: 'pre-clear-uuid', filesOnly: true });

    await sessionManager.destroySession('test-rewind-files-only');
  });

  it('starts the agent on a new conversation when it can\'t rewind', async () => {
    (mockAdapter.capabilities as Record<string, boolean>).rewind = false;
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rewind-fresh', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    await sessionManager.sendMessage('test-rewind-fresh', 'First');
    await new Promise((r) => setTimeout(r, 50));
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'reply one', uuid: 'sdk-uuid-1' });
    await new Promise((r) => setTimeout(r, 50));
    await sessionManager.sendMessage('test-rewind-fresh', 'Second');
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-rewind-fresh');
    const secondUuid = session!.eventHistory.filter((e) => e.type === 'user_message')[1].uuid!;
    await sessionManager.rewindFiles('test-rewind-fresh', secondUuid);
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await new Promise((r) => setTimeout(r, 50));

    // Resuming would bring back the rewound turns, so the agent starts over.
    expect(mockAdapter.lastConfig?.resumeSessionId).toBeNull();
    expect(mockAdapter.lastConfig?.resumeAtUuid).toBeNull();
    expect(session!.eventHistory.some((e) => e.type === 'status' && /can't forget part of a thread/.test(e.message))).toBe(true);

    await sessionManager.destroySession('test-rewind-fresh');
  });

  it('forks the provider conversation at the last kept assistant message', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rewind-fork',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    // Turn 1: user message + assistant reply carrying a provider uuid
    await sessionManager.sendMessage('test-rewind-fork', 'First');
    await new Promise((r) => setTimeout(r, 50));
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'reply one', uuid: 'sdk-uuid-1' });
    await new Promise((r) => setTimeout(r, 50));

    // Turn 2: the message we rewind away
    await sessionManager.sendMessage('test-rewind-fork', 'Second');
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-rewind-fork');
    const userMsgs = session!.eventHistory.filter((e) => e.type === 'user_message');
    const secondUuid = userMsgs[1].uuid!;

    await sessionManager.rewindFiles('test-rewind-fork', secondUuid);
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await new Promise((r) => setTimeout(r, 50));

    // Provider session is kept so the restarted query resumes it, truncated
    // at the last kept assistant message and forked.
    expect(session?.providerSessionId).toBe('mock-session-id');
    expect(mockAdapter.lastConfig?.resumeSessionId).toBe('mock-session-id');
    expect(mockAdapter.lastConfig?.resumeAtUuid).toBe('sdk-uuid-1');
    // Started, but not forked yet: that comes with the first prompt.
    expect(session?.pendingResumeAt).toBe('sdk-uuid-1');

    // Saved with the point to cut it at, for a thread closed before the
    // forked session's system_init.
    const { worktreeManager } = await import('./worktree-manager.js');
    expect(vi.mocked(worktreeManager.saveRewoundSession)).toHaveBeenCalledWith('test-rewind-fork', { sessionId: 'mock-session-id', at: 'sdk-uuid-1' });
    expect(vi.mocked(worktreeManager.saveProviderSessionId)).toHaveBeenLastCalledWith('test-rewind-fork', 'mock-session-id');

    await sessionManager.destroySession('test-rewind-fork');
  });

  it('goes back to the same point in a thread closed right after a rewind', async () => {
    await sessionManager.createSession({
      id: 'test-rewind-reopened', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      resumeSessionId: 'old-session', resumeAt: 'sdk-uuid-1',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    expect(mockAdapter.lastConfig).toMatchObject({ resumeSessionId: 'old-session', resumeAtUuid: 'sdk-uuid-1' });
    await sessionManager.destroySession('test-rewind-reopened');
  });

  it('cancels any pending memory auto-save on rewind', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rewind-autosave',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    await sessionManager.sendMessage('test-rewind-autosave', 'Hello');
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-rewind-autosave');
    const userMsg = session!.eventHistory.find((e) => e.type === 'user_message');

    await sessionManager.rewindFiles('test-rewind-autosave', userMsg!.uuid!);

    const autosave = await import('./memory-autosave.js');
    expect(vi.mocked(autosave.cancelAutoSave)).toHaveBeenCalledWith('test-rewind-autosave');

    await sessionManager.destroySession('test-rewind-autosave');
  });

  it('degrades to a files-only restore for a checkpoint whose message is no longer in the conversation', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-rewind-stale',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));

    await sessionManager.sendMessage('test-rewind-stale', 'Hello');
    const session = sessionManager.getSession('test-rewind-stale')!;
    const userMessagesBefore = session.eventHistory.filter((e) => e.type === 'user_message');
    const startsBefore = mockAdapter.startCallCount;
    win._send.mockClear();

    // A uuid that only exists as a git ref (e.g. the target of an earlier
    // rewind) must not wipe the conversation by starting a fresh one.
    await sessionManager.rewindFiles('test-rewind-stale', 'not-in-history');
    await new Promise((r) => setTimeout(r, 50));

    expect(session.checkpoints.restore).toHaveBeenCalledWith('test-rewind-stale', expect.any(String), 'not-in-history');
    expect(session.checkpoints.pruneAfter).not.toHaveBeenCalled();
    expect(session.eventHistory.filter((e) => e.type === 'user_message')).toEqual(userMessagesBefore);
    expect(session.providerSessionId).toBe('mock-session-id');
    expect(mockAdapter.startCallCount).toBe(startsBefore);
    const rewindEvents = win._send.mock.calls
      .filter((c: any[]) => String(c[0]).startsWith('agent:event'))
      .map((c: any[]) => c[1])
      .filter((e: any) => e?.type === 'rewind');
    expect(rewindEvents).toEqual([{ type: 'rewind', toMessageId: 'not-in-history', filesOnly: true }]);

    await expect(
      sessionManager.rewindFiles('test-rewind-stale', 'not-in-history', { conversationOnly: true }),
    ).rejects.toThrow(/no longer part of the thread/);

    await sessionManager.destroySession('test-rewind-stale');
  });
});

describe('a restart after a rewind, before the next prompt', () => {
  const TRUNCATED = { resumeSessionId: 'mock-session-id', resumeAtUuid: 'asst-1' };

  /** A thread of two turns, rewound to before the second. */
  async function rewound(id: string): Promise<ManagedSession> {
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const session = sessionManager.getSession(id)!;
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    for (const n of [1, 2]) {
      await sessionManager.sendMessage(id, `prompt ${n}`);
      mockAdapter.control!.emitEvent({ type: 'assistant_text', text: `reply ${n}`, uuid: `asst-${n}` });
      mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
      await vi.waitFor(() => expect(session.eventHistory.filter((e) => e.type === 'result')).toHaveLength(n));
    }
    const second = session.eventHistory.findLast((e) => e.type === 'user_message') as { uuid: string };
    await sessionManager.rewindFiles(id, second.uuid);
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await vi.waitFor(() => expect(session.queryHandle).toBe(mockAdapter.lastHandle));
    expect(mockAdapter.lastConfig).toMatchObject(TRUNCATED);
    return session;
  }

  it('leaves the rewound turns out when the thread slept', async () => {
    await rewound('test-rewound-sleep');
    expect(await sessionManager.sleepSession('test-rewound-sleep')).toBe(true);

    await sessionManager.sendMessage('test-rewound-sleep', 'prompt 2, reworded');

    expect(mockAdapter.startCallCount).toBe(3);
    expect(mockAdapter.lastConfig).toMatchObject(TRUNCATED);
    await sessionManager.destroySession('test-rewound-sleep');
  });

  it('leaves them out when a project is linked, and again after that', async () => {
    await rewound('test-rewound-link');
    for (const starts of [3, 4]) {
      await sessionManager.setLinked('test-rewound-link', [], 'Note: b is gone.\n');
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts));
      expect(mockAdapter.lastConfig).toMatchObject(TRUNCATED);
    }
    await sessionManager.destroySession('test-rewound-link');
  });

  it('resumes the fork as it is once the agent has made it', async () => {
    const session = await rewound('test-rewound-forked');
    mockAdapter.lastHandle!.getSessionId = () => 'forked-id';
    await sessionManager.sendMessage('test-rewound-forked', 'prompt 2, reworded');
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'forked-id', model: 'm', tools: [] });
    await vi.waitFor(() => expect(session.providerSessionId).toBe('forked-id'));

    await sessionManager.stopQuery('test-rewound-forked');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(3));

    expect(mockAdapter.lastConfig).toMatchObject({ resumeSessionId: 'forked-id', resumeAtUuid: null });
    await sessionManager.destroySession('test-rewound-forked');
  });
});

describe('AgentSessionManager checkpoint capture', () => {
  it('captures the baseline before the query starts and does not resume for a fresh session', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-cp-baseline',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const session = sessionManager.getSession('test-cp-baseline')!;

    // Baseline is queued before adapter.start resolves, so no user prompt can
    // be captured ahead of it.
    expect(session.checkpoints.captureBaseline).toHaveBeenCalledWith('test-cp-baseline', expect.any(String));

    // system_init sets providerSessionId from the handle; that must not be
    // mistaken for a resumed session (which would skip the baseline).
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    expect(session.providerSessionId).toBe('mock-session-id');
    expect(session.checkpoints.resume).not.toHaveBeenCalled();
    expect(session.checkpoints.captureBaseline).toHaveBeenCalledTimes(1);

    await sessionManager.destroySession('test-cp-baseline');
  });

  it('resumes checkpoint state instead of capturing a baseline for a resumed provider session', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-cp-resume',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      resumeSessionId: 'persisted-provider-id',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const session = sessionManager.getSession('test-cp-resume')!;
    expect(session.checkpoints.captureBaseline).not.toHaveBeenCalled();

    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'persisted-provider-id', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    expect(session.checkpoints.resume).toHaveBeenCalledWith('test-cp-resume', expect.any(String));
    expect(session.checkpoints.captureBaseline).not.toHaveBeenCalled();

    await sessionManager.destroySession('test-cp-resume');
  });

  it('waits for the checkpoint before handing the prompt to the agent', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-cp-order',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    const session = sessionManager.getSession('test-cp-order')!;

    let finishCapture!: (ok: boolean) => void;
    vi.mocked(session.checkpoints.capture).mockImplementationOnce(
      () => new Promise<boolean>((resolve) => { finishCapture = resolve; }),
    );

    const pending = sessionManager.sendMessage('test-cp-order', 'Edit the files');
    await new Promise((r) => setTimeout(r, 20));
    // The prompt is in history (the thread shows it) but the agent has not
    // been given it while `git add -A` is still snapshotting the tree.
    expect(session.eventHistory.some((e) => e.type === 'user_message' && e.text === 'Edit the files')).toBe(true);
    expect(session.queryHandle!.sendMessage).not.toHaveBeenCalled();

    finishCapture(true);
    expect(await pending).toBe(true);
    expect(session.queryHandle!.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Edit the files' }));
    expect(session.checkpoints.capture).toHaveBeenCalledWith('test-cp-order', expect.any(String), expect.any(String), 'Edit the files', expect.any(Function));

    await sessionManager.destroySession('test-cp-order');
  });

  it('still sends the prompt but tells the thread when the checkpoint could not be captured', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-cp-fail',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    const session = sessionManager.getSession('test-cp-fail')!;
    vi.mocked(session.checkpoints.capture).mockResolvedValueOnce(false);
    win._send.mockClear();

    expect(await sessionManager.sendMessage('test-cp-fail', 'Hello')).toBe(true);
    expect(session.queryHandle!.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'Hello' }));

    const errors = session.eventHistory.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect((errors[0] as any).message).toMatch(/Checkpoint could not be captured/);

    await sessionManager.destroySession('test-cp-fail');
  });

  it('says so once while captures keep failing, and again after one succeeds', async () => {
    await sessionManager.createSession({
      id: 'test-cp-repeat', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    const session = sessionManager.getSession('test-cp-repeat')!;
    const errorCount = () => session.eventHistory.filter((e) => e.type === 'error').length;

    vi.mocked(session.checkpoints.capture).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await sessionManager.sendMessage('test-cp-repeat', 'one');
    await sessionManager.sendMessage('test-cp-repeat', 'two');
    expect(errorCount()).toBe(1);

    vi.mocked(session.checkpoints.capture).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await sessionManager.sendMessage('test-cp-repeat', 'three');
    await sessionManager.sendMessage('test-cp-repeat', 'four');
    expect(errorCount()).toBe(2);

    await sessionManager.destroySession('test-cp-repeat');
  });

  it('names each file the checkpoint could not read once, until it can be read again', async () => {
    await sessionManager.createSession({
      id: 'test-cp-unread', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    const session = sessionManager.getSession('test-cp-unread')!;
    const unread = [['app.mdf'], ['app.mdf', 'app.ldf'], [], ['app.mdf']];
    for (const files of unread) {
      vi.mocked(session.checkpoints.capture).mockImplementationOnce(async (_id, _cwd, _uuid, _text, onLeftOut) => {
        onLeftOut?.([...files.map((file) => ({ path: file, why: 'unreadable' as const })), { path: 'big.iso', why: 'too-large' }]);
        return true;
      });
      await sessionManager.sendMessage('test-cp-unread', 'hello');
    }
    expect(session.eventHistory.flatMap((e) => (e.type === 'status' && e.message.startsWith("Couldn't read") ? [e.message] : []))).toEqual([
      "Couldn't read app.mdf for this message's checkpoint, as another program may have it open. A rewind to here leaves it as it is.",
      "Couldn't read app.ldf for this message's checkpoint, as another program may have it open. A rewind to here leaves it as it is.",
      "Couldn't read app.mdf for this message's checkpoint, as another program may have it open. A rewind to here leaves it as it is.",
    ]);

    await sessionManager.destroySession('test-cp-unread');
  });
});

describe('AgentSessionManager model handling', () => {
  it('starts a new session with the adapter default model', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-model-default',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    // No defaultModel configured → falls back to getModels()[0].id
    expect(mockAdapter.lastConfig?.model).toBe('mock-model');

    await sessionManager.destroySession('test-model-default');
  });

  const BASE_SETTINGS = { defaultSystemPromptAppend: null, toolAllowRules: [], toolDenyRules: [], workingDirectories: [], cavemanMode: 'off' };

  it('records which agent the conversation runs', async () => {
    await sessionManager.createSession({ id: 'test-agent-recorded', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    const { worktreeManager } = await import('./worktree-manager.js');
    expect(worktreeManager.saveAdapterType).toHaveBeenCalledWith('test-agent-recorded', 'mock');
    await sessionManager.destroySession('test-agent-recorded');
  });

  it("starts on this agent's saved default model", async () => {
    settingsMock.getSettings.mockReturnValueOnce({ ...BASE_SETTINGS, defaultModels: { mock: 'mock-saved', 'claude-code': 'claude-sonnet-4-6' } });
    await sessionManager.createSession({ id: 'test-model-saved', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.model).toBe('mock-saved');
    await sessionManager.destroySession('test-model-saved');
  });

  it("never hands another agent's default model to this agent", async () => {
    settingsMock.getSettings.mockReturnValueOnce({ ...BASE_SETTINGS, defaultModels: { 'claude-code': 'claude-sonnet-4-6' } });
    await sessionManager.createSession({ id: 'test-model-other', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.model).toBe('mock-model');
    await sessionManager.destroySession('test-model-other');
  });

  it('honours an explicit model passed to createSession (resume path)', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-model-explicit',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      model: 'restored-model',
    });

    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.model).toBe('restored-model');

    await sessionManager.destroySession('test-model-explicit');
  });

  it('normalises a dated system_init model back to the picker id and persists it', async () => {
    const { worktreeManager } = await import('./worktree-manager.js') as any;
    const win = makeMockWindow();
    // Start from a different model so the normalised system_init value is a change
    await sessionManager.createSession({
      id: 'test-model-normalize',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      model: 'restored-model',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    // SDK reports a dated alias of the known short id
    mockAdapter.control!.emitEvent({
      type: 'system_init',
      sessionId: 'mock-session-id',
      model: 'mock-model-20260101',
      tools: [],
    });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-model-normalize');
    expect(session?.model).toBe('mock-model'); // normalised, not the dated string
    expect(worktreeManager.saveModel).toHaveBeenCalledWith('test-model-normalize', 'mock-model');

    await sessionManager.destroySession('test-model-normalize');
  });

  it('does not clobber session.model when system_init reports an unknown model', async () => {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-model-unknown',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
      model: 'restored-model',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({
      type: 'system_init',
      sessionId: 'mock-session-id',
      model: 'something-unrecognised',
      tools: [],
    });
    await new Promise((r) => setTimeout(r, 50));

    const session = sessionManager.getSession('test-model-unknown');
    expect(session?.model).toBe('restored-model'); // unchanged

    await sessionManager.destroySession('test-model-unknown');
  });

  it('persists the model on a live setModel switch', async () => {
    const { worktreeManager } = await import('./worktree-manager.js') as any;
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'test-model-switch',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const session = sessionManager.getSession('test-model-switch');
    expect(session?.model).toBe('mock-model');
    await sessionManager.setModel('test-model-switch', 'mock-lite');

    expect(session?.queryHandle?.setModel).toHaveBeenCalledWith('mock-lite');
    expect(session?.model).toBe('mock-lite');
    expect(worktreeManager.saveModel).toHaveBeenCalledWith('test-model-switch', 'mock-lite');

    await sessionManager.destroySession('test-model-switch');
  });
});

describe('AgentSessionManager stop/restart race', () => {
  it('relaunches the query when a stop arrives during startup (no hang, no dead handle)', async () => {
    let release!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { release = r; });
    const win = makeMockWindow();

    await sessionManager.createSession({
      id: 'test-race',
      branch: 'main',
      cwd: '/repo',
      repoPath: '/repo',
      window: win,
      adapterType: 'mock',
    });

    // The first start() has been entered and is blocked on the gate
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
    expect(sessionManager.getSession('test-race')?.queryHandle).toBeNull();

    // Stop while startup is still in flight — must not be dropped by the guard
    await sessionManager.stopQuery('test-race');

    // Release the blocked first start(); the in-flight run should relaunch
    release();

    // A fresh start() happens and installs a usable handle
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    await vi.waitFor(() =>
      expect(sessionManager.getSession('test-race')?.queryHandle).not.toBeNull(),
    );

    // queryReady was resolved by the relaunch (not left hanging), so sendMessage works
    const ok = await sessionManager.sendMessage('test-race', 'hello');
    expect(ok).toBe(true);

    await sessionManager.destroySession('test-race');
  });

  it('kills the agent a stop during startup replaced, before closing it', async () => {
    let release!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { release = r; });
    mockAdapter.pid = 4646;
    await sessionManager.createSession({
      id: 'test-race-kill', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
    await sessionManager.stopQuery('test-race-kill');

    release();
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));

    const [replaced] = mockAdapter.handles;
    expect(agentTree.kill).toHaveBeenCalledWith(4646);
    expect(agentTree.kill.mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(replaced.close).mock.invocationCallOrder[0]);
    await sessionManager.destroySession('test-race-kill');
  });
});

describe('AgentSessionManager ending an agent to stop or restart it', () => {
  const init: AdapterEvent = { type: 'system_init', sessionId: 'provider-1', model: 'mock-model', tools: [] };

  async function startSession(id: string) {
    const win = makeMockWindow();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    mockAdapter.control!.emitEvent(init);
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.status).toBe('running'));
    return { win, session: sessionManager.getSession(id)! };
  }
  /** Hold the next process tree kill until the returned call. */
  function holdKill(): () => void {
    let killed!: () => void;
    agentTree.kill.mockImplementationOnce(() => new Promise<void>((r) => { killed = r; }));
    return () => killed();
  }
  /** A turn whose agent won't stop: `giveUp` fails the interrupt. */
  async function stuckTurn(id: string) {
    mockAdapter.pid = 5151;
    const started = await startSession(id);
    await sessionManager.sendMessage(id, 'go');
    let giveUp!: () => void;
    const handle = started.session.queryHandle!;
    vi.mocked(handle.interrupt!).mockImplementationOnce(() => new Promise((_, reject) => {
      giveUp = () => reject(new Error('Stopping the turn timed out after 10s'));
    }));
    return { ...started, handle, control: mockAdapter.control!, giveUp: () => giveUp() };
  }
  const textsTo = (handle: AgentQueryHandle) => vi.mocked(handle.sendMessage).mock.calls.map(([m]) => m.text);
  const unclosed = () => mockAdapter.handles.filter((h) => vi.mocked(h.close).mock.calls.length === 0);

  it("kills an agent that won't stop, ends its turn cleanly and starts another", async () => {
    const { session, handle, control, giveUp } = await stuckTurn('test-stuck');
    const release = holdKill();

    const stop = sessionManager.interruptQuery('test-stuck');
    giveUp();
    await vi.waitFor(() => expect(agentTree.kill).toHaveBeenCalledWith(5151));
    // Dying, it reports its own exit, as ACP agents do.
    control.emitEvent({ type: 'error', message: 'Mock Agent exited with code 1' });
    await new Promise((r) => setTimeout(r, 20));
    release();
    await stop;

    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());
    expect(session.queryHandle).not.toBe(handle);
    expect(unclosed()).toEqual([session.queryHandle]);
    expect(sessionManager.turnState('test-stuck').midTurn).toBe(false);
    expect(session.eventHistory.filter((e) => e.type === 'error')).toEqual([]);
    // The user stopped it: the next start doesn't offer to continue it.
    expect(openCutOff(session.eventHistory, true)).toBeNull();
    await sessionManager.destroySession('test-stuck');
  });

  it("shows no error for a turn that fails because its agent was killed", async () => {
    const { session, control, giveUp } = await stuckTurn('test-stuck-result');
    const release = holdKill();

    const stop = sessionManager.interruptQuery('test-stuck-result');
    giveUp();
    await vi.waitFor(() => expect(agentTree.kill).toHaveBeenCalled());
    control.emitEvent({ type: 'result', subtype: 'error_during_execution', isError: true, errors: ['Mock Agent exited'] });
    await vi.waitFor(() => expect(session.eventHistory.at(-1)?.type).toBe('result'));
    release();
    await stop;

    expect(session.eventHistory.filter((e) => e.type === 'result')).toEqual([expect.objectContaining({ isError: false, errors: undefined })]);
    await sessionManager.destroySession('test-stuck-result');
  });

  it("gives a prompt sent while an agent won't stop to the one started in its place", async () => {
    const { session, handle, giveUp } = await stuckTurn('test-stuck-send');

    const stop = sessionManager.interruptQuery('test-stuck-send');
    const sent = sessionManager.sendMessage('test-stuck-send', 'do this instead');
    await new Promise((r) => setTimeout(r, 20));
    expect(textsTo(handle)).toEqual(['go']);
    giveUp();
    await stop;

    expect(await sent).toBe(true);
    expect(textsTo(handle)).toEqual(['go']);
    expect(textsTo(session.queryHandle!)).toEqual(['do this instead']);
    expect(sessionManager.turnState('test-stuck-send').midTurn).toBe(true);
    await sessionManager.destroySession('test-stuck-send');
  });

  it('starts one agent when Stop is pressed again before the first gives up', async () => {
    const { session, handle, giveUp } = await stuckTurn('test-stuck-twice');
    let giveUpAgain!: () => void;
    const first = sessionManager.interruptQuery('test-stuck-twice');
    vi.mocked(handle.interrupt!).mockImplementationOnce(() => new Promise((_, reject) => { giveUpAgain = () => reject(new Error('timed out')); }));
    const second = sessionManager.interruptQuery('test-stuck-twice');

    giveUp();
    await first;
    giveUpAgain();
    await second;

    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());
    expect(mockAdapter.startCallCount).toBe(2);
    await sessionManager.destroySession('test-stuck-twice');
  });

  /** Stopped with an unread steer, the agent is killed: held there. */
  async function killing(id: string) {
    (mockAdapter.capabilities as Record<string, boolean>).steering = true;
    mockAdapter.pid = 6161;
    const started = await startSession(id);
    await sessionManager.sendMessage(id, 'go');
    expect(sessionManager.steerMessage(id, 'also this', crypto.randomUUID())).toBe('steered');
    const release = holdKill();
    const stop = sessionManager.interruptQuery(id);
    await vi.waitFor(() => expect(agentTree.kill).toHaveBeenCalled());
    return { ...started, stop, release };
  }

  it('holds a prompt sent while the stopped agent is being killed for the next one', async () => {
    const { session, stop, release } = await killing('test-kill-send');
    const sent = sessionManager.sendMessage('test-kill-send', 'do this instead');
    await new Promise((r) => setTimeout(r, 20));
    expect(mockAdapter.startCallCount).toBe(1);
    release();
    await stop;

    expect(await sent).toBe(true);
    expect(mockAdapter.startCallCount).toBe(2);
    expect(textsTo(session.queryHandle!)).toEqual(['do this instead']);
    await sessionManager.destroySession('test-kill-send');
  });

  it('leaves one agent running after another restart during that kill', async () => {
    const { session, stop, release } = await killing('test-kill-restart');
    // A rewind, a linked project, another agent.
    const again = sessionManager.stopQuery('test-kill-restart');
    await new Promise((r) => setTimeout(r, 20));
    // Nothing starts beside the agent that is going.
    expect(mockAdapter.startCallCount).toBe(1);
    release();
    await Promise.all([stop, again]);

    await vi.waitFor(() => expect(session.queryHandle).toBeTruthy());
    expect(unclosed()).toEqual([session.queryHandle]);
    await sessionManager.destroySession('test-kill-restart');
  });

  it('leaves one agent running after a stop while an ended one is being cleared up', async () => {
    mockAdapter.pid = 7171;
    const { session } = await startSession('test-ended-stop');
    mockAdapter.control!.finish();
    await vi.waitFor(() => expect(session.status).toBe('stopped'));
    const release = holdKill();
    const sent = sessionManager.sendMessage('test-ended-stop', 'hello');
    await vi.waitFor(() => expect(agentTree.kill).toHaveBeenCalled());

    const stop = sessionManager.stopQuery('test-ended-stop');
    await new Promise((r) => setTimeout(r, 20));
    expect(mockAdapter.startCallCount).toBe(1);
    release();
    await stop;

    expect(await sent).toBe(true);
    expect(unclosed()).toEqual([session.queryHandle]);
    await sessionManager.destroySession('test-ended-stop');
  });

  it('leaves one agent running when one finishes starting while a stop is part way through', async () => {
    let started!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { started = r; });
    mockAdapter.pid = 8181;
    await sessionManager.createSession({ id: 'test-start-mid-stop', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
    const session = sessionManager.getSession('test-start-mid-stop')!;

    // Switching agents, or removing a linked project's worktree.
    let removed!: () => void;
    const stop = sessionManager.stopQuery('test-start-mid-stop', () => new Promise<void>((r) => { removed = r; }));
    const sent = sessionManager.sendMessage('test-start-mid-stop', 'hello');
    started();
    await vi.waitFor(() => expect(mockAdapter.handles[0]?.close).toHaveBeenCalled());
    expect(mockAdapter.startCallCount).toBe(1);
    removed();
    await stop;

    expect(await sent).toBe(true);
    expect(textsTo(mockAdapter.handles[0])).toEqual([]);
    expect(unclosed()).toEqual([session.queryHandle]);
    expect(textsTo(session.queryHandle!)).toEqual(['hello']);
    await sessionManager.destroySession('test-start-mid-stop');
  });

  it('says why the turn ended when its agent goes without an error, and nothing when it was idle', async () => {
    const errors = (session: { eventHistory: AgentEvent[] }) => session.eventHistory.filter((e) => e.type === 'error');
    const { session: idle } = await startSession('test-ends-idle');
    mockAdapter.control!.finish();
    await vi.waitFor(() => expect(idle.status).toBe('stopped'));
    expect(errors(idle)).toEqual([]);

    const { session: working } = await startSession('test-ends-mid-turn');
    await sessionManager.sendMessage('test-ends-mid-turn', 'hello');
    mockAdapter.control!.finish();
    await vi.waitFor(() => expect(working.status).toBe('stopped'));
    expect(errors(working)).toEqual([{ type: 'error', message: 'The agent stopped before it finished.' }]);
    await sessionManager.destroySession('test-ends-idle');
    await sessionManager.destroySession('test-ends-mid-turn');
  });

  it('says so when an agent started in place of an ended one ends too', async () => {
    const { win, session } = await startSession('test-ends-again');
    mockAdapter.control!.finish();
    await vi.waitFor(() => expect(session.status).toBe('stopped'));
    // A rewind or a switch: there is no run left to stop.
    await sessionManager.stopQuery('test-ends-again');
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    mockAdapter.control!.emitEvent(init);
    await vi.waitFor(() => expect(session.status).toBe('running'));
    win._send.mockClear();

    mockAdapter.control!.error(new Error('agent crashed'));

    await vi.waitFor(() => expect(session.status).toBe('stopped'));
    expect(win._send.mock.calls.some(([, e]: [string, AgentEvent]) => e?.type === 'process_exit')).toBe(true);
    await sessionManager.destroySession('test-ends-again');
  });

  it("shows the thread failed when the agent can't start again after a stop", async () => {
    const { win, session } = await startSession('test-restart-fails');
    vi.spyOn(mockAdapter, 'start').mockRejectedValueOnce(new Error('cannot start'));

    await sessionManager.stopQuery('test-restart-fails');

    await vi.waitFor(() => expect(session.status).toBe('error'));
    expect(win._send).toHaveBeenCalledWith(IPC.SESSION_STATUS, 'test-restart-fails', 'error');
    // The next prompt tries again.
    expect(await sessionManager.sendMessage('test-restart-fails', 'hello')).toBe(true);
    await sessionManager.destroySession('test-restart-fails');
  });
});

describe('AgentSessionManager wake-from-sleep', () => {
  async function makeRunningSession(id: string) {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'mock-model', tools: [] });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.status).toBe('running'));
    return win;
  }

  it('marks a session whose query died during sleep as stopped and returns it to resume', async () => {
    const win = await makeRunningSession('test-sleep-dead');
    sessionManager.captureSuspendState();
    // Simulate the SDK query not surviving suspend.
    sessionManager.getSession('test-sleep-dead')!.queryHandle = null;

    const toResume = sessionManager.healthCheckAll();

    expect(toResume).toContain('test-sleep-dead');
    expect(sessionManager.getSession('test-sleep-dead')?.status).toBe('stopped');
    expect(win._send).toHaveBeenCalledWith(expect.any(String), 'test-sleep-dead', 'stopped');

    await sessionManager.destroySession('test-sleep-dead');
  });

  it('does not resume a session whose query survived sleep', async () => {
    await makeRunningSession('test-sleep-alive');
    sessionManager.captureSuspendState();
    // queryHandle intact → still running after the health check.

    const toResume = sessionManager.healthCheckAll();

    expect(toResume).not.toContain('test-sleep-alive');
    expect(sessionManager.getSession('test-sleep-alive')?.status).toBe('running');

    await sessionManager.destroySession('test-sleep-alive');
  });

  it('leaves a thread alone whose agent was only starting when the PC went to sleep', async () => {
    const id = 'test-sleep-waking';
    const win = await makeRunningSession(id);
    expect(await sessionManager.sleepSession(id)).toBe(true);
    let openGate!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
    const sent = sessionManager.sendMessage(id, 'go');
    await vi.waitFor(() => expect(sessionManager.getSession(id)!.status).toBe('running'));
    expect(sessionManager.getSession(id)!.queryHandle).toBeNull();
    win._send.mockClear();

    sessionManager.captureSuspendState();
    expect(sessionManager.healthCheckAll()).toEqual([]);
    expect(win._send).not.toHaveBeenCalledWith(expect.any(String), id, 'stopped');
    openGate();
    expect(await sent).toBe(true);
    expect(sessionManager.getSession(id)!.status).toBe('running');

    await sessionManager.destroySession(id);
  });

  it("doesn't count the time asleep toward a turn's minutes, said once or twice", async () => {
    await makeRunningSession('test-sleep-clock');
    await sessionManager.sendMessage('test-sleep-clock', 'go');
    const { limits } = sessionManager.getSession('test-sleep-clock')!;
    const now = vi.spyOn(Date, 'now');
    try {
      const start = limits.turn!.startedAt;
      const at = (minutes: number) => now.mockReturnValue(start + minutes * 60_000);
      at(2);
      sessionManager.captureSuspendState();
      sessionManager.captureSuspendState();
      at(540);
      sessionManager.healthCheckAll();
      sessionManager.healthCheckAll();
      at(543);
      expect(turnElapsedMs(limits.turn!)).toBe(5 * 60_000);
    } finally {
      now.mockRestore();
    }
    await sessionManager.destroySession('test-sleep-clock');
  });

  it('only resumes sessions captured at suspend, not ones started afterwards', async () => {
    await makeRunningSession('test-sleep-A');
    sessionManager.captureSuspendState(); // snapshot contains only A
    await makeRunningSession('test-sleep-B'); // started after the snapshot

    sessionManager.getSession('test-sleep-A')!.queryHandle = null;
    sessionManager.getSession('test-sleep-B')!.queryHandle = null;

    const toResume = sessionManager.healthCheckAll();

    expect(toResume).toContain('test-sleep-A');
    expect(toResume).not.toContain('test-sleep-B');
    // B is still marked stopped (health check marks every dead query)…
    expect(sessionManager.getSession('test-sleep-B')?.status).toBe('stopped');

    await sessionManager.destroySession('test-sleep-A');
    await sessionManager.destroySession('test-sleep-B');
  });
});

describe('AgentSessionManager resume of a missing conversation', () => {
  const missing = (providerSessionId?: string) =>
    new ResumeNotFoundError(`No conversation found with session ID: ${providerSessionId}`);

  /** Start a session resuming `providerSessionId`; returns once its query is up. */
  async function startResume(id: string, providerSessionId?: string) {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
      resumeSessionId: providerSessionId,
    });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).not.toBeNull());
    await new Promise((r) => setTimeout(r, 10));
    return win;
  }

  /** Resume `providerSessionId` and fail the run the way Claude Code does
   *  when that conversation's transcript is gone. */
  async function resumeMissing(id: string, providerSessionId?: string) {
    const win = await startResume(id, providerSessionId);
    mockAdapter.control!.error(missing(providerSessionId));
    return win;
  }

  const eventsOf = (win: ReturnType<typeof makeMockWindow>) =>
    win._send.mock.calls.map(([, event]: [string, AgentEvent | string]) => event).filter((e: unknown) => typeof e === 'object') as AgentEvent[];
  const sentTexts = (handle: AgentQueryHandle) => vi.mocked(handle.sendMessage).mock.calls.map(([m]) => m.text);

  it('forgets the context figures when the agent starts a new conversation', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    vi.mocked(worktreeManager.getContextUsage).mockResolvedValueOnce({ inputTokens: 3, cacheReadTokens: 80_000, cacheCreationTokens: 500, contextWindow: 200_000 });
    await resumeMissing('test-gone-context', 'gone-id');

    await vi.waitFor(() => expect(worktreeManager.saveContextUsage).toHaveBeenCalledWith('test-gone-context', null));
    expect(sessionManager.getSession('test-gone-context')!.contextUsage).toBeNull();
    // An open thread's own answer: not the figures still being cleared on disk.
    expect(await sessionManager.contextUsage('test-gone-context')).toBeNull();

    await sessionManager.destroySession('test-gone-context');
  });

  it('forgets the missing conversation and starts a new one', async () => {
    const win = await resumeMissing('test-gone', 'gone-id');

    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    expect(mockAdapter.lastConfig?.resumeSessionId).toBeNull();
    expect(mockAdapter.lastConfig?.resumeAtUuid).toBeNull();
    const { worktreeManager } = await import('./worktree-manager.js');
    expect(worktreeManager.saveProviderSessionId).toHaveBeenCalledWith('test-gone', '');

    const events = eventsOf(win);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'status', level: 'warning', newConversation: true, message: expect.stringContaining("couldn't find its record of this thread"),
    }));
    // Not reported as stopped: the renderer would resume the same id again.
    expect(events.some((e) => e.type === 'process_exit' || e.type === 'error')).toBe(false);
    expect(win._send).not.toHaveBeenCalledWith(expect.any(String), 'test-gone', 'stopped');

    // The new conversation takes messages as usual.
    await vi.waitFor(() => expect(sessionManager.getSession('test-gone')?.queryHandle).toBe(mockAdapter.lastHandle));
    expect(await sessionManager.sendMessage('test-gone', 'hello')).toBe(true);
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'hello' }));

    await sessionManager.destroySession('test-gone');
  });

  it('holds a message sent during the restart for the new conversation', async () => {
    const win = await resumeMissing('test-gone-send', 'gone-id');
    const sending = sessionManager.sendMessage('test-gone-send', 'held');

    expect(await sending).toBe(true);
    expect(mockAdapter.startCallCount).toBe(2);
    expect(mockAdapter.lastHandle!.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'held' }));
    expect(eventsOf(win).some((e) => e.type === 'error')).toBe(false);

    await sessionManager.destroySession('test-gone-send');
  });

  it('sends the new conversation a prompt the missing one never answered, ahead of later ones', async () => {
    await startResume('test-gone-early', 'gone-id');
    const oldHandle = mockAdapter.lastHandle!;
    // Sent while the agent is still starting, before it reports the error.
    expect(await sessionManager.sendMessage('test-gone-early', 'early')).toBe(true);
    expect(sentTexts(oldHandle)).toEqual(['early']);

    mockAdapter.control!.error(missing('gone-id'));
    const later = sessionManager.sendMessage('test-gone-early', 'later');

    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
    const newHandle = mockAdapter.lastHandle!;
    expect(await later).toBe(true);
    await vi.waitFor(() => expect(sentTexts(newHandle)).toEqual(['early', 'later']));
    // A turn is running, so the conversation can't be put to sleep under it.
    expect(sessionManager.getSession('test-gone-early')?.turnHandle).toBe(newHandle);

    await sessionManager.destroySession('test-gone-early');
  });

  it('does not resend prompts the agent already had once it reported in', async () => {
    await startResume('test-gone-init', 'kept-id');
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'kept-id', model: 'mock-model', tools: [] });
    await vi.waitFor(() => expect(sessionManager.getSession('test-gone-init')?.status).toBe('running'));
    await sessionManager.sendMessage('test-gone-init', 'answered');

    expect(sessionManager.getSession('test-gone-init')?.promptsBeforeInit).toBeNull();

    await sessionManager.destroySession('test-gone-init');
  });

  it('holds no prompts for a fresh conversation, which has nothing to lose', async () => {
    await startResume('test-gone-none');
    await sessionManager.sendMessage('test-gone-none', 'hi');

    expect(sessionManager.getSession('test-gone-none')?.promptsBeforeInit).toBeNull();

    await sessionManager.destroySession('test-gone-none');
  });

  it('tells the renderer when the new conversation fails to start', async () => {
    const win = await startResume('test-gone-fail', 'gone-id');
    mockAdapter.start = vi.fn(async () => { throw new Error('spawn failed'); });
    mockAdapter.control!.error(missing('gone-id'));

    await vi.waitFor(() => expect(win._send).toHaveBeenCalledWith(expect.any(String), 'test-gone-fail', 'error'));
    expect(sessionManager.getSession('test-gone-fail')?.status).toBe('error');

    await sessionManager.destroySession('test-gone-fail');
  });

  it('reports the error when the run was not a resume', async () => {
    const win = await resumeMissing('test-gone-fresh');

    await vi.waitFor(() => expect(sessionManager.getSession('test-gone-fresh')?.status).toBe('stopped'));
    expect(mockAdapter.startCallCount).toBe(1);
    expect(eventsOf(win)).toContainEqual(expect.objectContaining({ type: 'error' }));

    await sessionManager.destroySession('test-gone-fresh');
  });

  describe('rewind afterwards', () => {
    /** Turns one and two ran in a conversation whose transcript then went
     *  missing on a restart; three and four ran in the new one. */
    async function conversationAfterSwitch(id: string) {
      const win = makeMockWindow();
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });
      await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
      const turn = async (text: string, replyUuid?: string) => {
        await sessionManager.sendMessage(id, text);
        if (replyUuid) mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'reply', uuid: replyUuid });
        mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
        await new Promise((r) => setTimeout(r, 20));
      };
      mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'mock-model', tools: [] });
      await turn('one', 'old-1');
      await turn('two', 'old-2');

      // Restarted on the same transcript, which is gone by now.
      await sessionManager.stopQuery(id);
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(2));
      expect(mockAdapter.lastConfig?.resumeSessionId).toBe('mock-session-id');
      await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBe(mockAdapter.lastHandle));
      await new Promise((r) => setTimeout(r, 10));
      mockAdapter.control!.error(missing('mock-session-id'));
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(3));
      await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBe(mockAdapter.lastHandle));

      mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'mock-session-id', model: 'mock-model', tools: [] });
      await turn('three', 'new-1');
      await turn('four');

      const session = sessionManager.getSession(id)!;
      const uuidOf = (text: string) =>
        (session.eventHistory.find((e) => e.type === 'user_message' && e.text === text) as { uuid: string }).uuid;
      const rewind = async (text: string) => {
        await sessionManager.rewindFiles(id, uuidOf(text));
        await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(4));
      };
      return { session, rewind };
    }

    const markers = (events: AgentEvent[]) => events.filter((e) => e.type === 'status' && e.newConversation);

    it('forks inside the new conversation', async () => {
      const { rewind } = await conversationAfterSwitch('test-gone-rw-fork');
      await rewind('four');

      expect(mockAdapter.lastConfig?.resumeAtUuid).toBe('new-1');

      await sessionManager.destroySession('test-gone-rw-fork');
    });

    it('starts over, not forking into the lost conversation, from the new one\'s first message', async () => {
      const { session, rewind } = await conversationAfterSwitch('test-gone-rw-first');
      await rewind('three');

      expect(mockAdapter.lastConfig?.resumeAtUuid).toBeNull();
      expect(mockAdapter.lastConfig?.resumeSessionId).toBeNull();
      // The marker from the switch still bounds the kept turns.
      expect(markers(session.eventHistory)).toHaveLength(1);

      await sessionManager.destroySession('test-gone-rw-first');
    });

    it('starts over from a message in the lost conversation and marks where', async () => {
      const { session, rewind } = await conversationAfterSwitch('test-gone-rw-old');
      await rewind('two');

      expect(mockAdapter.lastConfig?.resumeAtUuid).toBeNull();
      expect(mockAdapter.lastConfig?.resumeSessionId).toBeNull();
      // The switch's marker went with the rewound turns; old-1 is still kept,
      // so a new marker stops a later rewind from forking at it.
      expect(markers(session.eventHistory)).toEqual([expect.objectContaining({ message: expect.stringContaining('starts afresh from here') })]);
      const markerAt = session.eventHistory.findIndex((e) => e.type === 'status' && e.newConversation);
      expect(markerAt).toBeGreaterThan(session.eventHistory.findIndex((e) => e.type === 'assistant_text' && e.uuid === 'old-1'));

      await sessionManager.destroySession('test-gone-rw-old');
    });
  });
});

describe('AgentSessionManager session controls', () => {
  const SETTINGS = {
    defaultSystemPromptAppend: null,
    toolAllowRules: [],
    toolDenyRules: [], workingDirectories: [],
    cavemanMode: 'off',
  };

  async function createWithHandle(id: string) {
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: id, model: 'mock-model', tools: [] });
    await new Promise((r) => setTimeout(r, 50));
    return sessionManager.getSession(id)!;
  }

  it('starts from descriptor defaults, overlaid with the adapter\'s saved defaults, and passes them to the adapter', async () => {
    settingsMock.getSettings.mockReturnValueOnce({ ...SETTINGS, adapterDefaults: { mock: { thinking: 'low' } } });

    await sessionManager.createSession({ id: 'ctl-defaults', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });

    const controls = await sessionManager.getControls('ctl-defaults');
    expect(controls.descriptors.map((d) => d.id)).toEqual(['permissionMode', 'thinking', 'speed']);
    expect(controls.values).toEqual({ thinking: 'low', speed: 'standard' });
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.controls).toEqual({ thinking: 'low', speed: 'standard' });

    await sessionManager.destroySession('ctl-defaults');
  });

  it('lays values chosen for this conversation over the saved defaults, ignoring ones not offered', async () => {
    settingsMock.getSettings.mockReturnValueOnce({ ...SETTINGS, adapterDefaults: { mock: { thinking: 'low' } } });

    await sessionManager.createSession({
      id: 'ctl-chosen', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      controls: { thinking: 'high', speed: 'warp' },
    });

    expect((await sessionManager.getControls('ctl-chosen')).values).toEqual({ thinking: 'high', speed: 'standard' });

    await sessionManager.destroySession('ctl-chosen');
  });

  it('keeps the saved default when the chosen value is not offered', async () => {
    settingsMock.getSettings.mockReturnValueOnce({ ...SETTINGS, adapterDefaults: { mock: { thinking: 'low' } } });

    await sessionManager.createSession({
      id: 'ctl-chosen-bad', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
      controls: { thinking: 'max' },
    });

    expect((await sessionManager.getControls('ctl-chosen-bad')).values.thinking).toBe('low');

    await sessionManager.destroySession('ctl-chosen-bad');
  });

  it('ignores saved defaults the adapter does not offer, and other adapters\' defaults', async () => {
    settingsMock.getSettings.mockReturnValueOnce({ ...SETTINGS, adapterDefaults: { mock: { thinking: 'adaptive', bogus: 'x' }, other: { thinking: 'low' } } });

    await sessionManager.createSession({ id: 'ctl-unknown-default', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });

    expect((await sessionManager.getControls('ctl-unknown-default')).values.thinking).toBe('high');

    await sessionManager.destroySession('ctl-unknown-default');
  });

  it('starts in the agent\'s saved default mode, passes it to the adapter, and tells the renderer', async () => {
    settingsMock.getSettings.mockReturnValueOnce({ ...SETTINGS, adapterDefaults: { mock: { permissionMode: 'acceptEdits' }, other: { permissionMode: 'plan' } } });
    const win = makeMockWindow();

    await sessionManager.createSession({ id: 'ctl-mode-default', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock' });

    expect(sessionManager.getSession('ctl-mode-default')?.permissionMode).toBe('acceptEdits');
    // Kept out of the other control values: the mode has its own field.
    expect((await sessionManager.getControls('ctl-mode-default')).values).not.toHaveProperty('permissionMode');
    const sync = { type: 'mode_sync', mode: 'acceptEdits', source: 'session' };
    expect(sessionManager.getEventHistory('ctl-mode-default')).toContainEqual(sync);
    expect(win.webContents.send).toHaveBeenCalledWith(`${IPC.AGENT_EVENT}:ctl-mode-default`, sync, sessionManager.getEventHistory('ctl-mode-default').findIndex((e) => e.type === 'mode_sync'));
    await vi.waitFor(() => expect(mockAdapter.lastConfig).not.toBeNull());
    expect(mockAdapter.lastConfig?.permissionMode).toBe('acceptEdits');

    await sessionManager.destroySession('ctl-mode-default');
  });

  it("starts in the project's own mode for the agent, over the agent's default", async () => {
    settingsMock.getSettings.mockReturnValueOnce({
      ...SETTINGS,
      adapterDefaults: { mock: { permissionMode: 'acceptEdits' } },
      projectSettings: { '/repo': { permissionModes: { mock: 'plan' } } },
    });

    await sessionManager.createSession({ id: 'ctl-mode-project', branch: 'main', cwd: '/wt', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    expect(sessionManager.getSession('ctl-mode-project')?.permissionMode).toBe('plan');

    await sessionManager.destroySession('ctl-mode-project');
  });

  it('starts in the default mode when none is saved, and tells the renderer', async () => {
    settingsMock.getSettings.mockReturnValueOnce({ ...SETTINGS, adapterDefaults: {} });

    await sessionManager.createSession({ id: 'ctl-mode-unset', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });

    expect(sessionManager.getSession('ctl-mode-unset')?.permissionMode).toBe('default');
    expect(sessionManager.getEventHistory('ctl-mode-unset')).toContainEqual({ type: 'mode_sync', mode: 'default', source: 'session' });

    await sessionManager.destroySession('ctl-mode-unset');
  });

  it('falls a saved mode the model does not offer back to the adapter default', async () => {
    // mock-lite has no native auto mode (like Claude's Haiku).
    settingsMock.getSettings.mockReturnValueOnce({ ...SETTINGS, adapterDefaults: { mock: { permissionMode: 'auto' } } });

    await sessionManager.createSession({ id: 'ctl-mode-fallback', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', model: 'mock-lite' });

    expect(sessionManager.getSession('ctl-mode-fallback')?.permissionMode).toBe('default');
    expect(sessionManager.getEventHistory('ctl-mode-fallback')).toContainEqual({ type: 'mode_sync', mode: 'default', source: 'session' });

    await sessionManager.destroySession('ctl-mode-fallback');
  });

  it('ignores a saved mode no adapter offers, such as the removed Bypass Permissions', async () => {
    settingsMock.getSettings.mockReturnValueOnce({ ...SETTINGS, adapterDefaults: { mock: { permissionMode: 'bypassPermissions' } } });

    await sessionManager.createSession({ id: 'ctl-mode-bypass', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });

    expect(sessionManager.getSession('ctl-mode-bypass')?.permissionMode).toBe('default');

    await sessionManager.destroySession('ctl-mode-bypass');
  });

  it('emits controls_sync once the query reports system_init', async () => {
    await createWithHandle('ctl-init');

    const history = sessionManager.getEventHistory('ctl-init');
    const sync = history.find((e) => e.type === 'controls_sync');
    expect(sync?.descriptors.map((d) => d.id)).toEqual(['permissionMode', 'thinking', 'speed']);
    expect(sync?.values).toEqual({ thinking: 'high', speed: 'standard' });

    await sessionManager.destroySession('ctl-init');
  });

  it('setControl records the value, forwards it to the live handle, and emits controls_sync', async () => {
    const session = await createWithHandle('ctl-set');

    await sessionManager.setControl('ctl-set', 'thinking', 'low');

    expect(session.controls.thinking).toBe('low');
    expect(session.queryHandle?.setControl).toHaveBeenCalledWith('thinking', 'low');
    const syncs = sessionManager.getEventHistory('ctl-set').filter((e) => e.type === 'controls_sync');
    expect(syncs.at(-1)?.values.thinking).toBe('low');

    await sessionManager.destroySession('ctl-set');
  });

  it('records controls the agent changed by itself, without sending them back or logging the event', async () => {
    const session = await createWithHandle('ctl-agent');

    mockAdapter.control!.emitEvent({ type: 'agent_controls', values: { thinking: 'off', speed: 'warp', permissionMode: 'plan' } });

    await vi.waitFor(() => expect(session.controls.thinking).toBe('off'));
    // Values the descriptors don't offer, and the permission mode, are ignored.
    expect(session.controls.speed).toBe('standard');
    expect(session.permissionMode).toBe('default');
    expect(session.queryHandle?.setControl).not.toHaveBeenCalled();
    const history = sessionManager.getEventHistory('ctl-agent');
    expect(history.some((e) => e.type === 'agent_controls')).toBe(false);
    const syncs = history.filter((e) => e.type === 'controls_sync');
    expect(syncs.at(-1)?.values.thinking).toBe('off');

    await sessionManager.destroySession('ctl-agent');
  });

  it('records and saves the model the agent says it is on, and tells the window', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    const session = await createWithHandle('ctl-agent-model');
    session.model = 'mock-model';

    mockAdapter.control!.emitEvent({ type: 'agent_model', model: 'mock-lite' });

    await vi.waitFor(() => expect(session.model).toBe('mock-lite'));
    expect(worktreeManager.saveModel).toHaveBeenCalledWith('ctl-agent-model', 'mock-lite');
    expect(session.queryHandle?.setModel).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(sessionManager.getEventHistory('ctl-agent-model').filter((e) => e.type === 'controls_sync').at(-1)?.model).toBe('mock-lite'));
    expect(sessionManager.getEventHistory('ctl-agent-model').some((e) => e.type === 'agent_model')).toBe(false);

    await sessionManager.destroySession('ctl-agent-model');
  });

  it('gives the agent what was picked while it was being started, and nothing else', async () => {
    let openGate!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
    await sessionManager.createSession({ id: 'ctl-picked', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));

    await sessionManager.setModel('ctl-picked', 'mock-lite');
    await sessionManager.setMode('ctl-picked', 'plan');
    await sessionManager.setControl('ctl-picked', 'thinking', 'low');
    openGate();
    await vi.waitFor(() => expect(sessionManager.getSession('ctl-picked')?.queryHandle).toBeTruthy());

    const handle = mockAdapter.lastHandle!;
    expect(vi.mocked(handle.setModel!).mock.calls).toEqual([['mock-lite']]);
    expect(vi.mocked(handle.setPermissionMode!).mock.calls).toEqual([['plan']]);
    expect(vi.mocked(handle.setControl!).mock.calls).toEqual([['thinking', 'low']]);
    await sessionManager.destroySession('ctl-picked');
  });

  it('setControl records the value without a live handle so the next query start picks it up', async () => {
    await sessionManager.createSession({ id: 'ctl-idle', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    const session = sessionManager.getSession('ctl-idle')!;
    session.queryHandle = null;

    await sessionManager.setControl('ctl-idle', 'speed', 'fast');

    expect(session.controls.speed).toBe('fast');

    await sessionManager.destroySession('ctl-idle');
  });

  it('setControl rejects unknown controls, values the model does not offer, and permissionMode', async () => {
    await createWithHandle('ctl-reject');

    await expect(sessionManager.setControl('ctl-reject', 'nope', 'x')).rejects.toThrow(/Unknown control/);
    await expect(sessionManager.setControl('ctl-reject', 'thinking', 'adaptive')).rejects.toThrow(/not a valid Thinking option/);
    await expect(sessionManager.setControl('ctl-reject', 'permissionMode', 'plan')).rejects.toThrow(/setMode/);

    await sessionManager.destroySession('ctl-reject');
  });

  it('setModel drops values the new model no longer offers and re-emits controls_sync', async () => {
    const session = await createWithHandle('ctl-model');
    await sessionManager.setControl('ctl-model', 'speed', 'fast');
    expect(session.controls.speed).toBe('fast');

    await sessionManager.setModel('ctl-model', 'mock-lite');

    const controls = await sessionManager.getControls('ctl-model');
    expect(controls.descriptors.map((d) => d.id)).toEqual(['permissionMode', 'thinking']);
    expect(controls.values).toEqual({ thinking: 'high' });
    expect(session.controls).toEqual({ thinking: 'high' });
    const syncs = sessionManager.getEventHistory('ctl-model').filter((e) => e.type === 'controls_sync');
    expect(syncs.at(-1)?.values).toEqual({ thinking: 'high' });

    await sessionManager.destroySession('ctl-model');
  });

  it('setModel falls the permission mode back to the default when the new model does not offer it', async () => {
    const session = await createWithHandle('ctl-mode-model');
    await sessionManager.setMode('ctl-mode-model', 'auto');
    expect(session.permissionMode).toBe('auto');
    expect(session.queryHandle!.setPermissionMode).toHaveBeenLastCalledWith('auto');

    await sessionManager.setModel('ctl-mode-model', 'mock-lite');

    expect(session.permissionMode).toBe('default');
    expect(session.queryHandle!.setPermissionMode).toHaveBeenLastCalledWith('default');
    const syncs = sessionManager.getEventHistory('ctl-mode-model').filter((e) => e.type === 'mode_sync');
    expect(syncs.at(-1)).toEqual({ type: 'mode_sync', mode: 'default', source: 'session' });

    // A mode the new model still offers is left alone.
    await sessionManager.setMode('ctl-mode-model', 'readSafe');
    await sessionManager.setModel('ctl-mode-model', 'mock-model');
    expect(session.permissionMode).toBe('readSafe');

    await sessionManager.destroySession('ctl-mode-model');
  });

  it('setModel pushes control values reset for the new model to the live query', async () => {
    const session = await createWithHandle('ctl-push');
    await sessionManager.setControl('ctl-push', 'speed', 'fast');
    await sessionManager.setControl('ctl-push', 'thinking', 'low');
    const setControl = session.queryHandle!.setControl as ReturnType<typeof vi.fn>;
    setControl.mockClear();

    // Back to the full model: 'speed' reappears at its default, 'thinking' is unchanged.
    await sessionManager.setModel('ctl-push', 'mock-lite');
    await sessionManager.setModel('ctl-push', 'mock-model');

    expect(session.controls).toEqual({ thinking: 'low', speed: 'standard' });
    expect(setControl).toHaveBeenCalledWith('speed', 'standard');
    expect(setControl).not.toHaveBeenCalledWith('thinking', expect.anything());

    await sessionManager.destroySession('ctl-push');
  });

  it('getUsage returns the live handle usage, and null without a handle or when it throws', async () => {
    const session = await createWithHandle('ctl-usage');

    await expect(sessionManager.getUsage('ctl-usage')).resolves.toMatchObject({ available: true, plan: 'max' });

    (session.queryHandle!.getUsage as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('sdk changed'));
    await expect(sessionManager.getUsage('ctl-usage')).resolves.toBeNull();

    session.queryHandle = null;
    await expect(sessionManager.getUsage('ctl-usage')).resolves.toBeNull();
    await expect(sessionManager.getUsage('never-created')).resolves.toBeNull();

    await sessionManager.destroySession('ctl-usage');
  });

  it('getControls for an unknown session falls back to the default adapter descriptors', async () => {
    const controls = await sessionManager.getControls('never-created');
    expect(controls.descriptors.map((d) => d.id)).toEqual(['permissionMode', 'thinking', 'speed']);
    expect(controls.values).toEqual({});
  });

  it('getControls for a conversation that is not running uses its recorded agent and model', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    const other = { ...new MockAdapter(), id: 'other' } as unknown as AgentAdapter;
    other.getControls = vi.fn(() => [{ id: 'acp:mode', label: 'Agent mode', default: 'build', options: [{ value: 'build', label: 'build' }] }]);
    extraAdapters.other = other;
    vi.mocked(worktreeManager.getAgentAndModel).mockResolvedValueOnce({ adapterType: 'other', model: 'other-model' });

    const controls = await sessionManager.getControls('asleep');
    expect(controls.descriptors.map((d) => d.id)).toEqual(['acp:mode']);
    expect(other.getControls).toHaveBeenCalledWith('other-model');
    expect(controls.values).toEqual({});
  });
});

describe('AgentSessionManager.switchAgent', () => {
  function otherAgent(): MockAdapter {
    const other = new MockAdapter();
    Object.defineProperty(other, 'id', { value: 'other' });
    Object.defineProperty(other, 'displayName', { value: 'Other Agent' });
    extraAdapters.other = other;
    return other;
  }

  /** Give a stopped thread `events` as its log, until the returned call. */
  function logOf(id: string, events: AgentEvent[]): () => void {
    const log = events.map((e) => JSON.stringify(e)).join('\n');
    const isLog = (p: unknown) => String(p).endsWith(`${id}.jsonl`);
    const none = () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
    vi.mocked(fs.statSync).mockImplementation(((p: fs.PathLike) => (isLog(p) ? { mtimeMs: 1, size: log.length } : none())) as typeof fs.statSync);
    vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathOrFileDescriptor) => (isLog(p) ? log : none()));
    return () => {
      vi.mocked(fs.statSync).mockImplementation(none);
      vi.mocked(fs.readFileSync).mockImplementation(none);
    };
  }

  it("builds the linked projects' prompt again for the new agent, which may not load their CLAUDE.md itself", async () => {
    const other = otherAgent();
    Object.defineProperty(other, 'capabilities', { value: { ...other.capabilities, additionalDirectoryInstructions: false } });
    Object.defineProperty(mockAdapter, 'capabilities', { value: { ...mockAdapter.capabilities, additionalDirectoryInstructions: true }, configurable: true });
    const fsMod = await import('node:fs');
    // linked-projects.ts reads the default export's.
    const exists = vi.mocked(fsMod.default.existsSync).mockImplementation((p) => String(p).endsWith('CLAUDE.md'));
    try {
      await sessionManager.createSession({
        id: 'sw-linked', branch: 'main', cwd: '/wt/sw-linked', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
        linked: [{ repoPath: '/code/b', path: '/wt/b1', branch: 'main' }],
      });
      await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
      const session = sessionManager.getSession('sw-linked')!;
      // Claude-like: loads B's CLAUDE.md itself, so isn't told to read it.
      expect(session.appendSystemPrompt).not.toContain('CLAUDE.md');

      await sessionManager.switchAgent('sw-linked', 'other', { transcript: false });
      await vi.waitFor(() => expect(other.control).not.toBeNull());

      expect(session.appendSystemPrompt).toContain(`read ${path.join('/wt/b1', 'CLAUDE.md')}`);
      await sessionManager.destroySession('sw-linked');
    } finally {
      exists.mockImplementation(() => false);
      Object.defineProperty(mockAdapter, 'capabilities', { value: { ...mockAdapter.capabilities, additionalDirectoryInstructions: undefined }, configurable: true });
    }
  });

  it("ends the stopped turn when the old agent never reports its result, so the new one isn't shown working", async () => {
    otherAgent();
    const window = makeMockWindow();
    await sessionManager.createSession({ id: 'sw-no-result', branch: 'main', cwd: '/repo', repoPath: '/repo', window, adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession('sw-no-result')?.queryHandle).toBeTruthy());
    await sessionManager.sendMessage('sw-no-result', 'run the tests');

    // The mock's interrupt stops it without a result.
    await sessionManager.switchAgent('sw-no-result', 'other', { transcript: false });

    const ends = (events: (AgentEvent | undefined)[]) => events.flatMap((e) => (e && ['result', 'process_exit', 'agent_changed'].includes(e.type) ? [e.type] : []));
    const got = (window._send.mock.calls as unknown[][]).map((c) => c[1] as AgentEvent | undefined);
    expect(ends(got)).toEqual(['process_exit', 'agent_changed']);
    expect(ends(sessionManager.getSession('sw-no-result')!.eventHistory)).toEqual(['process_exit', 'agent_changed']);
    await sessionManager.destroySession('sw-no-result');
  });

  it('saves what still waits to be saved to memory once the switch is in the history', async () => {
    const { saveAfterSwitch, cancelAutoSave } = await import('./memory-autosave.js');
    otherAgent();
    await sessionManager.createSession({ id: 'sw-save', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession('sw-save')?.queryHandle).toBeTruthy());
    let atSave: string[] = [];
    vi.mocked(saveAfterSwitch).mockImplementationOnce(({ sessionId, adapterType }) => { atSave = [sessionId, adapterType!, ...sessionManager.getEventHistory(sessionId).map((e) => e.type)]; });
    await sessionManager.switchAgent('sw-save', 'other', { transcript: false });
    expect(atSave.slice(0, 2)).toEqual(['sw-save', 'mock']);
    expect(atSave).toContain('agent_changed');
    expect(cancelAutoSave).not.toHaveBeenCalledWith('sw-save');
    await sessionManager.destroySession('sw-save');
  });

  it('keeps the mode with the new agent, but for an Auto its new threads would not start in', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    otherAgent();
    await sessionManager.createSession({ id: 'sw-mode', branch: 'main', cwd: '/wt/sw-mode', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', permissionMode: 'plan' });
    const session = sessionManager.getSession('sw-mode')!;
    await sessionManager.switchAgent('sw-mode', 'other', { transcript: false });
    expect(session.permissionMode).toBe('plan');
    await sessionManager.setMode('sw-mode', 'auto');
    await sessionManager.switchAgent('sw-mode', 'mock', { transcript: false });
    expect(session.permissionMode).toBe('default');
    expect(worktreeManager.savePermissionMode).toHaveBeenLastCalledWith('sw-mode', 'default');
    await sessionManager.destroySession('sw-mode');
  });

  it('hands the conversation to the new agent, which gets a short transcript with the next message only', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    const other = otherAgent();
    await sessionManager.createSession({ id: 'sw-1', branch: 'main', cwd: '/wt/sw-1', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'old-session', model: 'mock-model', tools: [] });
    await vi.waitFor(() => expect(sessionManager.getSession('sw-1')?.providerSessionId).toBeTruthy());
    await sessionManager.sendMessage('sw-1', 'Add a README');
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'Added it.', uuid: 'a1' });
    await new Promise((r) => setTimeout(r, 20));
    const session = sessionManager.getSession('sw-1')!;
    session.alwaysAllowedTools.add('Bash');

    await sessionManager.switchAgent('sw-1', 'other', { transcript: true });
    await vi.waitFor(() => expect(other.control).not.toBeNull());

    expect(session.adapter).toBe(other);
    expect(session.agentType).toBe('other');
    expect(session.providerSessionId).toBeNull();
    expect(session.alwaysAllowedTools.size).toBe(0);
    expect(worktreeManager.saveAdapterType).toHaveBeenCalledWith('sw-1', 'other');
    expect(worktreeManager.saveProviderSessionId).toHaveBeenCalledWith('sw-1', '');
    expect(worktreeManager.writeAgentSettings).toHaveBeenCalledWith('/wt/sw-1', '/repo', 'other');
    const history = sessionManager.getEventHistory('sw-1');
    expect(history.find((e) => e.type === 'agent_changed')).toMatchObject({ from: 'mock', to: 'other', fromName: 'Mock Agent', toName: 'Other Agent', transcript: true });
    expect(history.some((e) => e.type === 'status' && e.newConversation)).toBe(true);
    // The new agent starts afresh, not on the old agent's session.
    expect(other.lastConfig?.resumeSessionId ?? null).toBeNull();

    await sessionManager.sendMessage('sw-1', 'carry on');
    await sessionManager.sendMessage('sw-1', 'and then');
    const sent = vi.mocked(other.handles.at(-1)!.sendMessage).mock.calls.map(([m]) => m.text);
    expect(sent[0]).toMatch(/^Note from Grove Bench[\s\S]*User: Add a README[\s\S]*Mock Agent: Added it\.[\s\S]*\ncarry on$/);
    expect(sent[1]).toBe('and then');
    // The thread shows only what the user typed.
    expect(sessionManager.getEventHistory('sw-1').filter((e) => e.type === 'user_message').map((e) => (e as { text: string }).text))
      .toEqual(['Add a README', 'carry on', 'and then']);

    await sessionManager.destroySession('sw-1');
  });

  it('sends nothing of the conversation when the user said no', async () => {
    const other = otherAgent();
    await sessionManager.createSession({ id: 'sw-2', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    await sessionManager.sendMessage('sw-2', 'secret plan');

    await sessionManager.switchAgent('sw-2', 'other', { transcript: false });
    await vi.waitFor(() => expect(other.control).not.toBeNull());
    await sessionManager.sendMessage('sw-2', 'hello');

    expect(vi.mocked(other.handles.at(-1)!.sendMessage).mock.calls.map(([m]) => m.text)).toEqual(['hello']);
    await sessionManager.destroySession('sw-2');
  });

  it("doesn't give the new agent a model picked for the old one, which took it only as it went", async () => {
    const other = otherAgent();
    await sessionManager.createSession({ id: 'sw-model', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(sessionManager.getSession('sw-model')?.queryHandle).toBeTruthy());
    let take!: () => void;
    vi.mocked(mockAdapter.lastHandle!.setModel!).mockReturnValueOnce(new Promise<void>((r) => { take = r; }));
    const picked = sessionManager.setModel('sw-model', 'mock-lite');

    await sessionManager.switchAgent('sw-model', 'other', { transcript: false });
    await vi.waitFor(() => expect(other.control).not.toBeNull());
    const { model } = sessionManager.getSession('sw-model')!;
    take();
    await picked;

    expect(model).not.toBe('mock-lite');
    expect(sessionManager.getSession('sw-model')!.model).toBe(model);
    await sessionManager.destroySession('sw-model');
  });

  it('still marks what was kept from the agent after a /clear, for the title and goal that outlive it', async () => {
    const other = otherAgent();
    await sessionManager.createSession({ id: 'sw-clear', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    await sessionManager.sendMessage('sw-clear', 'secret plan');
    await sessionManager.switchAgent('sw-clear', 'other', { transcript: false });
    await vi.waitFor(() => expect(other.control).not.toBeNull());

    sessionManager.clearEventHistory('sw-clear');

    expect(sessionManager.getEventHistory('sw-clear')).toEqual([expect.objectContaining({ type: 'agent_changed', to: 'other', transcript: false })]);
    await sessionManager.destroySession('sw-clear');
  });

  it('marks it after a /clear of a stopped thread too', async () => {
    // json-file.ts writes with the default export.
    const write = vi.mocked((await import('node:fs')).default.writeFileSync);
    const id = 'sw-clear-stopped';
    const change = { type: 'agent_changed', from: 'mock', to: 'other', fromName: 'Mock Agent', toName: 'Other Agent', transcript: false } as const;
    const forget = logOf(id, [{ type: 'user_message', text: 'secret plan' }, change, { type: 'user_message', text: 'go on' }]);
    write.mockClear();
    try {
      sessionManager.clearEventHistory(id);
      const written = write.mock.calls.filter(([p]) => String(p).includes(id)).map(([, text]) => (text as string).trim());
      expect(written).toEqual([JSON.stringify(change)]);
    } finally {
      forget();
    }
  });

  it("doesn't take the old agent's report for the new one's as the thread is opened again", async () => {
    const id = 'sw-info-log';
    otherAgent();
    const forget = logOf(id, [
      { type: 'system_init', sessionId: 'p', model: 'm', tools: [], slashCommands: ['old-one'] },
      { type: 'agent_changed', from: 'mock', to: 'other', fromName: 'Mock Agent', toName: 'Other Agent', transcript: true },
    ]);
    try {
      expect(sessionManager.getSystemInfo(id)).toBeNull();
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'other' });
      expect(sessionManager.getSystemInfo(id)).toBeNull();
    } finally {
      forget();
      await sessionManager.destroySession(id);
    }
  });

  it('keeps the transcript for the message after a slash command', async () => {
    const other = otherAgent();
    await sessionManager.createSession({ id: 'sw-4', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    await sessionManager.sendMessage('sw-4', 'first');

    await sessionManager.switchAgent('sw-4', 'other', { transcript: true });
    await vi.waitFor(() => expect(other.control).not.toBeNull());
    await sessionManager.sendMessage('sw-4', '/compact');
    await sessionManager.sendMessage('sw-4', 'go on');

    const sent = vi.mocked(other.handles.at(-1)!.sendMessage).mock.calls.map(([m]) => m.text);
    expect(sent[0]).toBe('/compact');
    expect(sent[1]).toMatch(/^Note from Grove Bench[\s\S]*\ngo on$/);
    await sessionManager.destroySession('sw-4');
  });

  it("doesn't say that work stopped with the old agent when it had ended by itself", async () => {
    const id = 'sw-tasks-ended';
    const other = otherAgent();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    await sessionManager.sendMessage(id, 'go');
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [
      { taskId: 't1', taskType: 'local_agent', description: 'Look for callers' },
      { taskId: 't2', taskType: 'local_bash', description: 'npm start' },
    ] });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.liveBackgroundTasks).toHaveLength(2));
    const notes = () => sessionManager.getEventHistory(id).flatMap((e) => (e.type === 'task_notification' ? [`${e.taskId} ${e.taskStatus}`] : []));
    // One finishes while the switch stops the turn.
    const { control, lastHandle } = mockAdapter;
    vi.mocked(lastHandle!.interrupt!).mockImplementationOnce(async () => {
      control!.emitEvent({ type: 'task_notification', taskId: 't1', taskStatus: 'completed', summary: 'Found 3', outputFile: '' });
      control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
      await vi.waitFor(() => expect(notes()).toHaveLength(1));
    });

    await sessionManager.switchAgent(id, 'other', { transcript: false });
    await vi.waitFor(() => expect(other.lastHandle).toBeTruthy());
    expect(notes()).toEqual(['t1 completed', 't2 stopped']);
    await sessionManager.destroySession(id);
  });

  it('says which background work stopped with the old agent', async () => {
    const id = 'sw-tasks';
    const other = otherAgent();
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    mockAdapter.control!.emitEvent({ type: 'background_tasks_changed', tasks: [
      { taskId: 't1', taskType: 'local_agent', description: 'Look for callers' },
      { taskId: 't2', taskType: 'local_bash', description: 'npm start' },
      { taskId: 't3', taskType: 'local_bash', description: 'watching', observerOwned: true },
    ] });
    await vi.waitFor(() => expect(sessionManager.isWorking(id)).toBe(true));

    await sessionManager.switchAgent(id, 'other', { transcript: false });
    await vi.waitFor(() => expect(other.lastHandle).toBeTruthy());

    const history = sessionManager.getEventHistory(id);
    const stopped = history.flatMap((e, i) => (e.type === 'task_notification' ? [{ i, status: e.taskStatus, what: e.summary }] : []));
    expect(stopped).toEqual([
      { i: expect.any(Number), status: 'stopped', what: 'Look for callers' },
      { i: expect.any(Number), status: 'stopped', what: 'npm start' },
    ]);
    expect(stopped[1].i).toBeLessThan(history.findIndex((e) => e.type === 'agent_changed'));
    await sessionManager.destroySession(id);
  });

  describe('until the agent has the transcript', () => {
    const NOTE = /^Note from Grove Bench[\s\S]*User: Add a README[\s\S]*\n/;
    const eventCount = (id: string) => sessionManager.getEventHistory(id).length;
    const texts = (other: MockAdapter) => other.handles.flatMap((h) => vi.mocked(h.sendMessage).mock.calls.map(([m]) => m.text));
    /** A thread just switched to Other Agent with the transcript. */
    async function switched(id: string) {
      const other = otherAgent();
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
      await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
      await sessionManager.sendMessage(id, 'Add a README');
      await sessionManager.switchAgent(id, 'other', { transcript: true });
      await vi.waitFor(() => {
        expect(other.lastHandle).toBeTruthy();
        expect(sessionManager.getSession(id)?.queryHandle).toBe(other.lastHandle);
      });
      const says = async (event: AdapterEvent) => {
        const before = eventCount(id);
        other.control!.emitEvent(event);
        await vi.waitFor(() => expect(eventCount(id)).toBeGreaterThan(before));
      };
      return { other, says, send: (text: string) => sessionManager.sendMessage(id, text) };
    }
    const reply: AdapterEvent = { type: 'assistant_text', text: 'Reading it.', uuid: 'o1' };
    const result = (more = {}): AdapterEvent => ({ type: 'result', subtype: 'success', isError: false, ...more });

    it('sends it again after a turn that failed, and not after one that kept it', async () => {
      const { other, says, send } = await switched('sw-due-failed');
      await send('carry on');
      await says(result({ subtype: 'error', isError: true, errors: ['overloaded'] }));
      await send('try again');
      await says(reply);
      await says(result());
      await send('and then');

      const sent = texts(other);
      expect(sent[0]).toMatch(NOTE);
      expect(sent[1]).toMatch(NOTE);
      expect(sent[1]).toMatch(/\ntry again$/);
      expect(sent[2]).toBe('and then');
      await sessionManager.destroySession('sw-due-failed');
    });

    it('sends it again when the agent may have forgotten a prompt it had begun to answer', async () => {
      const { other, says, send } = await switched('sw-due-dropped');
      await send('carry on');
      await says(reply);
      await says(result({ promptDropped: true }));
      await send('go on');
      expect(texts(other)[1]).toMatch(NOTE);
      await sessionManager.destroySession('sw-due-dropped');
    });

    it('keeps it once an agent that remembers was stopped as it answered', async () => {
      const { other, says, send } = await switched('sw-due-kept');
      await send('carry on');
      await says(reply);
      await says(result({ subtype: 'error', isError: true }));
      await send('go on');
      expect(texts(other)[1]).toBe('go on');
      await sessionManager.destroySession('sw-due-kept');
    });

    it('sends it again when the agent ended before the turn did', async () => {
      const { other, says, send } = await switched('sw-due-ended');
      await send('carry on');
      await says(reply);
      const starts = other.startCallCount;
      await sessionManager.stopQuery('sw-due-ended');
      await vi.waitFor(() => expect(other.startCallCount).toBe(starts + 1));
      await send('go on');
      expect(texts(other)[1]).toMatch(NOTE);
      await sessionManager.destroySession('sw-due-ended');
    });

    it('goes on without it once the agent has turned it down twice, and says so', async () => {
      const id = 'sw-due-refused';
      const { other, says, send } = await switched(id);
      const refused = () => result({ subtype: 'error', isError: true, promptDropped: true, promptRefused: true });
      const said = () => sessionManager.getEventHistory(id).flatMap((e) => (e.type === 'status' && e.message.includes('turned down') ? [e.message] : []));
      await send('/review');
      await says(refused()); // a command, which had no transcript
      await send('one');
      await says(result({ subtype: 'error', isError: true, promptDropped: true })); // a connection that failed
      await send('two');
      await says(refused());
      await send('three');
      expect(said()).toEqual([]);
      await says(refused());
      await vi.waitFor(() => expect(said()).toEqual([expect.stringContaining('switch to another agent and back')]));
      await send('four');

      const sent = texts(other);
      expect(sent.slice(1, 4).every((t) => NOTE.test(t))).toBe(true);
      expect(sent[4]).toBe('four');

      // Another switch and back sends it again.
      await sessionManager.switchAgent(id, 'mock', { transcript: false });
      await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBe(mockAdapter.lastHandle));
      await sessionManager.switchAgent(id, 'other', { transcript: true });
      await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBe(other.lastHandle));
      await send('five');
      expect(texts(other).at(-1)).toMatch(NOTE);
      await sessionManager.destroySession(id);
    });

    it('queues a steer while it is due, but for in the turn that carries it', async () => {
      const id = 'sw-due-steer';
      const { other, says, send } = await switched(id);
      (other.capabilities as Record<string, boolean>).steering = true;
      const steer = () => sessionManager.steerMessage(id, 'use date-fns', crypto.randomUUID());
      await send('/review');
      expect(steer()).toBe('not-running');
      // The message with it waits behind the command's turn.
      await send('carry on');
      expect(steer()).toBe('not-running');
      await says(result());
      other.control!.emitEvent({ type: 'turn_started' });
      await vi.waitFor(() => expect(sessionManager.turnState(id).midTurn).toBe(true));
      expect(steer()).toBe('steered');
      await says(reply);
      await says(result());
      await send('go on');
      expect(steer()).toBe('steered');
      await sessionManager.destroySession(id);
    });

    it("doesn't count a turn the user stopped as turned down", async () => {
      const id = 'sw-due-stopped';
      const { other, says, send } = await switched(id);
      for (const text of ['one', 'two']) {
        await send(text);
        await sessionManager.interruptQuery(id);
        await says(result({ isError: true, promptDropped: true, promptRefused: true }));
      }
      await send('three');
      expect(texts(other).at(-1)).toMatch(NOTE);
      await sessionManager.destroySession(id);
    });

    it('sends it after a command the agent answered, and with text that only looks like one', async () => {
      const { other, says, send } = await switched('sw-due-command');
      await says({ type: 'system_init', sessionId: 'p', model: 'm', tools: [], slashCommands: ['review'] });
      await send('/review');
      await says(reply);
      await says(result());
      await send('/api/deploy is broken');
      const sent = texts(other);
      expect(sent[0]).toBe('/review');
      expect(sent[1]).toMatch(NOTE);
      expect(sent[1]).toMatch(/\n\/api\/deploy is broken$/);
      await sessionManager.destroySession('sw-due-command');
    });

    it("doesn't take the old agent's commands for the new one's", async () => {
      const id = 'sw-due-commands';
      const other = otherAgent();
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
      await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
      mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'p', model: 'm', tools: [], slashCommands: ['old-one'] });
      await vi.waitFor(() => expect(sessionManager.getSystemInfo(id)?.slashCommands).toEqual(['old-one']));
      await sessionManager.switchAgent(id, 'other', { transcript: true });
      await vi.waitFor(() => expect(other.lastHandle).toBeTruthy());
      expect(sessionManager.getSystemInfo(id)?.slashCommands).toEqual([]);
      await sessionManager.destroySession(id);
    });

    it("doesn't count the end of a turn that was running before it", async () => {
      const { other, says, send } = await switched('sw-due-behind');
      await send('/compact');
      await send('carry on');
      await says(result());
      const starts = other.startCallCount;
      await sessionManager.stopQuery('sw-due-behind');
      await vi.waitFor(() => expect(other.startCallCount).toBe(starts + 1));
      await send('go on');
      const sent = texts(other);
      expect(sent[1]).toMatch(NOTE);
      expect(sent[2]).toMatch(NOTE);
      await sessionManager.destroySession('sw-due-behind');
    });

    it('goes with a message the user had sent when they switched', async () => {
      const id = 'sw-due-sending';
      const other = otherAgent();
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
      await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
      await sessionManager.sendMessage(id, 'Add a README');
      const session = sessionManager.getSession(id)!;
      let release!: (ok: boolean) => void;
      vi.spyOn(session.checkpoints, 'capture').mockImplementationOnce(() => new Promise((r) => { release = r; }));
      const sending = sessionManager.sendMessage(id, 'carry on');
      await vi.waitFor(() => expect(release).toBeTruthy());
      await sessionManager.switchAgent(id, 'other', { transcript: true });
      release(true);
      expect(await sending).toBe(true);

      const [sent] = texts(other);
      expect(sent).toMatch(NOTE);
      expect(sent.match(/carry on/g)).toHaveLength(1);
      await sessionManager.destroySession(id);
    });
  });

  it('leaves the thread alone when the new agent isn\'t installed or signed in', async () => {
    const other = otherAgent();
    await sessionManager.createSession({ id: 'sw-5', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    const session = sessionManager.getSession('sw-5')!;

    other.checkPrerequisites = async () => ({ available: false, installRequired: true });
    await expect(sessionManager.switchAgent('sw-5', 'other', { transcript: true })).rejects.toThrow(/isn't installed/);
    other.checkPrerequisites = async () => ({ available: true, authenticated: false });
    await expect(sessionManager.switchAgent('sw-5', 'other', { transcript: true })).rejects.toThrow(/isn't signed in/);

    expect(session.adapter).toBe(mockAdapter);
    expect(sessionManager.getEventHistory('sw-5').some((e) => e.type === 'agent_changed')).toBe(false);
    await sessionManager.destroySession('sw-5');
  });

  it('keeps the switch marker when a rewind goes back past it', async () => {
    const other = otherAgent();
    await sessionManager.createSession({ id: 'sw-6', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
    await sessionManager.sendMessage('sw-6', 'before the switch');
    const session = sessionManager.getSession('sw-6')!;
    const uuid = (session.eventHistory.find((e) => e.type === 'user_message') as { uuid: string }).uuid;
    await sessionManager.switchAgent('sw-6', 'other', { transcript: true });
    await vi.waitFor(() => expect(other.control).not.toBeNull());

    await sessionManager.rewindFiles('sw-6', uuid, { conversationOnly: true });

    const history = sessionManager.getEventHistory('sw-6');
    expect(history.some((e) => e.type === 'user_message')).toBe(false);
    // Still marked, so background tasks on Other Agent skip what came before.
    expect(history.filter((e) => e.type === 'agent_changed')).toEqual([expect.objectContaining({ to: 'other', transcript: false })]);
    expect(session.adapter).toBe(other);
    await sessionManager.destroySession('sw-6');
  });

  describe('back to an agent the thread had before', () => {
    const sentTo = (adapter: MockAdapter) => vi.mocked(adapter.lastHandle!.sendMessage).mock.calls.map(([m]) => m.text);
    const eventCount = (id: string) => sessionManager.getEventHistory(id).length;
    /** An event the agent sends, once the thread has it. */
    async function says(adapter: MockAdapter, id: string, event: AdapterEvent) {
      const before = eventCount(id);
      adapter.control!.emitEvent(event);
      await vi.waitFor(() => expect(eventCount(id)).toBeGreaterThan(before));
    }
    async function switchTo(id: string, adapterId: string, adapter: MockAdapter, transcript = true) {
      const starts = adapter.startCallCount;
      await sessionManager.switchAgent(id, adapterId, { transcript });
      await vi.waitFor(() => expect(adapter.startCallCount).toBe(starts + 1));
      await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBe(adapter.lastHandle));
    }
    /** On Mock Agent (mock-lite), to Other Agent, and back. */
    async function thereAndBack(id: string, transcript = true) {
      const other = otherAgent();
      mockAdapter.sessionId = 'mock-1';
      other.sessionId = 'other-1';
      await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock', model: 'mock-lite' });
      await vi.waitFor(() => expect(mockAdapter.control).not.toBeNull());
      await says(mockAdapter, id, { type: 'system_init', sessionId: 'mock-1', model: 'mock-lite', tools: [] });
      await sessionManager.sendMessage(id, 'plan it');
      await says(mockAdapter, id, { type: 'assistant_text', text: 'Planned.', uuid: 'm1' });
      await says(mockAdapter, id, { type: 'result', subtype: 'success', isError: false, totalCostUsd: 1, sessionCostUsd: 1 });

      await switchTo(id, 'other', other);
      await says(other, id, { type: 'system_init', sessionId: 'other-1', model: 'mock-model', tools: [] });
      await sessionManager.sendMessage(id, 'build it');
      await says(other, id, { type: 'assistant_text', text: 'Built.', uuid: 'o1' });
      await says(other, id, { type: 'result', subtype: 'success', isError: false, totalCostUsd: 7, sessionCostUsd: 7 });

      expect(sessionManager.canReturnToAgent(id, 'mock')).toBe(true);
      await switchTo(id, 'mock', mockAdapter, transcript);
      return { session: sessionManager.getSession(id)!, other };
    }
    const messageUuid = (id: string, text: string) =>
      (sessionManager.getEventHistory(id).find((e) => e.type === 'user_message' && e.text === text) as { uuid: string }).uuid;

    it('carries on in the session it had, on its model, and hears only what was said since', async () => {
      const { worktreeManager } = await import('./worktree-manager.js');
      const { session } = await thereAndBack('sw-back');

      expect(mockAdapter.lastConfig).toMatchObject({ resumeSessionId: 'mock-1', model: 'mock-lite', priorCostUsd: 1 });
      expect(session.providerSessionId).toBe('mock-1');
      expect(worktreeManager.saveProviderSessionId).toHaveBeenLastCalledWith('sw-back', 'mock-1');
      const last = sessionManager.getEventHistory('sw-back').findLast((e) => e.type === 'agent_changed');
      expect(last).toMatchObject({ to: 'mock', returned: true, fromSession: 'other-1', fromModel: 'mock-model' });
      expect(sessionManager.canReturnToAgent('sw-back', 'other')).toBe(true);

      await sessionManager.sendMessage('sw-back', 'check it');
      const [sent] = sentTo(mockAdapter);
      expect(sent).toMatch(/while you were away[\s\S]*User: build it[\s\S]*Other Agent: Built\.[\s\S]*\ncheck it$/);
      expect(sent).not.toContain('plan it');
      // What came before is there to read.
      expect(mockAdapter.lastConfig?.threadOperations?.read({ from: 1, to: 1 })).toBe('[1] User: plan it');
      await sessionManager.destroySession('sw-back');
    });

    it('has the transcript only once the turn that carries it ends, when its session was gone and a command goes first', async () => {
      const id = 'sw-back-gone-behind';
      await thereAndBack(id);
      // Both sent before the agent finds that its session is gone.
      await sessionManager.sendMessage(id, '/review');
      await sessionManager.sendMessage(id, 'go on');
      const starts = mockAdapter.startCallCount;
      mockAdapter.control!.error(new ResumeNotFoundError('No conversation found'));
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
      await vi.waitFor(() => expect(sentTo(mockAdapter)).toEqual(['/review', expect.stringMatching(/User: plan it[\s\S]*\ngo on$/)]));

      const took = () => sessionManager.getEventHistory(id).slice(-1).map((e) => e.type === 'result' && !!e.tookTranscript);
      await says(mockAdapter, id, { type: 'result', subtype: 'success', isError: false });
      expect(took()).toEqual([false]);
      await says(mockAdapter, id, { type: 'result', subtype: 'success', isError: false });
      expect(took()).toEqual([true]);
      await sessionManager.destroySession(id);
    });

    it('gets the transcript it never had the time before', async () => {
      const id = 'sw-back-due';
      const { other } = await thereAndBack(id);
      await switchTo(id, 'other', other);
      await sessionManager.sendMessage(id, '/review');
      await says(other, id, { type: 'assistant_text', text: 'Reviewed.', uuid: 'o2' });
      await says(other, id, { type: 'result', subtype: 'success', isError: false });
      // Nothing is said on Mock Agent, so there is nothing new to tell.
      await switchTo(id, 'mock', mockAdapter);
      await switchTo(id, 'other', other);
      await sessionManager.sendMessage(id, 'go on');
      expect(sentTo(other)[0]).toMatch(/^Note from Grove Bench[\s\S]*User: \/review[\s\S]*\ngo on$/);
      await sessionManager.destroySession(id);
    });

    it('hears nothing, and can read nothing, when the user said no', async () => {
      await thereAndBack('sw-back-no', false);
      expect(mockAdapter.lastConfig).toMatchObject({ resumeSessionId: 'mock-1', threadOperations: null });
      await sessionManager.sendMessage('sw-back-no', 'check it');
      expect(sentTo(mockAdapter)).toEqual(['check it']);
      await sessionManager.destroySession('sw-back-no');
    });

    it('gets the whole transcript when its session is gone', async () => {
      await thereAndBack('sw-back-gone');
      await sessionManager.sendMessage('sw-back-gone', 'check it');
      const starts = mockAdapter.startCallCount;
      mockAdapter.control!.error(new ResumeNotFoundError('No conversation found with session ID: mock-1'));
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));
      await vi.waitFor(() => expect(sentTo(mockAdapter)).toHaveLength(1));

      expect(mockAdapter.lastConfig?.resumeSessionId).toBeNull();
      expect(sentTo(mockAdapter)[0]).toMatch(/User: plan it[\s\S]*User: build it[\s\S]*\ncheck it$/);
      // Once: not again with the next message.
      await sessionManager.sendMessage('sw-back-gone', 'and this');
      expect(sentTo(mockAdapter)[1]).toBe('and this');
      await sessionManager.destroySession('sw-back-gone');
    });

    it('forks where it had left off when rewound to the first message after', async () => {
      await thereAndBack('sw-back-fork');
      await sessionManager.sendMessage('sw-back-fork', 'check it');
      await says(mockAdapter, 'sw-back-fork', { type: 'assistant_text', text: 'Fine.', uuid: 'm2' });

      await sessionManager.rewindFiles('sw-back-fork', messageUuid('sw-back-fork', 'check it'), { conversationOnly: true });

      await vi.waitFor(() => expect(mockAdapter.lastConfig).toMatchObject({ resumeSessionId: 'mock-1', resumeAtUuid: 'm1' }));
      await sessionManager.destroySession('sw-back-fork');
    });

    it('gets the whole transcript when that fork fails to start', async () => {
      await thereAndBack('sw-back-nofork');
      await sessionManager.sendMessage('sw-back-nofork', 'check it');
      const start = mockAdapter.start.bind(mockAdapter);
      mockAdapter.start = async (config) => {
        if (config.resumeAtUuid) throw new Error('cannot fork');
        return start(config);
      };
      const starts = mockAdapter.startCallCount;
      await sessionManager.rewindFiles('sw-back-nofork', messageUuid('sw-back-nofork', 'check it'), { conversationOnly: true });
      await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(starts + 1));

      await sessionManager.sendMessage('sw-back-nofork', 'check it again');
      expect(sentTo(mockAdapter)[0]).toMatch(/User: plan it[\s\S]*User: build it[\s\S]*\ncheck it again$/);
      expect(sessionManager.getEventHistory('sw-back-nofork')).toContainEqual(expect.objectContaining({ type: 'status', newConversation: true, message: expect.stringContaining("couldn't go back to this point") }));
      await sessionManager.destroySession('sw-back-nofork');
    });

    it("says so to an agent told its instructions only once, and doesn't go back to one that can't reopen a session", async () => {
      const { other } = await thereAndBack('sw-back-told');
      expect(mockAdapter.lastConfig?.repeatInstructions).toBe(true);
      (other as AgentAdapter).reopensSessions = () => false;
      expect(sessionManager.canReturnToAgent('sw-back-told', 'other')).toBe(false);
      await switchTo('sw-back-told', 'other', other);
      expect(other.lastConfig).toMatchObject({ resumeSessionId: null, repeatInstructions: false });
      await sessionManager.destroySession('sw-back-told');
    });

    it("starts afresh when rewound into the other agent's turns, with no way back to sessions that hold what was cut", async () => {
      const { session } = await thereAndBack('sw-back-cut');
      await sessionManager.sendMessage('sw-back-cut', 'check it');
      await says(mockAdapter, 'sw-back-cut', { type: 'assistant_text', text: 'Fine.', uuid: 'm2' });

      await sessionManager.rewindFiles('sw-back-cut', messageUuid('sw-back-cut', 'build it'), { conversationOnly: true });

      expect(session.providerSessionId).toBeNull();
      await vi.waitFor(() => expect(mockAdapter.lastConfig?.resumeSessionId).toBeNull());
      const history = sessionManager.getEventHistory('sw-back-cut');
      expect(history.some((e) => e.type === 'agent_changed' && (e.fromSession ?? e.returned))).toBe(false);
      const lastSwitch = history.findLastIndex((e) => e.type === 'agent_changed');
      expect(history.slice(lastSwitch).some((e) => e.type === 'status' && e.newConversation)).toBe(true);
      expect(sessionManager.canReturnToAgent('sw-back-cut', 'other')).toBe(false);
      await sessionManager.destroySession('sw-back-cut');
    });

    it('has no session to go back to after /clear', async () => {
      await thereAndBack('sw-back-clear');
      sessionManager.clearEventHistory('sw-back-clear');
      expect(sessionManager.canReturnToAgent('sw-back-clear', 'other')).toBe(false);
      await sessionManager.destroySession('sw-back-clear');
    });
  });

  it('switches a thread whose agent is gone without starting it', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    const other = otherAgent();
    vi.mocked(worktreeManager.getWorktreeOrManifest).mockResolvedValue({ id: 'sw-gone', path: '/wt/sw-gone', repoPath: '/repo', branch: 'main' } as never);
    vi.mocked(worktreeManager.getAdapterType).mockResolvedValue('acp-codex');
    vi.mocked(worktreeManager.getProviderSessionId).mockResolvedValueOnce('old-session');
    vi.mocked(fs.appendFileSync).mockClear();
    try {
      await sessionManager.switchAgent('sw-gone', 'other', { transcript: true });
      expect(other.handles).toHaveLength(0);
      expect(worktreeManager.saveAdapterType).toHaveBeenCalledWith('sw-gone', 'other');
      expect(worktreeManager.saveProviderSessionId).toHaveBeenCalledWith('sw-gone', '');
      expect(worktreeManager.saveModel).toHaveBeenCalledWith('sw-gone', null);
      expect(worktreeManager.writeAgentSettings).toHaveBeenCalledWith('/wt/sw-gone', '/repo', 'other');
      const logged = vi.mocked(fs.appendFileSync).mock.calls.flatMap(([, lines]) => String(lines).trim().split('\n').map((l) => JSON.parse(l) as unknown));
      expect(logged).toEqual([
        { type: 'agent_changed', from: 'acp-codex', to: 'other', fromName: 'codex', toName: 'Other Agent', transcript: true, tracked: true, fromSession: 'old-session' },
        expect.objectContaining({ type: 'status', newConversation: true, message: expect.stringContaining('Switched from codex to Other Agent') }),
      ]);

      // One whose agent is still there isn't switched behind its back.
      vi.mocked(worktreeManager.getAdapterType).mockResolvedValue('mock');
      await expect(sessionManager.switchAgent('sw-gone', 'other', { transcript: true })).rejects.toThrow(/not found/);
    } finally {
      vi.mocked(worktreeManager.getWorktreeOrManifest).mockResolvedValue(undefined);
      vi.mocked(worktreeManager.getAdapterType).mockResolvedValue(undefined);
    }
  });

  it('goes back to the session an agent had, from one that is gone', async () => {
    const { worktreeManager } = await import('./worktree-manager.js');
    const id = 'sw-gone-back';
    otherAgent();
    const turn = (text: string): AgentEvent => ({ type: 'user_message', text });
    const move = (from: string, to: string, transcript: boolean, fromSession: string): AgentEvent =>
      ({ type: 'agent_changed', from, to, fromName: from, toName: to, transcript, tracked: true, fromSession, fromModel: 'mock-lite' });
    const log = [turn('kept from other'), move('mock', 'other', false, 'mock-1'), turn('asked other'), move('other', 'acp-codex', true, 'other-1'), turn('asked codex')];
    vi.mocked(worktreeManager.getWorktreeOrManifest).mockResolvedValue({ id, path: '/repo', repoPath: '/repo', branch: 'main' } as never);
    vi.mocked(worktreeManager.getAdapterType).mockResolvedValue('acp-codex');
    const forget = logOf(id, log);
    vi.mocked(fs.appendFileSync).mockClear();
    try {
      expect(sessionManager.canReturnToAgent(id, 'other')).toBe(true);
      await sessionManager.switchAgent(id, 'other', { transcript: true });

      expect(worktreeManager.saveProviderSessionId).toHaveBeenCalledWith(id, 'other-1');
      expect(worktreeManager.saveModel).toHaveBeenCalledWith(id, 'mock-lite');
      expect(worktreeManager.saveContextUsage).toHaveBeenCalledWith(id, null);
      const logged = vi.mocked(fs.appendFileSync).mock.calls.flatMap(([, lines]) => String(lines).trim().split('\n').map((l) => JSON.parse(l) as AgentEvent));
      expect(logged).toEqual([
        expect.objectContaining({ type: 'agent_changed', to: 'other', returned: true, transcript: true }),
        { type: 'status', message: expect.stringContaining('Switched back from codex to Other Agent') as string },
      ]);
    } finally {
      forget();
      vi.mocked(worktreeManager.getWorktreeOrManifest).mockResolvedValue(undefined);
      vi.mocked(worktreeManager.getAdapterType).mockResolvedValue(undefined);
    }
  });

  it('refuses an agent it doesn\'t know', async () => {
    await sessionManager.createSession({ id: 'sw-3', branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await expect(sessionManager.switchAgent('sw-3', 'nope', { transcript: true })).rejects.toThrow(/Unknown agent/);
    await sessionManager.destroySession('sw-3');
  });
});

describe('AgentSessionManager skill suggestions', () => {
  const conversation = (id: string, agentType: string, lastActiveAt: number) =>
    ({ id, agentType, lastActiveAt, createdAt: 0, path: `/wt/${id}`, branch: id, repoPath: '/repo' });

  async function mocks() {
    const { worktreeManager } = await import('./worktree-manager.js');
    const suggestions = await import('./skill-suggestions.js');
    return { list: vi.mocked(worktreeManager.list), analyzeRepo: vi.mocked(suggestions.analyzeRepo) };
  }

  it("runs on the newest agent with skills, reads only that agent's conversations, and uses its background model", async () => {
    const withSkills = mockAdapter as unknown as { capabilities: Record<string, boolean>; backgroundModel?: string; generateText?: unknown };
    withSkills.capabilities = { ...mockAdapter.capabilities, skills: true };
    withSkills.backgroundModel = 'cheap-model';
    const generateText = vi.fn(async () => '[]');
    withSkills.generateText = generateText;
    extraAdapters.other = { ...new MockAdapter(), id: 'other', capabilities: { ...mockAdapter.capabilities, skills: false } } as unknown as AgentAdapter;

    const { list, analyzeRepo } = await mocks();
    list.mockResolvedValue([
      conversation('a', 'mock', 1),
      conversation('b', 'other', 9),
      conversation('c', 'mock', 3),
    ] as never);

    const result = await sessionManager.analyzeSkillSuggestionsForRepo('/repo');

    expect(result).toEqual([{ id: 'analyzed' }]);
    const opts = analyzeRepo.mock.calls[0][0];
    expect(opts.sessionIds).toEqual(['a', 'c']);
    await opts.generateText!('system', 'user', { cwd: '/repo' });
    expect(generateText).toHaveBeenCalledWith('system', 'user', { cwd: '/repo', model: 'cheap-model', purpose: 'skill suggestions' });
  });

  it('keeps the cached suggestions when no agent in the project has skills', async () => {
    const { list, analyzeRepo } = await mocks();
    list.mockResolvedValue([conversation('a', 'mock', 1)] as never);

    const result = await sessionManager.analyzeSkillSuggestionsForRepo('/repo');

    expect(result).toEqual([{ id: 'cached' }]);
    expect(analyzeRepo).not.toHaveBeenCalled();
  });
});

describe('MCP elicitation', () => {
  async function startSession(id: string) {
    await sessionManager.createSession({ id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock' });
    await vi.waitFor(() => expect(mockAdapter.lastConfig?.onElicitation).toBeDefined());
    return mockAdapter.lastConfig!.onElicitation!;
  }
  const request = { serverName: 'deploy', message: 'Which env?', mode: 'form' as const, requestedSchema: { type: 'object' } };

  it('asks the renderer and answers with the cleaned response', async () => {
    const onElicitation = await startSession('elicit-answer');
    const answer = onElicitation(request, new AbortController().signal);

    const asked = sessionManager.getEventHistory('elicit-answer').find((e) => e.type === 'elicitation_request');
    expect(asked).toMatchObject({ type: 'elicitation_request', request });
    const requestId = (asked as Extract<AgentEvent, { type: 'elicitation_request' }>).requestId;

    expect(sessionManager.respondToElicitation('elicit-answer', requestId, {
      action: 'accept',
      content: { env: 'prod', bad: { nested: true } as never },
    })).toBe(true);
    await expect(answer).resolves.toEqual({ action: 'accept', content: { env: 'prod' } });
    expect(sessionManager.getEventHistory('elicit-answer')).toContainEqual({ type: 'elicitation_resolved', requestId, action: 'accept' });
    // Already answered
    expect(sessionManager.respondToElicitation('elicit-answer', requestId, { action: 'decline' })).toBe(false);

    await sessionManager.destroySession('elicit-answer');
  });

  it('cancels when the agent stops waiting', async () => {
    const onElicitation = await startSession('elicit-abort');
    const abort = new AbortController();
    const answer = onElicitation(request, abort.signal);
    abort.abort();
    await expect(answer).resolves.toEqual({ action: 'cancel' });
    expect(sessionManager.getSession('elicit-abort')!.pendingElicitations.size).toBe(0);
    await sessionManager.destroySession('elicit-abort');
  });

  it('cancels pending requests when the conversation closes', async () => {
    const onElicitation = await startSession('elicit-destroy');
    const answer = onElicitation(request, new AbortController().signal);
    await sessionManager.destroySession('elicit-destroy');
    await expect(answer).resolves.toEqual({ action: 'cancel' });
  });

  it('rejects unknown actions', () => {
    expect(sanitizeElicitationResponse({ action: 'maybe' })).toBeNull();
    expect(sanitizeElicitationResponse(null)).toBeNull();
    expect(sanitizeElicitationResponse({ action: 'decline', content: { a: 'x' } })).toEqual({ action: 'decline' });
    expect(sanitizeElicitationResponse({ action: 'accept', content: { n: Infinity, l: ['a', 1], ok: ['a'] } })).toEqual({ action: 'accept', content: { ok: ['a'] } });
  });
});

describe('AgentSessionManager step timings', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function create(id: string) {
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: makeMockWindow(), adapterType: 'mock',
    });
  }

  it('marks session, agent setup and agent start in order, ending when the agent is up', async () => {
    const step = vi.spyOn(perfSteps, 'step');
    const finish = vi.spyOn(perfSteps, 'finish');
    await create('t-steps');
    await vi.waitFor(() => expect(sessionManager.getSession('t-steps')?.queryHandle).toBeTruthy());

    expect(step.mock.calls.filter(([id]) => id === 't-steps').map(([, name]) => name)).toEqual(['session', 'agent setup']);
    // Not at the agent's first message, which only comes with a prompt.
    expect(finish).toHaveBeenCalledWith('t-steps', 'agent start');
    expect(finish.mock.invocationCallOrder[0]).toBeGreaterThan(step.mock.invocationCallOrder.at(-1)!);
    await sessionManager.destroySession('t-steps');
  });

  it('writes up a run when the conversation is closed or deleted', async () => {
    const fail = vi.spyOn(perfSteps, 'fail');
    await create('t-close');
    await sessionManager.closeSession('t-close');
    await create('t-delete');
    await sessionManager.destroySession('t-delete');

    expect(fail).toHaveBeenCalledWith('t-close', 'closed');
    expect(fail).toHaveBeenCalledWith('t-delete', 'deleted');
  });
});

describe('AgentSessionManager.reconnectDownMcpServers', () => {
  const MCP_SUPPORT = { controls: { list: true, reconnect: true, toggle: true, signIn: true, contextCost: true }, disconnectHint: '' };
  beforeEach(() => { Object.assign(mockAdapter, { mcp: MCP_SUPPORT }); });

  /** Start thread `id` on `adapterType`, whose agent reports `servers` and
   *  connects any server it is asked to reconnect. */
  async function startThread(id: string, servers: Record<string, McpServerInfo['status']>, adapterType = 'mock') {
    const win = makeMockWindow();
    await sessionManager.createSession({ id, branch: 'main', cwd: `/wt/${id}`, repoPath: '/repo', window: win, adapterType });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const handle = sessionManager.getSession(id)!.queryHandle!;
    const status = new Map(Object.entries(servers));
    handle.listMcpServers = vi.fn(async () => [...status].map(([name, s]) => ({ name, status: s })));
    handle.reconnectMcpServer = vi.fn(async (name: string) => { status.set(name, 'connected'); });
    return { handle, status, send: win._send as ReturnType<typeof vi.fn> };
  }

  function otherAgent(): void {
    const other = new MockAdapter();
    Object.defineProperty(other, 'id', { value: 'other' });
    Object.assign(other, { mcp: MCP_SUPPORT });
    extraAdapters.other = other;
  }

  it('reconnects the servers that are down here and in the other threads on the same agent', async () => {
    otherAgent();
    const a = await startThread('mcp-a', { linear: 'needs-auth', docs: 'connected' });
    const b = await startThread('mcp-b', { linear: 'failed', docs: 'connected' });
    const c = await startThread('mcp-c', { linear: 'needs-auth' }, 'other');

    await sessionManager.reconnectDownMcpServers('mcp-a');

    expect(vi.mocked(a.handle.reconnectMcpServer!).mock.calls).toEqual([['linear']]);
    await vi.waitFor(() => expect(b.send).toHaveBeenCalledWith(IPC.AGENT_MCP_STATUS, 'mcp-b', [
      { name: 'linear', status: 'connected' }, { name: 'docs', status: 'connected' },
    ]));
    expect(vi.mocked(b.handle.reconnectMcpServer!).mock.calls).toEqual([['linear']]);
    // Another agent has its own sign-ins.
    expect(c.handle.reconnectMcpServer).not.toHaveBeenCalled();

    for (const id of ['mcp-a', 'mcp-b', 'mcp-c']) await sessionManager.destroySession(id);
  });

  it('with a server name, reconnects only that server and only in the other threads', async () => {
    const a = await startThread('mcp-name-a', { linear: 'connected' });
    const b = await startThread('mcp-name-b', { linear: 'needs-auth', jira: 'failed' });

    await sessionManager.reconnectDownMcpServers('mcp-name-a', 'linear');

    await vi.waitFor(() => expect(b.handle.reconnectMcpServer).toHaveBeenCalledWith('linear'));
    expect(b.handle.reconnectMcpServer).not.toHaveBeenCalledWith('jira');
    expect(a.handle.listMcpServers).not.toHaveBeenCalled();

    await sessionManager.destroySession('mcp-name-a');
    await sessionManager.destroySession('mcp-name-b');
  });

  it('waits for a thread in the middle of a turn to finish it', async () => {
    await startThread('mcp-idle', { linear: 'connected' });
    const busy = await startThread('mcp-busy', { linear: 'needs-auth' });
    await sessionManager.sendMessage('mcp-busy', 'Look up the ticket');
    expect(sessionManager.isMidTurn('mcp-busy')).toBe(true);

    await sessionManager.reconnectDownMcpServers('mcp-idle', 'linear');
    await new Promise((r) => setTimeout(r, 20));
    expect(busy.handle.reconnectMcpServer).not.toHaveBeenCalled();

    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(busy.handle.reconnectMcpServer).toHaveBeenCalledWith('linear'));

    await sessionManager.destroySession('mcp-idle');
    await sessionManager.destroySession('mcp-busy');
  });

  it('holds the rest when a turn starts partway through', async () => {
    await startThread('mcp-mid-a', { linear: 'connected' });
    const b = await startThread('mcp-mid-b', { linear: 'failed', jira: 'failed' });
    vi.mocked(b.handle.reconnectMcpServer!).mockImplementationOnce(async (name) => {
      b.status.set(name, 'connected');
      // A queued message goes out while the first server reconnects.
      await sessionManager.sendMessage('mcp-mid-b', 'Next one');
    });

    await sessionManager.reconnectDownMcpServers('mcp-mid-a');
    await vi.waitFor(() => expect(b.handle.reconnectMcpServer).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(b.handle.reconnectMcpServer).not.toHaveBeenCalledWith('jira');

    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(b.handle.reconnectMcpServer).toHaveBeenCalledWith('jira'));

    await sessionManager.destroySession('mcp-mid-a');
    await sessionManager.destroySession('mcp-mid-b');
  });

  it('runs held reconnects when the turn is stopped without a result', async () => {
    await startThread('mcp-stop-a', { linear: 'connected' });
    const b = await startThread('mcp-stop-b', { linear: 'needs-auth' });
    await sessionManager.sendMessage('mcp-stop-b', 'Look up the ticket');
    await sessionManager.reconnectDownMcpServers('mcp-stop-a', 'linear');
    await new Promise((r) => setTimeout(r, 20));
    expect(b.handle.reconnectMcpServer).not.toHaveBeenCalled();

    await sessionManager.interruptQuery('mcp-stop-b');

    await vi.waitFor(() => expect(b.handle.reconnectMcpServer).toHaveBeenCalledWith('linear'));
    await sessionManager.destroySession('mcp-stop-a');
    await sessionManager.destroySession('mcp-stop-b');
  });

  it('holds a thread whose agent is still starting until its turn ends', async () => {
    await startThread('mcp-start-a', { linear: 'connected' });
    const b = await startThread('mcp-start-b', { linear: 'needs-auth' });
    const session = sessionManager.getSession('mcp-start-b')!;
    session.isStartingQuery = true;

    await sessionManager.reconnectDownMcpServers('mcp-start-a', 'linear');
    await new Promise((r) => setTimeout(r, 20));
    expect(b.handle.reconnectMcpServer).not.toHaveBeenCalled();
    expect(session.mcpReconnectsAfterTurn).toEqual(new Set(['linear']));

    session.isStartingQuery = false;
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(b.handle.reconnectMcpServer).toHaveBeenCalledWith('linear'));

    await sessionManager.destroySession('mcp-start-a');
    await sessionManager.destroySession('mcp-start-b');
  });

  it('never reconnects one server twice at once in a thread', async () => {
    await startThread('mcp-queue-a', { linear: 'connected' });
    const b = await startThread('mcp-queue-b', { linear: 'failed' });
    let finish!: () => void;
    vi.mocked(b.handle.reconnectMcpServer!).mockImplementationOnce(async (name) => {
      await new Promise<void>((r) => { finish = r; });
      b.status.set(name, 'connected');
    });

    const manual = sessionManager.reconnectMcpServer('mcp-queue-b', 'linear');
    await sessionManager.reconnectDownMcpServers('mcp-queue-a');
    await new Promise((r) => setTimeout(r, 20));
    // The background one waits for the Reconnect click to finish...
    expect(b.handle.listMcpServers).not.toHaveBeenCalled();

    finish();
    await manual;
    // ...then finds the server connected and leaves it.
    await vi.waitFor(() => expect(b.handle.listMcpServers).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(b.handle.reconnectMcpServer).toHaveBeenCalledTimes(1);

    await sessionManager.destroySession('mcp-queue-a');
    await sessionManager.destroySession('mcp-queue-b');
  });

  it('leaves a server alone while its browser sign-in is under way', async () => {
    await startThread('mcp-oauth-a', { linear: 'connected' });
    const b = await startThread('mcp-oauth-b', { linear: 'needs-auth', jira: 'failed' });
    b.handle.authenticateMcpServer = vi.fn(async () => ({ authUrl: 'https://example.com/oauth', callbackExpected: true }));
    await sessionManager.authenticateMcpServer('mcp-oauth-b', 'linear');

    await sessionManager.reconnectDownMcpServers('mcp-oauth-a');

    await vi.waitFor(() => expect(b.handle.reconnectMcpServer).toHaveBeenCalledWith('jira'));
    expect(b.handle.reconnectMcpServer).not.toHaveBeenCalledWith('linear');
    await sessionManager.destroySession('mcp-oauth-a');
    await sessionManager.destroySession('mcp-oauth-b');
  });

  it('skips a thread whose agent has stopped', async () => {
    await startThread('mcp-gone-a', { linear: 'connected' });
    const b = await startThread('mcp-gone-b', { linear: 'needs-auth' });
    mockAdapter.control!.finish();
    await vi.waitFor(() => expect(sessionManager.getSession('mcp-gone-b')?.status).toBe('stopped'));

    await sessionManager.reconnectDownMcpServers('mcp-gone-a', 'linear');
    await new Promise((r) => setTimeout(r, 20));

    expect(b.handle.listMcpServers).not.toHaveBeenCalled();
    await sessionManager.destroySession('mcp-gone-a');
    await sessionManager.destroySession('mcp-gone-b');
  });
});

describe('AgentSessionManager files a turn makes', () => {
  async function startSession(id: string) {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    mockAdapter.control!.emitEvent({ type: 'system_init', sessionId: 'provider-1', model: 'mock-model', tools: [] });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.status).toBe('running'));
    return { win, session: sessionManager.getSession(id)! };
  }

  const eventsSent = (win: ReturnType<typeof makeMockWindow>) =>
    win._send.mock.calls.map(([, event]: [string, AgentEvent | undefined]) => event).filter((e: unknown): e is AgentEvent => !!e && typeof e === 'object' && 'type' in e);

  it('watches the worktree from the prompt and lists what it made just before the result', async () => {
    const { win, session } = await startSession('files-made');
    turnFiles.found = [{ path: 'shots/home.png', absPath: '/repo/shots/home.png', kind: 'image', size: 70 }];
    turnFiles.incomplete = true;

    await sessionManager.sendMessage('files-made', 'take a screenshot');
    expect(turnFiles.instances).toHaveLength(1);
    expect(turnFiles.instances[0].root).toBe(session.worktreePath);
    // A second message in the same turn keeps the same watch.
    await sessionManager.sendMessage('files-made', 'and the settings page');
    expect(turnFiles.instances).toHaveLength(1);

    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(eventsSent(win).some((e: AgentEvent) => e.type === 'result')).toBe(true));

    const types = eventsSent(win).map((e: AgentEvent) => e.type);
    expect(types.indexOf('files_made')).toBe(types.indexOf('result') - 1);
    expect(eventsSent(win).find((e: AgentEvent) => e.type === 'files_made')).toEqual({
      type: 'files_made', files: [{ path: 'shots/home.png', kind: 'image', size: 70 }], incomplete: true,
    });
    expect(turnFiles.instances[0].toList).toBe(true);
    expect(attachments.storeMadeFiles).toHaveBeenCalledWith('files-made', turnFiles.found);
    expect(turnFiles.instances[0].finished).toBe(true);
    expect(session.turnFiles).toBeNull();
    // Kept with the history, so it shows again after a restart.
    expect(sessionManager.getEventHistory('files-made').some((e) => e.type === 'files_made')).toBe(true);

    await sessionManager.destroySession('files-made');
  });

  it('says so when it found none but may have missed some', async () => {
    const { win } = await startSession('files-missed');
    turnFiles.incomplete = true;
    await sessionManager.sendMessage('files-missed', 'install it');
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(eventsSent(win).some((e: AgentEvent) => e.type === 'result')).toBe(true));

    expect(eventsSent(win).find((e: AgentEvent) => e.type === 'files_made')).toEqual({ type: 'files_made', files: [], incomplete: true });
    await sessionManager.destroySession('files-missed');
  });

  it('sends nothing for a turn that made no files', async () => {
    const { win } = await startSession('files-none');
    await sessionManager.sendMessage('files-none', 'explain the code');
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'success', isError: false });
    await vi.waitFor(() => expect(eventsSent(win).some((e: AgentEvent) => e.type === 'result')).toBe(true));

    expect(eventsSent(win).some((e: AgentEvent) => e.type === 'files_made')).toBe(false);
    await sessionManager.destroySession('files-none');
  });

  it('watches a turn the agent starts itself, and notes files it edited in place', async () => {
    await startSession('files-own-turn');
    mockAdapter.control!.emitEvent({ type: 'assistant_text', text: 'A background task finished.', uuid: 'u1' });
    mockAdapter.control!.emitEvent({
      type: 'assistant_tool_use', toolName: 'Edit', toolUseId: 'tu1', uuid: 'u2',
      toolInput: { file_path: '/repo/index.html', old_string: 'a', new_string: 'b' },
    });
    mockAdapter.control!.emitEvent({
      type: 'assistant_tool_use', toolName: 'Write', toolUseId: 'tu2', uuid: 'u3',
      toolInput: { file_path: '/repo/report.html', content: '<h1>hi</h1>' },
    });
    await vi.waitFor(() => expect(turnFiles.instances[0]?.edited).toEqual(['/repo/index.html']));

    await sessionManager.destroySession('files-own-turn');
  });

  it('lists the files of a turn the user interrupted, once', async () => {
    const { win } = await startSession('files-interrupt');
    turnFiles.found = [{ path: 'shots/half.png', absPath: '/repo/shots/half.png', kind: 'image', size: 70 }];
    await sessionManager.sendMessage('files-interrupt', 'take screenshots');

    await sessionManager.interruptQuery('files-interrupt');
    expect(turnFiles.instances[0].finished).toBe(true);
    // The agent's result for the interrupted turn lists nothing more.
    mockAdapter.control!.emitEvent({ type: 'result', subtype: 'error_during_execution', isError: true });
    await vi.waitFor(() => expect(eventsSent(win).some((e: AgentEvent) => e.type === 'result')).toBe(true));

    expect(eventsSent(win).filter((e: AgentEvent) => e.type === 'files_made')).toHaveLength(1);
    await sessionManager.destroySession('files-interrupt');
  });

  it('drops the watch on a stop, so the next turn starts its own', async () => {
    const { win } = await startSession('files-stop');
    turnFiles.found = [{ path: 'shots/old.png', absPath: '/repo/shots/old.png', kind: 'image', size: 70 }];
    await sessionManager.sendMessage('files-stop', 'take screenshots');
    const stopped = turnFiles.instances[0];

    await sessionManager.stopQuery('files-stop');
    expect(stopped.closed).toBe(true);
    expect(stopped.finished).toBe(false);
    expect(sessionManager.getSession('files-stop')!.turnFiles).toBeNull();

    await vi.waitFor(() => expect(sessionManager.getSession('files-stop')?.queryHandle).toBeTruthy());
    await sessionManager.sendMessage('files-stop', 'try again');
    expect(turnFiles.instances).toHaveLength(2);
    expect(eventsSent(win).some((e: AgentEvent) => e.type === 'files_made')).toBe(false);
    await sessionManager.destroySession('files-stop');
  });

  it('stops watching when the thread closes mid-turn', async () => {
    await startSession('files-closed');
    await sessionManager.sendMessage('files-closed', 'build it');
    const watch = turnFiles.instances[0];

    await sessionManager.destroySession('files-closed');
    expect(watch.closed).toBe(true);
    expect(watch.finished).toBe(false);
  });

  it("finishes a delete only once the turn's watch has let go of the worktree", async () => {
    await startSession('files-release');
    await sessionManager.sendMessage('files-release', 'build it');
    let release!: () => void;
    turnFiles.stopping = new Promise<void>((r) => { release = r; });

    let destroyed = false;
    const destroying = sessionManager.destroySession('files-release').then(() => { destroyed = true; });
    await vi.waitFor(() => expect(turnFiles.instances[0].closed).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(destroyed).toBe(false);

    release();
    await destroying;
    expect(destroyed).toBe(true);
  });
});

describe('AgentSessionManager streamed text and thinking', () => {
  async function startSession(id: string, opts: { running?: boolean } = {}) {
    const win = makeMockWindow();
    await sessionManager.createSession({
      id, branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(sessionManager.getSession(id)?.queryHandle).toBeTruthy());
    const control = mockAdapter.control!;
    if (opts.running) {
      control.emitEvent({ type: 'system_init', sessionId: 'provider-1', model: 'mock-model', tools: [] });
      await vi.waitFor(() => expect(sessionManager.getSession(id)?.status).toBe('running'));
    }
    return { win, control };
  }

  /** Only the timers, so held deltas wait until a test moves the clock;
   *  setImmediate stays real for processed(). */
  const holdTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  afterEach(() => { vi.useRealTimers(); });

  /** Let the session's event loop take what the adapter emitted. */
  const processed = async () => {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };

  /** destroySession waits on a real timer. */
  async function destroy(id: string) {
    vi.useRealTimers();
    await sessionManager.destroySession(id);
  }

  /** What the window was sent, in order: agent events by type (`type:text`
   *  for deltas) and statuses as `status:<status>`. */
  const sent = (win: ReturnType<typeof makeMockWindow>): string[] =>
    win._send.mock.calls.map(([channel, a, b]: [string, any, any]) => {
      if (channel === IPC.SESSION_STATUS) return `status:${b}`;
      // Not an event (what the agent has, its MCP status): the channel.
      if (typeof a !== 'object') return channel;
      return a.type === 'partial_text' || a.type === 'partial_thinking' ? `${a.type}:${a.text}` : a.type;
    });
  const deltasSent = (win: ReturnType<typeof makeMockWindow>) =>
    sent(win).filter((s) => s.startsWith('partial_'));

  it("sends a thread's deltas as one event, ahead of the event that ends them", async () => {
    const { win, control } = await startSession('stream-merge');
    holdTimers();

    control.emitEvent({ type: 'partial_text', text: 'Hel' });
    control.emitEvent({ type: 'partial_text', text: 'lo' });
    control.emitEvent({ type: 'partial_text', text: ' there' });
    await processed();
    expect(deltasSent(win)).toEqual([]);

    control.emitEvent({ type: 'assistant_text', text: 'Hello there', uuid: 'u1' });
    await processed();
    expect(sent(win).slice(-2)).toEqual(['partial_text:Hello there', 'assistant_text']);
    // Still live only, never kept.
    expect(sessionManager.getEventHistory('stream-merge').some((e) => e.type === 'partial_text')).toBe(false);

    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS * 2);
    expect(deltasSent(win)).toEqual(['partial_text:Hello there']);
    await destroy('stream-merge');
  });

  it('keeps thinking, text and a tool call in the order the agent sent them', async () => {
    const { win, control } = await startSession('stream-order');
    holdTimers();
    const before = sent(win).length;

    control.emitEvent({ type: 'partial_thinking', text: 'Need ' });
    control.emitEvent({ type: 'partial_thinking', text: 'tests' });
    control.emitEvent({ type: 'partial_text', text: 'Running ' });
    control.emitEvent({ type: 'partial_text', text: 'them' });
    control.emitEvent({ type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command: 'npm test' }, toolUseId: 'tu1', uuid: 'u1' });
    control.emitEvent({ type: 'partial_text', text: 'Done' });
    await processed();
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS);

    expect(sent(win).slice(before)).toEqual([
      // The text was never sent whole, so what came of it is kept.
      'partial_thinking:Need tests', 'partial_text:Running them', 'assistant_text', 'assistant_tool_use', 'partial_text:Done',
    ]);
    await destroy('stream-order');
  });

  it('sends what a thread holds once the timer runs out', async () => {
    const { win, control } = await startSession('stream-timer');
    holdTimers();

    control.emitEvent({ type: 'partial_text', text: 'a' });
    control.emitEvent({ type: 'partial_text', text: 'b' });
    await processed();
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS - 1);
    expect(deltasSent(win)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(deltasSent(win)).toEqual(['partial_text:ab']);

    control.emitEvent({ type: 'partial_text', text: 'c' });
    await processed();
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS);
    expect(deltasSent(win)).toEqual(['partial_text:ab', 'partial_text:c']);
    await destroy('stream-timer');
  });

  it("holds each thread's deltas apart", async () => {
    const a = await startSession('stream-a');
    const b = await startSession('stream-b');
    holdTimers();

    a.control.emitEvent({ type: 'partial_text', text: 'a1' });
    b.control.emitEvent({ type: 'partial_text', text: 'b1' });
    a.control.emitEvent({ type: 'partial_text', text: 'a2' });
    b.control.emitEvent({ type: 'partial_thinking', text: 'bt' });
    await processed();
    // B's thinking sent B's text, not A's.
    expect(deltasSent(a.win)).toEqual([]);
    expect(deltasSent(b.win)).toEqual(['partial_text:b1']);

    // A's reply sends A's text only.
    a.control.emitEvent({ type: 'assistant_text', text: 'a1a2', uuid: 'ua' });
    await processed();
    expect(deltasSent(a.win)).toEqual(['partial_text:a1a2']);
    expect(deltasSent(b.win)).toEqual(['partial_text:b1']);

    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS);
    expect(deltasSent(a.win)).toEqual(['partial_text:a1a2']);
    expect(deltasSent(b.win)).toEqual(['partial_text:b1', 'partial_thinking:bt']);
    for (const [channel] of a.win._send.mock.calls) expect(channel).not.toContain('stream-b');
    for (const [channel] of b.win._send.mock.calls) expect(channel).not.toContain('stream-a');
    await destroy('stream-a');
    await destroy('stream-b');
  });

  it('sends what is held when the user stops the thread, ahead of the restart', async () => {
    const { win, control } = await startSession('stream-stop');
    holdTimers();

    control.emitEvent({ type: 'partial_text', text: 'half a sent' });
    await processed();
    await sessionManager.stopQuery('stream-stop');

    const after = sent(win);
    expect(deltasSent(win)).toEqual(['partial_text:half a sent']);
    expect(after.indexOf('partial_text:half a sent')).toBeLessThan(after.lastIndexOf('mode_sync'));
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS * 2);
    expect(deltasSent(win)).toEqual(['partial_text:half a sent']);
    await destroy('stream-stop');
  });

  it('sends what is held when the turn is interrupted', async () => {
    const { win, control } = await startSession('stream-interrupt');
    holdTimers();

    control.emitEvent({ type: 'partial_text', text: 'stop me' });
    await processed();
    await sessionManager.interruptQuery('stream-interrupt');

    const after = sent(win);
    expect(deltasSent(win)).toEqual(['partial_text:stop me']);
    expect(after.indexOf('partial_text:stop me')).toBeLessThan(after.lastIndexOf('mode_sync'));
    await destroy('stream-interrupt');
  });

  it('sends what is held before the thread reports it is asleep', async () => {
    const { win, control } = await startSession('stream-sleep', { running: true });
    holdTimers();

    // Thinking alone doesn't start a turn, so the thread can still sleep.
    control.emitEvent({ type: 'partial_thinking', text: 'idle thought' });
    await processed();
    expect(await sessionManager.sleepSession('stream-sleep')).toBe(true);

    const after = sent(win);
    expect(deltasSent(win)).toEqual(['partial_thinking:idle thought']);
    expect(after.indexOf('partial_thinking:idle thought')).toBeLessThan(after.lastIndexOf('status:sleeping'));
    await destroy('stream-sleep');
  });

  it('sends what is held when the thread closes', async () => {
    const { win, control } = await startSession('stream-close');
    holdTimers();

    control.emitEvent({ type: 'partial_text', text: 'closing words' });
    await processed();
    await sessionManager.closeSession('stream-close');

    const after = sent(win);
    expect(deltasSent(win)).toEqual(['partial_text:closing words']);
    expect(after.indexOf('partial_text:closing words')).toBeLessThan(after.lastIndexOf('status:stopped'));
  });

  it('sends what is held ahead of the process exit', async () => {
    const { win, control } = await startSession('stream-exit');
    holdTimers();

    control.emitEvent({ type: 'partial_text', text: 'last' });
    control.finish();
    await processed();

    // Cut off mid-turn, so the thread says so, and keeps what it wrote.
    expect(sent(win).slice(-5)).toEqual(['partial_text:last', 'assistant_text', 'error', 'process_exit', 'status:stopped']);
    await destroy('stream-exit');
  });

  it('sends what is held ahead of an error', async () => {
    const { win, control } = await startSession('stream-error');
    holdTimers();

    control.emitEvent({ type: 'partial_text', text: 'before the crash' });
    await processed();
    control.error(new Error('agent crashed'));
    await processed();

    const after = sent(win);
    expect(deltasSent(win)).toEqual(['partial_text:before the crash']);
    expect(after.indexOf('partial_text:before the crash')).toBeLessThan(after.indexOf('error'));
    await destroy('stream-error');
  });

  describe('a reply that never got finished', () => {
    const unfinished = (text: string) => ({ type: 'assistant_text', text, uuid: '', unfinished: true });
    const kept = (id: string) => sessionManager.getEventHistory(id).filter((e) => ['user_message', 'assistant_text', 'result', 'turn_cut_off', 'process_exit', 'error'].includes(e.type));
    const types = (id: string) => kept(id).map((e) => e.type);
    const stoppedResult = { type: 'result', subtype: 'success', isError: false } as AgentEvent;

    it('is kept as far as it was streamed when its turn ends', async () => {
      const { control } = await startSession('part-stop');
      await sessionManager.sendMessage('part-stop', 'go');
      control.emitEvent({ type: 'partial_text', text: 'Half ' });
      control.emitEvent({ type: 'partial_text', text: 'a sentence' });
      await processed();
      await sessionManager.interruptQuery('part-stop');
      control.emitEvent({ ...stoppedResult });
      await vi.waitFor(() => expect(types('part-stop')).toContain('result'));

      expect(kept('part-stop')).toMatchObject([{ type: 'user_message' }, unfinished('Half a sentence'), { type: 'result' }]);
      await destroy('part-stop');
    });

    it('comes before the message sent after the stop, and the whole one takes its place if it comes after all', async () => {
      const { win, control } = await startSession('part-late');
      await sessionManager.sendMessage('part-late', 'go');
      control.emitEvent({ type: 'partial_text', text: 'Half ' });
      await processed();
      await sessionManager.interruptQuery('part-late');
      control.emitEvent({ type: 'partial_text', text: 'a sent' });
      await processed();
      await sessionManager.sendMessage('part-late', 'and this');
      expect(kept('part-late')).toMatchObject([{ type: 'user_message' }, unfinished('Half a sent'), { type: 'user_message', text: 'and this' }]);
      const at = sessionManager.getEventHistory('part-late').findIndex((e) => e.type === 'assistant_text');

      const whole = { type: 'assistant_text', text: 'Half a sentence', uuid: 'w1' } as const;
      control.emitEvent({ ...whole });
      await processed();
      expect(kept('part-late')).toMatchObject([{ type: 'user_message' }, whole, { type: 'user_message', text: 'and this' }]);
      expect(kept('part-late')[1]).not.toHaveProperty('unfinished');
      expect(win._send.mock.calls.at(-1)?.slice(1)).toEqual([whole, at]);

      // The next reply is its own, even one that starts the same.
      control.emitEvent({ type: 'partial_text', text: 'Half a sentence more' });
      control.emitEvent({ type: 'assistant_text', text: 'Half a sentence more', uuid: 'w2' });
      await processed();
      expect(kept('part-late').at(-1)).toMatchObject({ uuid: 'w2' });
      await destroy('part-late');
    });

    it('stays with its turn when the next message goes while the files that made are still being listed', async () => {
      let listed!: () => void;
      turnFiles.listing = new Promise<void>((r) => { listed = r; });
      const { control } = await startSession('part-listing');
      await sessionManager.sendMessage('part-listing', 'go');
      control.emitEvent({ type: 'partial_text', text: 'First half' });
      control.emitEvent({ ...stoppedResult, isError: true } as AgentEvent);
      await vi.waitFor(() => expect(turnFiles.instances[0]?.finished).toBe(true));
      await sessionManager.sendMessage('part-listing', 'next');
      listed();
      await vi.waitFor(() => expect(types('part-listing')).toContain('result'));
      control.emitEvent({ type: 'partial_text', text: 'Second half' });
      await processed();
      await sessionManager.interruptQuery('part-listing');
      control.emitEvent({ ...stoppedResult });
      await vi.waitFor(() => expect(types('part-listing').filter((t) => t === 'result')).toHaveLength(2));

      expect(kept('part-listing').filter((e) => e.type !== 'result')).toMatchObject([
        { type: 'user_message', text: 'go' }, unfinished('First half'), { type: 'user_message', text: 'next' }, unfinished('Second half'),
      ]);
      await destroy('part-listing');
    });

    it("doesn't take the next reply for the rest of a stopped one it starts like", async () => {
      const { control } = await startSession('part-next');
      await sessionManager.sendMessage('part-next', 'go');
      control.emitEvent({ type: 'partial_text', text: "I'll" });
      await processed();
      await sessionManager.interruptQuery('part-next');
      await sessionManager.sendMessage('part-next', 'and this');
      control.emitEvent({ type: 'partial_text', text: "I'll do it" });
      control.emitEvent({ type: 'assistant_text', text: "I'll do it", uuid: 'w2' });
      await processed();

      expect(kept('part-next')).toMatchObject([{ type: 'user_message' }, unfinished("I'll"), { type: 'user_message' }, { uuid: 'w2' }]);
      await destroy('part-next');
    });

    it('is left out when the whole one came before the end, or it holds nothing', async () => {
      const { control } = await startSession('part-whole');
      control.emitEvent({ type: 'partial_text', text: 'All of' });
      control.emitEvent({ type: 'assistant_text', text: 'All of it', uuid: 'w1' });
      control.emitEvent({ ...stoppedResult });
      control.emitEvent({ type: 'partial_text', text: '\n\n' });
      control.emitEvent({ ...stoppedResult });
      await vi.waitFor(() => expect(types('part-whole').filter((t) => t === 'result')).toHaveLength(2));

      expect(types('part-whole')).toEqual(['assistant_text', 'result', 'result']);
      await destroy('part-whole');
    });

    it("is kept when the agent's process goes, ahead of why", async () => {
      const { control } = await startSession('part-crash');
      await sessionManager.sendMessage('part-crash', 'go');
      control.emitEvent({ type: 'partial_text', text: 'Half' });
      await processed();
      control.error(new Error('agent crashed'));
      await vi.waitFor(() => expect(types('part-crash')).toContain('process_exit'));

      expect(kept('part-crash')).toMatchObject([{ type: 'user_message' }, unfinished('Half'), { type: 'error' }, { type: 'process_exit' }]);
      await destroy('part-crash');
    });

    it('is kept when Grove Bench quits, or Windows ends its session', async () => {
      const a = await startSession('part-quit');
      await sessionManager.sendMessage('part-quit', 'go');
      a.control.emitEvent({ type: 'partial_text', text: 'Half' });
      const b = await startSession('part-windows');
      await sessionManager.sendMessage('part-windows', 'go');
      b.control.emitEvent({ type: 'partial_text', text: 'Half' });
      await processed();
      const histories = ['part-quit', 'part-windows'].map((id) => sessionManager.getSession(id)!.eventHistory);

      sessionManager.noteWorking();
      await sessionManager.closeSession('part-quit', 'quit');
      sessionManager.endWithWindows();

      for (const history of histories) expect(history.slice(-3)).toMatchObject([unfinished('Half'), { type: 'turn_cut_off' }, { type: 'process_exit' }]);
      await destroy('part-windows');
    });

    it('goes with the turns a rewind or a /clear takes away', async () => {
      const { control } = await startSession('part-rewind');
      await sessionManager.sendMessage('part-rewind', 'go');
      const asked = kept('part-rewind')[0] as { uuid: string };
      control.emitEvent({ type: 'partial_text', text: 'Half' });
      await processed();
      await sessionManager.rewindFiles('part-rewind', asked.uuid);

      expect(types('part-rewind')).not.toContain('assistant_text');
      await destroy('part-rewind');
    });
  });

  // Every status goes on its own channel (sendStatus), so each must send what
  // the thread holds first.

  /** Text the thread holds as if just streamed, for a status no agent event
   *  can come before. */
  const hold = (id: string, text: string) =>
    sessionManager.getSession(id)!.streamDeltas!.add({ type: 'partial_text', text });

  /** Wait for `done` without moving the faked clock (vi.waitFor would). */
  async function until(done: () => boolean) {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setImmediate(r));
    expect(done()).toBe(true);
  }

  /** `delta` went out once, ahead of the last `status` sent. */
  function expectSentBefore(win: ReturnType<typeof makeMockWindow>, delta: string, status: string) {
    const after = sent(win);
    expect(deltasSent(win)).toEqual([delta]);
    expect(after.indexOf(delta)).toBeLessThan(after.lastIndexOf(`status:${status}`));
  }

  it('sends what is held before the thread reports it is running', async () => {
    const { win, control } = await startSession('stream-init');
    holdTimers();

    control.emitEvent({ type: 'partial_thinking', text: 'warming up' });
    control.emitEvent({ type: 'system_init', sessionId: 'provider-1', model: 'mock-model', tools: [] });
    await until(() => sent(win).includes('status:running'));

    expectSentBefore(win, 'partial_thinking:warming up', 'running');
    await destroy('stream-init');
  });

  it('sends what the agent streamed while being put to sleep before the thread reports it is awake', async () => {
    mockAdapter.pid = 7200;
    const { win, control } = await startSession('stream-wake', { running: true });
    let releaseKill!: () => void;
    agentTree.kill.mockImplementationOnce(() => new Promise<void>((r) => { releaseKill = () => r(); }));
    holdTimers();

    const sleeping = sessionManager.sleepSession('stream-wake');
    // Still being killed, so it can stream a little more.
    control.emitEvent({ type: 'partial_thinking', text: 'last thought' });
    await processed();
    expect(deltasSent(win)).toEqual([]);

    sessionManager.wakeSession('stream-wake');
    expectSentBefore(win, 'partial_thinking:last thought', 'running');

    releaseKill();
    await sleeping;
    await destroy('stream-wake');
  });

  it('sends what is held before a failed start reports the error', async () => {
    let failStart!: () => void;
    mockAdapter.start = vi.fn(() => new Promise<never>((_, reject) => { failStart = () => reject(new Error('spawn failed')); }));
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'stream-start-error', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.start).toHaveBeenCalled());
    holdTimers();

    hold('stream-start-error', 'early words');
    failStart();
    await until(() => sent(win).includes('status:error'));

    expectSentBefore(win, 'partial_text:early words', 'error');
    await destroy('stream-start-error');
  });

  it('sends what is held before a failed restart reports the error', async () => {
    let openGate!: () => void;
    mockAdapter.startGate = new Promise<void>((r) => { openGate = r; });
    const win = makeMockWindow();
    await sessionManager.createSession({
      id: 'stream-restart-error', branch: 'main', cwd: '/repo', repoPath: '/repo', window: win, adapterType: 'mock',
    });
    await vi.waitFor(() => expect(mockAdapter.startCallCount).toBe(1));
    // A stop while the agent starts restarts it once it is up: that fails.
    await sessionManager.stopQuery('stream-restart-error');
    mockAdapter.start = vi.fn(async () => { throw new Error('spawn failed'); });
    holdTimers();

    hold('stream-restart-error', 'before the restart');
    openGate();
    await until(() => sent(win).includes('status:error'));

    expectSentBefore(win, 'partial_text:before the restart', 'error');
    await destroy('stream-restart-error');
  });

  it('sends what is held before a failed wake reports the error', async () => {
    const { win } = await startSession('stream-wake-error', { running: true });
    await sessionManager.sleepSession('stream-wake-error');
    mockAdapter.start = vi.fn(async () => { throw new Error('spawn failed'); });
    holdTimers();

    sessionManager.wakeSession('stream-wake-error');
    hold('stream-wake-error', 'while waking');
    await until(() => sent(win).includes('status:error'));

    expectSentBefore(win, 'partial_text:while waking', 'error');
    await destroy('stream-wake-error');
  });

  it('sends what is held before the health check reports the thread stopped', async () => {
    const { win } = await startSession('stream-health', { running: true });
    holdTimers();
    // Its query died without a word, e.g. while the PC was asleep.
    sessionManager.getSession('stream-health')!.queryHandle = null;

    hold('stream-health', 'unfinished');
    sessionManager.healthCheckAll();

    expectSentBefore(win, 'partial_text:unfinished', 'stopped');
    await destroy('stream-health');
  });
});
