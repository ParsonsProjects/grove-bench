import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import SettingsLeftOutToast from './SettingsLeftOutToast.svelte';

// jsdom has no Web Animations; the toast flies in and out with them (as CleanupToast's test).
const realAnimate = Element.prototype.animate;
beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.animate = vi.fn(() => {
    const animation = { onfinish: null as (() => void) | null, cancel() {}, finish() {}, currentTime: 0 };
    setTimeout(() => animation.onfinish?.());
    return animation as unknown as Animation;
  });
});
afterEach(() => {
  cleanup();
  Element.prototype.animate = realAnimate;
  mockGroveBench.getSettingsLeftOut.mockResolvedValue(null);
});

describe('SettingsLeftOutToast', () => {
  it('shows nothing when the settings were read whole', async () => {
    render(SettingsLeftOutToast);
    await waitFor(() => expect(mockGroveBench.getSettingsLeftOut).toHaveBeenCalled());
    expect(screen.queryByTestId('settings-left-out-toast')).toBeNull();
  });

  it('names what was left out and where the copy is, until closed', async () => {
    mockGroveBench.getSettingsLeftOut.mockResolvedValue({ items: ['tool deny rule 2', 'agent 1 (Codex)'], copies: ['C:\\data\\settings-copy-1.json'], notSaving: false });
    render(SettingsLeftOutToast);
    const toast = await screen.findByTestId('settings-left-out-toast');
    expect(toast).toHaveTextContent('tool deny rule 2');
    expect(toast).toHaveTextContent('agent 1 (Codex)');
    expect(toast).toHaveTextContent('C:\\data\\settings-copy-1.json');
    await fireEvent.click(screen.getByRole('button', { name: 'Open folder' }));
    expect(mockGroveBench.openSettingsCopy).toHaveBeenCalled();
    expect(mockGroveBench.dismissSettingsLeftOut).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(mockGroveBench.dismissSettingsLeftOut).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId('settings-left-out-toast')).toBeNull());
  });

  it('says so when no copy could be made', async () => {
    mockGroveBench.getSettingsLeftOut.mockResolvedValue({ items: ['agent 1'], copies: [], notSaving: true });
    render(SettingsLeftOutToast);
    expect(await screen.findByTestId('settings-left-out-toast')).toHaveTextContent("couldn't make a copy");
    expect(screen.queryByRole('button', { name: 'Open folder' })).toBeNull();
  });

  it('names every copy, and still says when the last could not be made', async () => {
    mockGroveBench.getSettingsLeftOut.mockResolvedValue({ items: ['agent 1', 'Theme'], copies: ['C:\\data\\settings-copy-1.json', 'C:\\data\\settings-copy-2.json'], notSaving: true });
    render(SettingsLeftOutToast);
    const toast = await screen.findByTestId('settings-left-out-toast');
    expect(toast).toHaveTextContent('Your settings file as it was each time: C:\\data\\settings-copy-1.json and settings-copy-2.json');
    expect(toast).toHaveTextContent("couldn't make a copy");
  });
});
