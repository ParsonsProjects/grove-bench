import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';
import FileOpBlock from './FileOpBlock.svelte';
import { store } from '../stores/sessions.svelte.js';

afterEach(cleanup);

describe('FileOpBlock', () => {
  it('shows why a read failed when asked', async () => {
    const call = { sessionId: 's1', toolName: 'Read', view: { kind: 'read' as const, path: 'src/gone.ts' }, pending: false, isError: true };
    const { rerender } = render(FileOpBlock, { ...call, result: 'File does not exist.' });
    expect(screen.getByText('error')).toBeInTheDocument();
    expect(screen.queryByText('File does not exist.')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: /^show/ }));
    expect(screen.getByText('File does not exist.')).toBeInTheDocument();
    // One that failed without a word has nothing to show.
    await rerender({ ...call, result: undefined });
    expect(screen.queryByRole('button', { name: /^(show|hide)/ })).toBeNull();
  });

  it("says why a file can't be opened in the editor", async () => {
    vi.mocked(window.groveBench.openInEditor).mockRejectedValueOnce(new Error("Error invoking remote method 'x': Error: Could not open the file: it is gone."));
    render(FileOpBlock, { sessionId: 's1', toolName: 'Read', view: { kind: 'read' as const, path: 'src/gone.ts' }, pending: false });
    await fireEvent.click(screen.getByTitle('Open in editor'));
    await vi.waitFor(() => expect(store.error).toBe('Could not open the file: it is gone.'));
    store.clearError();
  });
});
