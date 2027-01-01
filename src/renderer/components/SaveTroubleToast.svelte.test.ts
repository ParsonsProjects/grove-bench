import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import SaveTroubleToast from './SaveTroubleToast.svelte';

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
  mockGroveBench.getSaveTrouble.mockResolvedValue(null);
});

describe('SaveTroubleToast', () => {
  it('shows while threads cannot be saved, and goes once they can', async () => {
    render(SaveTroubleToast);
    await waitFor(() => expect(mockGroveBench.getSaveTrouble).toHaveBeenCalled());
    expect(screen.queryByTestId('save-trouble-toast')).toBeNull();

    const changed = mockGroveBench.onSaveTroubleChanged.mock.calls[0][0];
    mockGroveBench.getSaveTrouble.mockResolvedValue({ full: true });
    changed();
    expect(await screen.findByTestId('save-trouble-toast')).toHaveTextContent('The disk is full');

    mockGroveBench.getSaveTrouble.mockResolvedValue(null);
    changed();
    await waitFor(() => expect(screen.queryByTestId('save-trouble-toast')).toBeNull());
  });

  it('can be closed', async () => {
    mockGroveBench.getSaveTrouble.mockResolvedValue({ full: false });
    render(SaveTroubleToast);
    expect(await screen.findByTestId('save-trouble-toast')).toHaveTextContent("can't be saved right now");
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('save-trouble-toast')).toBeNull());
  });
});
