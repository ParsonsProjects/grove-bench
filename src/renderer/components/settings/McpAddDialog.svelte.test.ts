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

  it('keeps the box for a name while one is typed for a config without', async () => {
    const addMany = vi.spyOn(mcpConfigStore, 'addMany').mockResolvedValue(['my-server']);
    render(McpAddDialog, { projectItems: createRawSnippet(() => ({ render: () => '<div></div>' })), onclose: () => {}, onadded: () => {} });
    await fireEvent.click(screen.getByRole('radio', { name: 'Paste JSON' }));
    await fireEvent.input(await screen.findByLabelText('JSON config'), { target: { value: '{"command":"npx"}' } });
    const box = await screen.findByLabelText('Name');
    box.focus();
    await fireEvent.input(box, { target: { value: 'm' } });
    expect(screen.getByRole('list', { name: 'Servers found' })).toHaveTextContent('m · stdio');
    expect(box).toBeInTheDocument();
    expect(box).toHaveFocus();
    await fireEvent.input(box, { target: { value: 'my-server' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    await waitFor(() => expect(addMany).toHaveBeenCalledWith([expect.objectContaining({ name: 'my-server', commandOrUrl: 'npx' })]), { timeout: 5000 });
  });

  it('says before adding what of a config is left out, and that one turned off there is added turned on', async () => {
    const addMany = vi.spyOn(mcpConfigStore, 'addMany').mockResolvedValue(['a', 'b']);
    render(McpAddDialog, { projectItems: createRawSnippet(() => ({ render: () => '<div></div>' })), onclose: () => {}, onadded: () => {} });
    await fireEvent.click(screen.getByRole('radio', { name: 'Paste JSON' }));
    const value = JSON.stringify({ mcpServers: { a: { command: 'npx', cwd: 'C:\\work', oauth: {}, disabled: true }, b: { command: 'npx' } } });
    await fireEvent.input(await screen.findByLabelText('JSON config'), { target: { value } });
    const [a, b] = await screen.findAllByRole('listitem');
    expect(a).toHaveTextContent('Left out: cwd, oauth');
    expect(a).toHaveTextContent('Turned off in this config');
    expect(b).not.toHaveTextContent(/left out|turned off/i);
    await fireEvent.click(screen.getByRole('button', { name: 'Add 2 servers' }));
    const sent = { transport: 'stdio', commandOrUrl: 'npx', scope: 'user', cwd: undefined };
    await waitFor(() => expect(addMany).toHaveBeenCalledWith([{ name: 'a', ...sent }, { name: 'b', ...sent }]), { timeout: 5000 });
  });

  it("says before adding that a VS Code config's inputs are lost, and which value is still to fill in", async () => {
    render(McpAddDialog, { projectItems: createRawSnippet(() => ({ render: () => '<div></div>' })), onclose: () => {}, onadded: () => {} });
    await fireEvent.click(screen.getByRole('radio', { name: 'Paste JSON' }));
    const value = JSON.stringify({ inputs: [{ id: 'key', type: 'promptString' }], servers: { gh: { url: 'https://g.example/mcp', headers: { Authorization: 'Bearer ${input:key}' } }, b: { command: 'npx' } } });
    await fireEvent.input(await screen.findByLabelText('JSON config'), { target: { value } });
    const [gh, b] = await screen.findAllByRole('listitem');
    expect(gh).toHaveTextContent('Put the value itself in place of ${input:key}');
    expect(b).not.toHaveTextContent('Put the value');
    expect(screen.getByText(/can't ask for this config's/)).toHaveTextContent("Left out: inputs. Grove Bench can't ask for this config's inputs, as VS Code does.");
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
