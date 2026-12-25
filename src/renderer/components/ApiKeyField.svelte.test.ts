import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';

import '../__mocks__/setup.js';
import ApiKeyField from './ApiKeyField.svelte';
import { store } from '../stores/sessions.svelte.js';
import { prerequisitesStore } from '../stores/prerequisites.svelte.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); store.prerequisites = null; });

describe('ApiKeyField', () => {
  it('asks before it removes the saved key', async () => {
    const clear = vi.spyOn(prerequisitesStore, 'clearApiKey').mockResolvedValue(undefined);
    store.prerequisites = { git: { available: true, meetsMinimum: true }, agents: { 'claude-code': { apiKey: { label: 'Anthropic API key', helpUrl: 'https://example.com', canStore: true, saved: true } } } } as unknown as typeof store.prerequisites;
    render(ApiKeyField, { adapterId: 'claude-code' });
    await fireEvent.click(screen.getByRole('button', { name: 'Remove saved key' }));
    expect(screen.getByText(/Remove the saved key\?/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(clear).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Remove saved key' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(clear).toHaveBeenCalled());
  });
});
