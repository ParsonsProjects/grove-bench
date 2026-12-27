import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { createRawSnippet } from 'svelte';
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/svelte';

import McpAddDialog from './McpAddDialog.svelte';
import { mcpConfigStore } from '../../stores/mcpConfig.svelte.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('McpAddDialog', () => {
  it('keeps an argument in quotes whole, spaces and all', async () => {
    const add = vi.spyOn(mcpConfigStore, 'add').mockResolvedValue(true);
    render(McpAddDialog, { projectItems: createRawSnippet(() => ({ render: () => '<div></div>' })), onclose: () => {}, onadded: () => {} });
    await fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'files' } });
    await fireEvent.input(screen.getByLabelText('Command'), { target: { value: 'npx' } });
    await fireEvent.input(screen.getByLabelText('Arguments'), { target: { value: '-y server-files "C:\\My Files"' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    await waitFor(() => expect(add).toHaveBeenCalledWith(expect.objectContaining({ commandOrUrl: 'npx', args: ['-y', 'server-files', 'C:\\My Files'] })));
  });
});
