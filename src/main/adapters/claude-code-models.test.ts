import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../logger.js', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

/** models.dev as a test sets it: `provider:model` → its details. */
const modelsDev = vi.hoisted(() => ({
  models: new Map<string, { context?: number }>(),
  listeners: new Set<() => void>(),
}));
vi.mock('../catalogs.js', () => ({
  catalogs: {
    models: () => {
      const data: Record<string, Record<string, { context?: number }>> = {};
      for (const [key, details] of modelsDev.models) {
        const [provider, id] = key.split(':');
        (data[provider] ??= {})[id] = details;
      }
      return data;
    },
    onChange: (listener: () => void) => {
      modelsDev.listeners.add(listener);
      return () => modelsDev.listeners.delete(listener);
    },
  },
}));

import { ClaudeCodeAdapter, DEFAULT_EFFORT, modelsFromSdk, parseLearnedModels, type ModelCatalogStore } from './claude-code.js';
import { CONTROL_IDS } from '../../shared/types.js';

/** What the bundled CLI (agent SDK 0.3.281) returned from `supportedModels()`
 *  for an API-key account, captured from a real run. */
const SDK_ROWS = [
  { value: 'default', resolvedModel: 'claude-sonnet-5', displayName: 'Default (recommended)', description: 'Sonnet 5 · Efficient for routine tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAdaptiveThinking: true, supportsAutoMode: true },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet', description: 'Sonnet 5 · Efficient for routine tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAdaptiveThinking: true, supportsAutoMode: true },
  { value: 'claude-fable-5-2', resolvedModel: 'claude-fable-5-2', displayName: 'Fable', description: 'Fable 5.2 · Most capable for your hardest and longest-running tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAdaptiveThinking: true, supportsAutoMode: true },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAdaptiveThinking: true, supportsFastMode: true, supportsAutoMode: true },
  { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers' },
] as const;

function memoryStore(initial: unknown = null): ModelCatalogStore & { saved: unknown[] } {
  const saved: unknown[] = [];
  return {
    saved,
    load: () => initial,
    save: (_id, models) => { saved.push(models); },
  };
}

describe('modelsFromSdk()', () => {
  const models = modelsFromSdk(SDK_ROWS as never);

  it('keeps one row per concrete model, Opus first, without the "default" row', () => {
    expect(models.map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-5', 'claude-fable-5-2', 'claude-haiku-4-5-20251001']);
  });

  it('puts Opus 5.6 first, so it is the default, from the rows Claude Code 2.1.356 returns', () => {
    const caps = { supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAdaptiveThinking: true, supportsAutoMode: true };
    const listed = modelsFromSdk([
      { value: 'default', resolvedModel: 'claude-sonnet-5-6', displayName: 'Default (recommended)', description: 'Sonnet 5.6 · Most efficient for simpler tasks', ...caps },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet', description: 'Sonnet 5.6 · Most efficient for simpler tasks', ...caps },
      { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus', description: 'Opus 5.6 · For complex work and everyday tasks', ...caps },
    ] as never);
    expect(listed.map((m) => [m.id, m.label])).toEqual([['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6']]);
    // Opus 5.6's row has no fast mode, unlike Opus 5.5's.
    expect(listed[0].fastMode).toBe(false);
  });

  it('labels each model with its version, not just its family', () => {
    expect(models.map((m) => m.label)).toEqual(['Opus 5.5', 'Sonnet 5', 'Fable 5.2', 'Haiku 4.5']);
  });

  it('records aliases only where the SDK used one', () => {
    expect(models.map((m) => m.alias)).toEqual(['opus', 'sonnet', undefined, 'haiku']);
  });

  it('carries the capabilities the SDK reports, treating an omitted flag as unsupported', () => {
    const opus = models[0];
    expect(opus).toMatchObject({ fastMode: true, autoMode: true, adaptiveThinking: true, effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] });
    const haiku = models[3];
    expect(haiku).toMatchObject({ fastMode: false, autoMode: false, adaptiveThinking: false, effortLevels: [] });
  });

  it('falls back to the display name when the description has no version', () => {
    const [m] = modelsFromSdk([{ value: 'claude-x', displayName: 'X Model', description: 'Something' }] as never);
    expect(m.label).toBe('X Model');
  });
});

describe('parseLearnedModels()', () => {
  it('accepts a saved list and rejects anything malformed or empty', () => {
    const good = modelsFromSdk(SDK_ROWS as never);
    expect(parseLearnedModels(JSON.parse(JSON.stringify(good)))).toEqual(good);
    expect(parseLearnedModels([{ id: 'x' }])).toBeNull();
    expect(parseLearnedModels([])).toBeNull();
    expect(parseLearnedModels(null)).toBeNull();
  });
});

describe('ClaudeCodeAdapter model list', () => {
  beforeEach(() => {
    modelsDev.models.clear();
    modelsDev.listeners.clear();
  });

  it('has no list until the SDK reports one, and sends background tasks to the Haiku alias', () => {
    const adapter = new ClaudeCodeAdapter(memoryStore());
    expect(adapter.getModels()).toEqual([]);
    expect(adapter.backgroundModel).toBe('haiku');
  });

  it('switches to the SDK list, saves it and tells listeners once', () => {
    modelsDev.models.set('anthropic:claude-opus-5-5', { context: 1_000_000 });
    modelsDev.models.set('anthropic:claude-haiku-4-5-20251001', { context: 200_000 });
    const store = memoryStore();
    const adapter = new ClaudeCodeAdapter(store);
    const listener = vi.fn();
    adapter.onModelsChanged(listener);

    expect(adapter.learnModels(SDK_ROWS as never)).toBe(true);
    // Context sizes from models.dev; the models Grove sends the 1M beta for
    // count as 1M without it.
    expect(adapter.getModels()).toEqual([
      { id: 'claude-opus-5-5', label: 'Opus 5.5', family: 'Claude', contextWindow: 1_000_000 },
      { id: 'claude-sonnet-5', label: 'Sonnet 5', family: 'Claude', contextWindow: 1_000_000 },
      { id: 'claude-fable-5-2', label: 'Fable 5.2', family: 'Claude', contextWindow: 1_000_000 },
      { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', family: 'Claude', contextWindow: 200_000 },
    ]);
    expect(store.saved).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(1);

    // The same list again changes nothing.
    expect(adapter.learnModels(SDK_ROWS as never)).toBe(false);
    expect(store.saved).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('starts from the list cached by an earlier run', () => {
    const cached = modelsFromSdk(SDK_ROWS as never);
    const adapter = new ClaudeCodeAdapter(memoryStore(JSON.parse(JSON.stringify(cached))));
    expect(adapter.getModels().map((m) => m.id)).toEqual(cached.map((m) => m.id));
  });

  it('ignores a malformed cache', () => {
    const adapter = new ClaudeCodeAdapter(memoryStore([{ nonsense: true }]));
    expect(adapter.getModels()).toEqual([]);
  });

  it('keeps the list it has when the SDK reports nothing usable', () => {
    const adapter = new ClaudeCodeAdapter(memoryStore());
    expect(adapter.learnModels([{ value: 'default', resolvedModel: 'claude-sonnet-5', displayName: 'Default', description: '' }] as never)).toBe(false);
    expect(adapter.getModels()).toEqual([]);
  });

  it("follows the SDK's current Haiku for background tasks", () => {
    const adapter = new ClaudeCodeAdapter(memoryStore());
    adapter.learnModels([...SDK_ROWS.slice(0, 4), { value: 'haiku', resolvedModel: 'claude-haiku-5', displayName: 'Haiku', description: 'Haiku 5 · Fastest' }] as never);
    expect(adapter.backgroundModel).toBe('claude-haiku-5');
  });

  it("reads models.dev's Anthropic entries only, also under the id without its date", () => {
    // Another provider's limit for the same id isn't Anthropic's.
    modelsDev.models.set('gateway:claude-haiku-4-5-20251001', { context: 64_000 });
    const adapter = new ClaudeCodeAdapter(memoryStore());
    adapter.learnModels(SDK_ROWS as never);
    const haiku = () => adapter.getModels().find((m) => m.id === 'claude-haiku-4-5-20251001');
    expect(haiku()?.contextWindow).toBeUndefined();
    modelsDev.models.set('anthropic:claude-haiku-4-5', { context: 200_000 });
    expect(haiku()?.contextWindow).toBe(200_000);
  });

  it('tells listeners when models.dev changes a size it shows, and only then', () => {
    const adapter = new ClaudeCodeAdapter(memoryStore());
    adapter.learnModels(SDK_ROWS as never);
    const listener = vi.fn();
    const stop = adapter.onModelsChanged(listener);
    // A catalogs update that changes no size shown (the ACP registry's).
    for (const l of modelsDev.listeners) l();
    expect(listener).not.toHaveBeenCalled();
    modelsDev.models.set('anthropic:claude-haiku-4-5-20251001', { context: 200_000 });
    for (const l of modelsDev.listeners) l();
    expect(listener).toHaveBeenCalledOnce();
    // The last listener gone, it stops listening to catalogs.
    stop();
    expect(modelsDev.listeners.size).toBe(0);
  });

  it("doesn't pass on a listener's error", () => {
    const adapter = new ClaudeCodeAdapter(memoryStore());
    const after = vi.fn();
    adapter.onModelsChanged(() => { throw new Error('window gone'); });
    adapter.onModelsChanged(after);
    expect(() => adapter.learnModels(SDK_ROWS as never)).not.toThrow();
    expect(after).toHaveBeenCalledOnce();
  });
});

describe('ClaudeCodeAdapter context windows from turns', () => {
  beforeEach(() => {
    modelsDev.models.clear();
  });

  it("records each listed model's reported window, which wins over models.dev, and saves it", () => {
    modelsDev.models.set('anthropic:claude-opus-5-5', { context: 2_000_000 });
    const store = memoryStore();
    const adapter = new ClaudeCodeAdapter(store);
    adapter.learnModels(SDK_ROWS as never);
    const listener = vi.fn();
    adapter.onModelsChanged(listener);

    // Keys as the CLI writes them: suffixed, or another provider's id with
    // the canonical (pricing) id, which drops the date.
    expect(adapter.learnContextWindows({
      'claude-opus-5-5[1m]': { contextWindow: 1_000_000 },
      'us.anthropic.claude-haiku-4-5-20251001-v1:0': { contextWindow: 200_000, canonicalModel: 'claude-haiku-4-5' },
      'claude-sonnet-5': { contextWindow: 500_000, canonicalModel: 'claude-sonnet-5' },
    })).toBe(true);
    const windows = Object.fromEntries(adapter.getModels().map((m) => [m.id, m.contextWindow]));
    expect(windows).toEqual({ 'claude-opus-5-5': 1_000_000, 'claude-sonnet-5': 500_000, 'claude-fable-5-2': 1_000_000, 'claude-haiku-4-5-20251001': 200_000 });
    expect(listener).toHaveBeenCalledOnce();
    expect(parseLearnedModels(store.saved.at(-1))?.find((m) => m.id === 'claude-opus-5-5')?.contextWindow).toBe(1_000_000);
  });

  it('changes nothing for the same windows, unlisted models or unusable values', () => {
    const store = memoryStore();
    const adapter = new ClaudeCodeAdapter(store);
    adapter.learnModels(SDK_ROWS as never);
    adapter.learnContextWindows({ 'claude-sonnet-5': { contextWindow: 1_000_000 } });
    const saves = store.saved.length;

    expect(adapter.learnContextWindows({ 'claude-sonnet-5': { contextWindow: 1_000_000 } })).toBe(false);
    expect(adapter.learnContextWindows({ 'claude-unknown-1': { contextWindow: 500_000 } })).toBe(false);
    // An id that only starts with a listed id (Sonnet 5) isn't that model.
    expect(adapter.learnContextWindows({ 'claude-sonnet-5-5': { contextWindow: 500_000, canonicalModel: 'claude-sonnet-5-5' } })).toBe(false);
    expect(adapter.learnContextWindows({ 'claude-opus-5-5': { contextWindow: 0 } })).toBe(false);
    expect(adapter.learnContextWindows({ 'claude-opus-5-5': {} })).toBe(false);
    expect(store.saved).toHaveLength(saves);
  });

  it('records nothing before there is a list', () => {
    const adapter = new ClaudeCodeAdapter(memoryStore());
    expect(adapter.learnContextWindows({ 'claude-opus-5-5': { contextWindow: 1_000_000 } })).toBe(false);
  });

  it('keeps the recorded windows when the SDK reports its list again', () => {
    const adapter = new ClaudeCodeAdapter(memoryStore());
    adapter.learnModels(SDK_ROWS as never);
    adapter.learnContextWindows({ 'claude-opus-5-5': { contextWindow: 1_000_000 } });
    // A new run's list: the same models, Sonnet dropped.
    expect(adapter.learnModels(SDK_ROWS.filter((r) => r.value !== 'sonnet' && r.value !== 'default') as never)).toBe(true);
    expect(adapter.getModels().find((m) => m.id === 'claude-opus-5-5')?.contextWindow).toBe(1_000_000);
  });
});

describe('ClaudeCodeAdapter models the SDK stops listing', () => {
  const caps = { supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAdaptiveThinking: true, supportsAutoMode: true };
  const NEWER_ROWS = [
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet', description: 'Sonnet 5.6 · Most efficient for simpler tasks', ...caps },
    { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus', description: 'Opus 5.6 · For complex work and everyday tasks', ...caps },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku 5.5 · Fastest for quick answers', ...caps },
  ];
  /** An upgrade: the list an earlier version saved, then the newer rows. */
  function upgraded() {
    const store = memoryStore(JSON.parse(JSON.stringify(modelsFromSdk(SDK_ROWS as never))));
    const adapter = new ClaudeCodeAdapter(store);
    const before = adapter.getControls('claude-opus-5-5');
    adapter.learnModels(NEWER_ROWS as never);
    return { store, adapter, before };
  }

  it('offers only the current models, and defaults to them', () => {
    const { adapter } = upgraded();
    expect(adapter.getModels().map((m) => m.id)).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']);
    expect(adapter.backgroundModel).toBe('claude-haiku-5-5');
  });

  it('keeps the controls of a thread still on an older model, across restarts too', () => {
    const { store, adapter, before } = upgraded();
    expect(before.map((d) => d.id)).toEqual([CONTROL_IDS.permissionMode, CONTROL_IDS.effort, CONTROL_IDS.speed]);
    expect(adapter.getControls('claude-opus-5-5')).toEqual(before);

    const restarted = new ClaudeCodeAdapter(memoryStore(JSON.parse(JSON.stringify(store.saved.at(-1)))));
    expect(restarted.getControls('claude-opus-5-5')).toEqual(before);
    expect(restarted.getModels().map((m) => m.id)).not.toContain('claude-opus-5-5');
    // The same rows again change nothing.
    expect(restarted.learnModels(NEWER_ROWS as never)).toBe(false);
  });

  it('offers a model again once the SDK lists it again', () => {
    const { adapter } = upgraded();
    adapter.learnModels(SDK_ROWS as never);
    expect(adapter.getModels().map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-5', 'claude-fable-5-2', 'claude-haiku-4-5-20251001']);
    expect(adapter.getControls('claude-opus-5-6').map((d) => d.id)).toContain(CONTROL_IDS.effort);
  });
});

describe('ClaudeCodeAdapter controls from the SDK list', () => {
  const adapter = new ClaudeCodeAdapter(memoryStore());
  adapter.learnModels(SDK_ROWS as never);
  const control = (model: string, id: string) => adapter.getControls(model).find((d) => d.id === id);

  it('offers Default, then every effort level the SDK reports', () => {
    const effort = control('claude-sonnet-5', CONTROL_IDS.effort)!;
    expect(effort.options.map((o) => o.value)).toEqual([DEFAULT_EFFORT, 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  it("starts effort on Default, which leaves it to the model's own default", () => {
    expect(control('claude-opus-5-5', CONTROL_IDS.effort)!.default).toBe(DEFAULT_EFFORT);
    expect(control('claude-sonnet-5', CONTROL_IDS.effort)!.default).toBe(DEFAULT_EFFORT);
  });

  it('offers fast mode and auto mode only where the SDK says so', () => {
    expect(control('claude-opus-5-5', CONTROL_IDS.speed)).toBeDefined();
    expect(control('claude-sonnet-5', CONTROL_IDS.speed)).toBeUndefined();
    const haikuModes = control('claude-haiku-4-5-20251001', CONTROL_IDS.permissionMode)!.options.map((o) => o.value);
    expect(haikuModes).not.toContain('auto');
  });

  it('gives Haiku no effort control and fixed thinking levels', () => {
    expect(control('claude-haiku-4-5-20251001', CONTROL_IDS.effort)).toBeUndefined();
    expect(control('claude-haiku-4-5-20251001', CONTROL_IDS.thinking)!.options.map((o) => o.value)).toEqual(['off', 'low', 'medium', 'high']);
  });

  it('matches a dated model id to its SDK row', () => {
    expect(control('claude-opus-5-5-20260901', CONTROL_IDS.speed)).toBeDefined();
  });
});
