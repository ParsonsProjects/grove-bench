import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import MemoryToast from './MemoryToast.svelte';
import { memoryStore } from '../stores/memory.svelte.js';

afterEach(() => {
  cleanup();
  memoryStore.toast = null;
  vi.restoreAllMocks();
});

describe('MemoryToast', () => {
  it('offers the compaction result to review, and no undo a stray key could press', async () => {
    const review = vi.spyOn(memoryStore, 'reviewCompaction').mockImplementation(() => {});
    memoryStore.toast = { kind: 'success', message: 'Compacted 3 files', repo: '/repo', review: true };
    render(MemoryToast);
    expect(screen.queryByRole('button', { name: /undo/i })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(review).toHaveBeenCalledOnce();
  });

  it('has no Review on other messages', () => {
    memoryStore.toast = { kind: 'info', message: 'Compaction cancelled', repo: '/repo' };
    render(MemoryToast);
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
  });
});
