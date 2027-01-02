import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { sessionPreviewStore } from './sessionPreviews.svelte.js';

const preview = { firstPrompt: 'Fix it', lastText: 'Fixed' };

beforeEach(() => {
  vi.useFakeTimers();
  mockGroveBench.getSessionPreviews.mockReset().mockResolvedValue({});
  sessionPreviewStore.previews = {};
});

afterEach(() => {
  for (const id of ['a', 'b']) sessionPreviewStore.invalidate(id);
  mockGroveBench.getSessionPreviews.mockReset().mockResolvedValue({});
  vi.useRealTimers();
});

describe('sessionPreviewStore', () => {
  it('asks again later for a preview main left out, not each time it is asked', async () => {
    mockGroveBench.getSessionPreviews.mockResolvedValueOnce({ b: preview });
    await sessionPreviewStore.ensure(['a', 'b']);
    expect(sessionPreviewStore.get('a')).toBeNull();
    expect(sessionPreviewStore.get('b')).toEqual(preview);

    await sessionPreviewStore.ensure(['a', 'b']);
    expect(mockGroveBench.getSessionPreviews).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    mockGroveBench.getSessionPreviews.mockResolvedValueOnce({ a: preview });
    await sessionPreviewStore.ensure(['a', 'b']);
    expect(mockGroveBench.getSessionPreviews).toHaveBeenLastCalledWith(['a']);
    expect(sessionPreviewStore.get('a')).toEqual(preview);
    vi.advanceTimersByTime(60_000);
    await sessionPreviewStore.ensure(['a', 'b']);
    expect(mockGroveBench.getSessionPreviews).toHaveBeenCalledTimes(2);
  });

  it('keeps the preview it has until there is a newer one', async () => {
    sessionPreviewStore.previews = { a: preview };
    expect(await sessionPreviewStore.refresh('a')).toBe(false);
    expect(sessionPreviewStore.get('a')).toEqual(preview);

    const newer = { ...preview, lastText: 'Fixed them all' };
    mockGroveBench.getSessionPreviews.mockResolvedValueOnce({ a: newer });
    expect(await sessionPreviewStore.refresh('a')).toBe(true);
    expect(sessionPreviewStore.get('a')).toEqual(newer);
  });
});
