import { describe, it, expect, vi, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';

// The default export is a factory in this environment; build a real
// sanitizer on jsdom's window rather than stubbing it out.
vi.mock('dompurify', async () => {
  const actual = await vi.importActual<{ default: (w: Window) => unknown }>('dompurify');
  return { default: actual.default(window) };
});

import HelpPanel from './HelpPanel.svelte';

const link = (href: string) => document.querySelector<HTMLElement>(`.markdown-content a[href="${href}"]`)!;
const shownPage = () => screen.getByRole('navigation', { name: 'Help pages' }).querySelector('[aria-current="page"]');

afterEach(cleanup);

describe('HelpPanel', () => {
  it('opens the page and heading a link names, with the keyboard there', async () => {
    render(HelpPanel, { open: true, onclose: vi.fn(), topicId: 'prompt-editor' });
    await waitFor(() => expect(link('#settings/model-api')).toBeInTheDocument(), { timeout: 5000 });

    await fireEvent.click(link('#settings/model-api'));
    await waitFor(() => expect(document.activeElement).toHaveTextContent(/^Model API/), { timeout: 5000 });
    expect(document.activeElement!.tagName).toMatch(/^H\d$/);
    expect(shownPage()).toHaveTextContent('Settings');
  });

  it('goes to a heading on the same page, and to the top of a page with none named', async () => {
    render(HelpPanel, { open: true, onclose: vi.fn(), topicId: 'prompt-editor' });
    await waitFor(() => expect(link('#the-queue')).toBeInTheDocument(), { timeout: 5000 });

    await fireEvent.click(link('#the-queue'));
    await waitFor(() => expect(document.activeElement).toHaveTextContent(/^The queue$/i), { timeout: 5000 });
    expect(shownPage()).toHaveTextContent('Prompt Editor');

    const page = document.querySelector<HTMLElement>('.markdown-content a[href$="/"]')!;
    await fireEvent.click(page);
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H1'), { timeout: 5000 });
    expect(shownPage()).not.toHaveTextContent('Prompt Editor');
  });
});
