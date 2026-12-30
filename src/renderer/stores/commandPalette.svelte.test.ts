import { afterEach, describe, expect, it, vi } from 'vitest';
import { localStorageMock } from '../__mocks__/setup.js';

const KEY = 'grove-bench:recent-commands';

/** The store as a new run of the app makes it. */
async function restart() {
  vi.resetModules();
  return (await import('./commandPalette.svelte.js')).commandPaletteStore;
}

afterEach(() => localStorageMock.removeItem(KEY));

describe('recent commands', () => {
  it('are kept across restarts, newest first and each once', async () => {
    const store = await restart();
    for (const id of ['a', 'b', 'a']) store.ran(id);
    expect((await restart()).recent).toEqual(['a', 'b']);
  });

  it('are a limited number', async () => {
    const store = await restart();
    for (let i = 0; i < 30; i++) store.ran(`c${i}`);
    expect(store.recent).toHaveLength(20);
    expect(store.recent[0]).toBe('c29');
  });

  it('start empty from saved data that makes no sense', async () => {
    for (const [saved, recent] of [['{oops', []], ['{"a":1}', []], ['null', []], ['["a",2,null,"a","b"]', ['a', 'b']]] as const) {
      localStorageMock.setItem(KEY, saved);
      expect((await restart()).recent).toEqual(recent);
    }
  });

  it('still work when storage does not', async () => {
    const store = await restart();
    localStorageMock.setItem.mockImplementationOnce(() => { throw new Error('full'); });
    store.ran('a');
    expect(store.recent).toEqual(['a']);
  });
});
