import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/svelte';
import { flushSync } from 'svelte';
import { store } from '../stores/sessions.svelte.js';

import Toast from './Toast.svelte';
import ErrorToast from './ErrorToast.svelte';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  store.setError(null);
});

describe('Toast', () => {
  it('goes after its time, or on its button', async () => {
    vi.useFakeTimers();
    const ondismiss = vi.fn();
    render(Toast, { text: 'Saved', ondismiss, timeout: 1000 });

    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    vi.advanceTimersByTime(999);
    expect(ondismiss).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ondismiss).toHaveBeenCalledOnce();

    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(ondismiss).toHaveBeenCalledTimes(2);
  });

  it('is marked as a notice, which the page in the Preview makes room for', () => {
    render(Toast, { text: 'Saved', ondismiss: () => {} });
    expect(screen.getByRole('status').closest('[data-notice]')).not.toBeNull();
  });

  it('keeps its pointerdowns from what is under it (a dialog that would close)', async () => {
    const onPointerDown = vi.fn();
    const { container } = render(Toast, { text: 'Saved', ondismiss: () => {} });
    document.addEventListener('pointerdown', onPointerDown);

    await fireEvent.pointerDown(container.querySelector('[role=presentation]')!);
    expect(onPointerDown).not.toHaveBeenCalled();
    document.removeEventListener('pointerdown', onPointerDown);
  });
});

describe('ErrorToast', () => {
  it('tells the toasts above it how tall it is', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(50);
    const props = $state({ height: 0 });
    render(ErrorToast, { get height() { return props.height; }, set height(v) { props.height = v; } });
    store.setError('Something broke');
    await screen.findByRole('alert');
    await vi.waitFor(() => expect(props.height).toBe(50));
    height.mockRestore();
  });

  it('gives the same error its full time when it comes again', async () => {
    vi.useFakeTimers();
    render(ErrorToast);
    store.setError('Push failed');
    flushSync();
    vi.advanceTimersByTime(4900);
    store.setError('Push failed');
    flushSync();
    vi.advanceTimersByTime(4900);
    flushSync();
    expect(screen.getByRole('alert')).toHaveTextContent('Push failed');
    vi.advanceTimersByTime(100);
    flushSync();
    expect(store.error).toBeNull();
  });

  it('shows the app error as an alert, and clears it', async () => {
    render(ErrorToast);
    store.setError('Something broke');

    expect(await screen.findByRole('alert')).toHaveTextContent('Something broke');
    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(store.error).toBeNull();
  });
});
