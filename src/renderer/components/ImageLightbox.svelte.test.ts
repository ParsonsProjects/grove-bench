import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import ImageLightbox from './ImageLightbox.svelte';
import type { ThreadImages } from '$lib/thread-images.svelte.js';

afterEach(cleanup);

/** Two images, open on the first: only what stepping through them uses. */
function twoImages(): ThreadImages {
  const list = [{ src: 'a.png', label: 'a.png' }, { src: 'b.png', label: 'b.png' }];
  const state = $state({ index: 0 });
  return {
    list, failed: {}, menu: null, notice: null,
    get index() { return state.index; },
    get current() { return list[state.index]; },
    step: (by: number) => { state.index = Math.min(1, Math.max(0, state.index + by)); },
    close: () => {},
  } as unknown as ThreadImages;
}

describe('ImageLightbox', () => {
  it('keeps the keyboard on the other button at either end', async () => {
    render(ImageLightbox, { images: twoImages() });
    const next = await screen.findByRole('button', { name: 'Next image' });
    const previous = screen.getByRole('button', { name: 'Previous image' });
    next.focus();
    await fireEvent.click(next);
    expect(next).toBeDisabled();
    await waitFor(() => expect(previous).toHaveFocus());
    await fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => expect(next).toHaveFocus());
  });
});
