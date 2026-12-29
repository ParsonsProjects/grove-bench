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

  it('asks before Escape drops what was typed; a second Escape keeps it', async () => {
    const onclose = vi.fn();
    render(McpAddDialog, { projectItems: createRawSnippet(() => ({ render: () => '<div></div>' })), onclose, onadded: () => {} });
    const command = screen.getByLabelText('Command');
    await fireEvent.input(command, { target: { value: 'npx' } });
    command.focus();
    const escape = () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await escape();
    expect(onclose).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('Discard what you typed?');
    await escape();
    await waitFor(() => expect(command).toHaveFocus());
    expect(command).toHaveValue('npx');
    await escape();
    await fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape at once when nothing was typed', async () => {
    const onclose = vi.fn();
    render(McpAddDialog, { projectItems: createRawSnippet(() => ({ render: () => '<div></div>' })), onclose, onadded: () => {} });
    await fireEvent.keyDown(screen.getByLabelText('Command'), { key: 'Escape' });
    await waitFor(() => expect(onclose).toHaveBeenCalledTimes(1));
  });
});
