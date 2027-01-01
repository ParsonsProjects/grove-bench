import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { tick } from 'svelte';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { mockGroveBench } from '../__mocks__/setup.js';
import PreviewPanel from './PreviewPanel.svelte';
import { previewStore } from '../stores/preview.svelte.js';
import { store } from '../stores/sessions.svelte.js';
import { settingsStore } from '../stores/settings.svelte.js';
import type { PreviewPageState } from '../../shared/types.js';

const page = (over: Partial<PreviewPageState> = {}): PreviewPageState => ({
  url: 'http://localhost:5173/', title: 'App', loading: false, canGoBack: false, canGoForward: false, error: null, crashed: false, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  previewStore.forget('s1');
});

afterEach(() => {
  cleanup();
  store.sessions = [];
});

describe('PreviewPanel', () => {
  it('says the agent\'s page closed while the conversation is asleep', () => {
    store.sessions = [{ id: 's1', branch: 'b', repoPath: '/r', status: 'sleeping' }] as any;
    previewStore.setMode('s1', 'agent');
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText(/closes while the thread is asleep/)).toBeInTheDocument();
  });

  it('offers URLs seen in the conversation and opens them in your page', async () => {
    previewStore.noteText('s1', 'Local: http://localhost:5173/');
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText('Preview your app')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'http://localhost:5173/' }));
    expect(mockGroveBench.previewNavigate).toHaveBeenCalledWith('s1', 'user', 'http://localhost:5173/');
  });

  it('navigates from the address bar and shows why a URL was refused', async () => {
    mockGroveBench.previewNavigate.mockRejectedValueOnce(
      new Error("Error invoking remote method 'preview:navigate': Error: \"hello\" isn't a web address."),
    );
    render(PreviewPanel, { sessionId: 's1', active: true });
    const input = screen.getByRole('textbox', { name: 'Address' });
    await fireEvent.input(input, { target: { value: 'hello' } });
    await fireEvent.submit(input.closest('form')!);
    expect(mockGroveBench.previewNavigate).toHaveBeenCalledWith('s1', 'user', 'hello');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('"hello" isn\'t a web address.'));
  });

  it('clears the project\'s sign-ins and says so, or says why it could not', async () => {
    render(PreviewPanel, { sessionId: 's1', active: true });
    await fireEvent.click(screen.getByRole('button', { name: 'Clear sign-ins' }));
    expect(mockGroveBench.previewClearSignIns).toHaveBeenCalledWith('s1');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Signed out. Cookies and site data are cleared for every thread in this project.'));

    mockGroveBench.previewClearSignIns.mockRejectedValueOnce(
      new Error("Error invoking remote method 'preview:clearSignIns': Error: This thread's worktree isn't ready yet."),
    );
    await fireEvent.click(screen.getByRole('button', { name: 'Clear sign-ins' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("This thread's worktree isn't ready yet."));
    expect(screen.queryByText(/Signed out\./)).not.toBeInTheDocument();
  });

  it('explains a failed load and retries with a reload', async () => {
    previewStore.applyState('s1', 'user', page({ error: { code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://localhost:5173/' } }));
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText(/Is the dev server running\?/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(mockGroveBench.previewCommand).toHaveBeenCalledWith('s1', 'user', 'reload');
  });

  it('offers the other addresses seen when one fails to load', async () => {
    previewStore.noteText('s1', 'http://localhost:5173/ http://localhost:5174/');
    previewStore.applyState('s1', 'user', page({ error: { code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://localhost:5173/' } }));
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.queryByRole('button', { name: 'http://localhost:5173/' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'http://localhost:5174/' }));
    expect(mockGroveBench.previewNavigate).toHaveBeenCalledWith('s1', 'user', 'http://localhost:5174/');
  });

  it('asks for a name and password, says what to watch for, and forgets the password for the next question', async () => {
    const login = { id: 1, site: 'staging.test', realm: 'Team', encrypted: false, failed: false };
    previewStore.applyState('s1', 'user', page({ login }));
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByRole('form', { name: 'Sign in to staging.test' })).toHaveTextContent('"Team"');
    expect(screen.getByText(/isn't encrypted/)).toBeInTheDocument();
    expect(screen.queryByText(/didn't work/)).toBeNull();
    // It may open while you type elsewhere.
    expect(document.body).toHaveFocus();
    await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'pw' } });
    previewStore.applyState('s1', 'user', page({ login: { ...login, id: 2, encrypted: true, failed: true } }));
    await waitFor(() => expect(screen.getByText(/didn't work/)).toBeInTheDocument());
    expect(screen.queryByText(/isn't encrypted/)).toBeNull();
    expect(screen.getByLabelText('Password')).toHaveValue('');
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockGroveBench.previewAnswerLogin).toHaveBeenCalledExactlyOnceWith('s1', 2, null);
  });

  it('closes your page with Close page, which the agent\'s page doesn\'t have', async () => {
    previewStore.applyState('s1', 'user', page());
    render(PreviewPanel, { sessionId: 's1', active: true });
    await fireEvent.click(screen.getByRole('button', { name: 'Close page' }));
    expect(mockGroveBench.previewClosePage).toHaveBeenCalledExactlyOnceWith('s1');
    previewStore.applyState('s1', 'user', null);
    await waitFor(() => expect(screen.getByText('Preview your app')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Close page' })).toBeDisabled();
    previewStore.setMode('s1', 'agent');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close page' })).toBeNull());
  });

  it('keeps the address you opened in the box until the page is there', async () => {
    previewStore.applyState('s1', 'user', page());
    render(PreviewPanel, { sessionId: 's1', active: true });
    const input = screen.getByRole('textbox', { name: 'Address' });
    input.focus();
    await fireEvent.input(input, { target: { value: 'localhost:3000/a' } });
    await fireEvent.submit(input.closest('form')!);
    previewStore.applyState('s1', 'user', page({ loading: true }));
    await tick();
    expect(input).toHaveValue('http://localhost:3000/a');
    previewStore.applyState('s1', 'user', page({ url: 'http://localhost:3000/login' }));
    await waitFor(() => expect(input).toHaveValue('http://localhost:3000/login'));
  });

  it('says Loading behind your page only while it loads', async () => {
    previewStore.applyState('s1', 'user', page({ loading: true }));
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText('Loading…')).toBeInTheDocument();

    // Loaded: the page draws over the box, and a menu over it with no
    // picture of the page shows the box, which mustn't say Loading.
    previewStore.applyState('s1', 'user', page({ loading: false }));
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  });

  it('keeps the address bar on the page URL', () => {
    previewStore.applyState('s1', 'user', page({ url: 'http://localhost:5173/about' }));
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByRole('textbox', { name: 'Address' })).toHaveValue('http://localhost:5173/about');
  });

  describe('the keyboard', () => {
    // jsdom has no layout: the page's box is given one, with nothing over it.
    const realRect = Element.prototype.getBoundingClientRect;
    const realFromPoint = document.elementFromPoint;
    beforeEach(() => {
      Element.prototype.getBoundingClientRect = () => new DOMRect(0, 40, 600, 400);
      document.elementFromPoint = () => document.querySelector('.absolute.inset-0');
    });
    afterEach(() => {
      Element.prototype.getBoundingClientRect = realRect;
      document.elementFromPoint = realFromPoint;
    });
    const address = () => screen.getByRole('textbox', { name: 'Address' });
    async function open(value: string) {
      address().focus();
      await fireEvent.input(address(), { target: { value } });
      await fireEvent.submit(address().closest('form')!);
    }

    it('goes into your page with Go to page', async () => {
      previewStore.applyState('s1', 'user', page());
      render(PreviewPanel, { sessionId: 's1', active: true });
      const go = screen.getByRole('button', { name: 'Go to page' });
      expect(go).toHaveAttribute('data-region-focus');
      await fireEvent.click(go);
      expect(mockGroveBench.previewFocus).toHaveBeenCalledWith('s1');
    });

    it('goes into your page with Go to page once it shows, when the button\'s own tooltip hid it', async () => {
      previewStore.applyState('s1', 'user', page());
      render(PreviewPanel, { sessionId: 's1', active: true });
      const go = screen.getByRole('button', { name: 'Go to page' });
      go.focus();
      const tip = document.createElement('div');
      tip.setAttribute('role', 'tooltip');
      document.body.append(tip);
      mockGroveBench.previewFocus.mockResolvedValueOnce(false);
      await fireEvent.click(go);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      expect(mockGroveBench.previewFocus).toHaveBeenCalledOnce();
      tip.remove();
      await waitFor(() => expect(mockGroveBench.previewFocus).toHaveBeenCalledTimes(2));
    });

    it('goes from the address into the page once it is on screen', async () => {
      render(PreviewPanel, { sessionId: 's1', active: true });
      await open('localhost:5173');
      expect(address()).toHaveFocus();
      expect(mockGroveBench.previewFocus).not.toHaveBeenCalled();
      previewStore.applyState('s1', 'user', page({ loading: true }));
      await waitFor(() => expect(mockGroveBench.previewFocus).toHaveBeenCalledWith('s1'));
      expect(address()).toHaveValue('http://localhost:5173/');
    });

    it('stays put when you went on to something else first, or the page is the agent\'s', async () => {
      render(PreviewPanel, { sessionId: 's1', active: true });
      await open('localhost:5173');
      screen.getByRole('button', { name: 'Clear sign-ins' }).focus();
      previewStore.applyState('s1', 'user', page());
      await waitFor(() => expect(mockGroveBench.previewSetViewport).toHaveBeenCalled());
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      expect(mockGroveBench.previewFocus).not.toHaveBeenCalled();

      previewStore.setMode('s1', 'agent');
      await tick();
      await open('localhost:5173');
      expect(address()).toHaveFocus();
      expect(mockGroveBench.previewFocus).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Go to page' })).toBeNull();
    });

    const leftPage = () => (previewStore as unknown as { handleKey: (id: string, k: unknown) => void }).handleKey('s1', { action: 'left' });
    const lastViewport = () => mockGroveBench.previewSetViewport.mock.calls.at(-1);

    it('goes back to a page that was hidden, unless you pressed something in Grove since', async () => {
      previewStore.applyState('s1', 'user', page());
      render(PreviewPanel, { sessionId: 's1', active: true });
      const error = { code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://localhost:5173/' };
      for (const pressed of [false, true]) {
        await waitFor(() => expect(lastViewport()?.[1]).toMatchObject({ width: 600 }));
        previewStore.applyState('s1', 'user', page({ error }));
        await waitFor(() => expect(lastViewport()).toEqual(['s1', null]));
        if (pressed) await fireEvent.pointerDown(document.body);
        previewStore.applyState('s1', 'user', page());
        await waitFor(() => expect(lastViewport()).toEqual(['s1', expect.objectContaining({ width: 600 }), !pressed]));
      }
    });

    it('makes room for a notice instead of hiding the page', async () => {
      previewStore.applyState('s1', 'user', page());
      render(PreviewPanel, { sessionId: 's1', active: true });
      await waitFor(() => expect(lastViewport()?.[1]).toEqual({ x: 0, y: 40, width: 600, height: 400 }));
      const notice = document.createElement('div');
      notice.dataset.notice = '';
      notice.getBoundingClientRect = () => new DOMRect(200, 380, 300, 40);
      document.body.append(notice);
      try {
        await waitFor(() => expect(lastViewport()?.[1]).toEqual({ x: 0, y: 40, width: 600, height: 332 }));
      } finally {
        notice.remove();
      }
      await waitFor(() => expect(lastViewport()?.[1]).toEqual({ x: 0, y: 40, width: 600, height: 400 }));
      expect(mockGroveBench.previewSetViewport).not.toHaveBeenCalledWith('s1', null);
    });

    it('hides the page when a notice leaves too little of it, and gives the keyboard back though you typed on', async () => {
      previewStore.applyState('s1', 'user', page());
      render(PreviewPanel, { sessionId: 's1', active: true });
      const notice = document.createElement('div');
      notice.dataset.notice = '';
      notice.getBoundingClientRect = () => new DOMRect(200, 100, 300, 40);
      try {
        for (const movedOn of [false, true]) {
          await waitFor(() => expect(lastViewport()?.[1]).toMatchObject({ height: 400 }));
          document.body.append(notice);
          await waitFor(() => expect(lastViewport()).toEqual(['s1', null]));
          leftPage();
          expect(screen.getByRole('button', { name: 'Go to page' })).toHaveFocus();
          await fireEvent.keyDown(document.activeElement!, { key: 'h' });
          if (movedOn) address().focus();
          notice.remove();
          await waitFor(() => expect(lastViewport()).toEqual(['s1', expect.objectContaining({ height: 400 }), !movedOn]));
        }
      } finally {
        notice.remove();
      }
    });

    it('goes on into the page from Try again', async () => {
      previewStore.applyState('s1', 'user', page({ error: { code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://localhost:5173/' } }));
      render(PreviewPanel, { sessionId: 's1', active: true });
      leftPage();
      expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
      await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      // You went to another app meanwhile: once you're back.
      const inFront = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      previewStore.applyState('s1', 'user', page());
      await waitFor(() => expect(lastViewport()?.[1]).toMatchObject({ width: 600 }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      expect(mockGroveBench.previewFocus).not.toHaveBeenCalled();
      inFront.mockReturnValue(true);
      await waitFor(() => expect(mockGroveBench.previewFocus).toHaveBeenCalledWith('s1'));
      expect(mockGroveBench.previewFocus).toHaveBeenCalledOnce();

      // Back by a click somewhere in Grove: the keyboard stays there.
      inFront.mockReturnValue(false);
      previewStore.applyState('s1', 'user', page({ error: { code: -102, description: 'ERR_CONNECTION_REFUSED', url: 'http://localhost:5173/' } }));
      await fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      previewStore.applyState('s1', 'user', page());
      await fireEvent.pointerDown(address());
      inFront.mockRestore();
      address().focus();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      expect(mockGroveBench.previewFocus).toHaveBeenCalledOnce();
    });

    it('goes to a name and password the page asks for, and back into the page after', async () => {
      const login = { id: 4, site: 'staging.test', realm: 'Team', encrypted: false, failed: false };
      previewStore.applyState('s1', 'user', page());
      render(PreviewPanel, { sessionId: 's1', active: true });
      previewStore.applyState('s1', 'user', page({ login }));
      await waitFor(() => expect(lastViewport()).toEqual(['s1', null]));
      leftPage();
      const name = screen.getByRole('textbox', { name: 'Name' });
      expect(name).toHaveFocus();
      await fireEvent.input(name, { target: { value: 'ann' } });
      await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'pw' } });
      await fireEvent.submit(name.closest('form')!);
      expect(mockGroveBench.previewAnswerLogin).toHaveBeenCalledExactlyOnceWith('s1', 4, { username: 'ann', password: 'pw' });
      previewStore.applyState('s1', 'user', page({ login: null }));
      await waitFor(() => expect(mockGroveBench.previewFocus).toHaveBeenCalledWith('s1'));
    });

    it('comes back to the panel as it leaves the page', () => {
      previewStore.applyState('s1', 'user', page());
      render(PreviewPanel, { sessionId: 's1', active: true });
      expect(document.body).toHaveFocus();
      (previewStore as unknown as { handleKey: (id: string, k: unknown) => void }).handleKey('s1', {
        action: 'key', key: 'F6', code: 'F6', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
      });
      expect(screen.getByRole('button', { name: 'Go to page' })).toHaveFocus();
    });

    it('takes the browser keys only while the keyboard is in the panel', async () => {
      previewStore.applyState('s1', 'user', page());
      render(PreviewPanel, { sessionId: 's1', active: true });
      await fireEvent.keyDown(document.body, { key: 'F5' });
      expect(mockGroveBench.previewCommand).not.toHaveBeenCalled();

      address().focus();
      for (const [key, over, command] of [
        ['F5', {}, 'reload'], ['F5', { ctrlKey: true }, 'hardReload'], ['F12', {}, 'devtools'],
        ['ArrowLeft', { altKey: true }, 'back'], ['ArrowRight', { altKey: true }, 'forward'],
      ] as const) {
        await fireEvent.keyDown(address(), { key, ...over });
        expect(mockGroveBench.previewCommand).toHaveBeenLastCalledWith('s1', 'user', command);
      }
      await fireEvent.keyDown(address(), { key: 'ArrowLeft' });
      expect(mockGroveBench.previewCommand).toHaveBeenCalledTimes(5);
    });

    it('keeps the keyboard as Reload turns into Stop, and as a seen address opens', async () => {
      previewStore.noteText('s1', 'http://localhost:5173/');
      render(PreviewPanel, { sessionId: 's1', active: true });
      screen.getByRole('button', { name: 'http://localhost:5173/' }).focus();
      previewStore.applyState('s1', 'user', page());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Go to page' })).toHaveFocus());

      const reload = screen.getByRole('button', { name: 'Reload' });
      reload.focus();
      previewStore.applyState('s1', 'user', page({ loading: true }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Stop loading' })).toHaveFocus());
    });

    it('puts the page\'s address back with Esc, without leaving it', async () => {
      previewStore.applyState('s1', 'user', page());
      render(PreviewPanel, { sessionId: 's1', active: true });
      address().focus();
      await fireEvent.input(address(), { target: { value: 'typo' } });
      await fireEvent.keyDown(address(), { key: 'Escape' });
      await waitFor(() => expect(address()).toHaveValue('http://localhost:5173/'));
      expect(address()).toHaveFocus();
    });
  });

  it('enables back and forward from the page state', () => {
    previewStore.applyState('s1', 'user', page({ canGoBack: true }));
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Forward' })).toBeDisabled();
  });

  it("shows the agent's page with its last action and can open it in yours", async () => {
    previewStore.applyState('s1', 'agent', page({ url: 'http://localhost:5173/login', size: { width: 1280, height: 800 }, lastAction: { text: 'Clicked <button> "sign in"', at: Date.now() } }));
    render(PreviewPanel, { sessionId: 's1', active: true });
    // The agent's first action switched the tab to its page.
    expect(screen.getByRole('radio', { name: /Agent's/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('1280×800')).toBeInTheDocument();
    expect(screen.getByText(/Clicked <button> "sign in"/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: /Open in yours/ }));
    expect(mockGroveBench.previewNavigate).toHaveBeenCalledWith('s1', 'user', 'http://localhost:5173/login');
    await waitFor(() => expect(screen.getByRole('radio', { name: /Yours/ })).toHaveAttribute('aria-checked', 'true'));
  });

  it("shows the device settings the agent changed under its page", () => {
    previewStore.setMode('s1', 'agent');
    previewStore.applyState('s1', 'agent', page({
      url: 'http://localhost:5173/',
      size: { width: 1280, height: 800 },
      emulation: { colorScheme: 'dark', reducedMotion: false, network: 'slow-4g', cpuSlowdown: 4 },
    }));
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText('Dark')).toHaveAttribute('title', expect.stringContaining('prefers-color-scheme'));
    expect(screen.getByText('Slow 4G')).toHaveAttribute('title', expect.stringContaining('1.44 Mbps down'));
    expect(screen.getByText('CPU 4× slower')).toBeInTheDocument();
    expect(screen.queryByText('Reduced motion')).not.toBeInTheDocument();
  });

  it("shows no settings for a page running as normal", () => {
    previewStore.setMode('s1', 'agent');
    previewStore.applyState('s1', 'agent', page({ url: 'http://localhost:5173/', size: { width: 1280, height: 800 }, emulation: null }));
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText('1280×800')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="badge"]')).toBeNull();
  });

  it("explains the agent's empty page and lets you open a seen URL for it", async () => {
    previewStore.setMode('s1', 'agent');
    previewStore.noteText('s1', 'http://localhost:3000/');
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText(/When the agent checks its work in the browser/)).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'http://localhost:3000/' }));
    expect(mockGroveBench.previewNavigate).toHaveBeenCalledWith('s1', 'agent', 'http://localhost:3000/');
  });

  it("polls the agent's page for frames only while it's shown", async () => {
    previewStore.setMode('s1', 'agent');
    const { rerender } = render(PreviewPanel, { sessionId: 's1', active: true });
    await waitFor(() => expect(mockGroveBench.previewAgentFrame).toHaveBeenCalled());
    await rerender({ sessionId: 's1', active: false });
    const calls = mockGroveBench.previewAgentFrame.mock.calls.length;
    await new Promise((r) => setTimeout(r, 500));
    expect(mockGroveBench.previewAgentFrame.mock.calls.length).toBe(calls);
  });
});

describe('PreviewPanel with grove characters', () => {
  beforeEach(() => {
    store.sessions = [{ id: 's1', branch: 'feat', repoPath: '/r', status: 'running' }] as any;
  });

  afterEach(() => {
    store.sessions = [];
    settingsStore.current.groveCharacters = true;
  });

  it("puts the conversation's agent on its bench above your empty page, with the seen URLs", async () => {
    previewStore.noteText('s1', 'Local: http://localhost:5173/');
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText('Preview your app')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Ready' })).toBeInTheDocument();
    expect(document.querySelector('[data-scenery="easel"]')).not.toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'http://localhost:5173/' }));
    expect(mockGroveBench.previewNavigate).toHaveBeenCalledWith('s1', 'user', 'http://localhost:5173/');
  });

  it("puts it above the agent's empty page too", () => {
    previewStore.setMode('s1', 'agent');
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText(/When the agent checks its work in the browser/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Ready' })).toBeInTheDocument();
  });

  it('shows only the text when grove characters are off', () => {
    settingsStore.current.groveCharacters = false;
    render(PreviewPanel, { sessionId: 's1', active: true });
    expect(screen.getByText('Preview your app')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Ready' })).toBeNull();
  });
});

describe('PreviewPanel: find (Ctrl+F)', () => {
  const bar = () => screen.queryByRole('textbox', { name: 'Find in this page' });
  const type = (value: string) => fireEvent.input(bar()!, { target: { value } });

  it('finds in your page from the toolbar, says how many, and goes back there', async () => {
    previewStore.applyState('s1', 'user', page());
    render(PreviewPanel, { sessionId: 's1', active: true });
    const reload = screen.getByRole('button', { name: 'Reload' });
    reload.focus();
    await fireEvent.keyDown(reload, { key: 'f', ctrlKey: true });
    await waitFor(() => expect(bar()).toHaveFocus());
    await type('user');
    expect(mockGroveBench.previewFind).toHaveBeenLastCalledWith('s1', 'user', undefined);
    previewStore.foundBySession.s1 = { at: 2, of: 5 };
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 of 5'));
    await fireEvent.keyDown(bar()!, { key: 'Enter' });
    expect(mockGroveBench.previewFind).toHaveBeenLastCalledWith('s1', 'user', 'next');
    await fireEvent.keyDown(bar()!, { key: 'Enter', shiftKey: true });
    expect(mockGroveBench.previewFind).toHaveBeenLastCalledWith('s1', 'user', 'previous');
    // Pressed again in the box: still from the toolbar.
    await fireEvent.keyDown(bar()!, { key: 'f', ctrlKey: true });
    await fireEvent.keyDown(bar()!, { key: 'Escape' });
    expect(mockGroveBench.previewFind).toHaveBeenLastCalledWith('s1', null, undefined);
    expect(bar()).toBeNull();
    await waitFor(() => expect(reload).toHaveFocus());
    expect(mockGroveBench.previewFocus).not.toHaveBeenCalled();
  });

  it('opens from the page and gives it the keyboard back', async () => {
    previewStore.init();
    previewStore.applyState('s1', 'user', page());
    render(PreviewPanel, { sessionId: 's1', active: true });
    (previewStore as unknown as { handleKey(id: string, key: object): void }).handleKey('s1', { action: 'find' });
    await waitFor(() => expect(bar()).toHaveFocus());
    await fireEvent.keyDown(bar()!, { key: 'Escape' });
    expect(mockGroveBench.previewFocus).toHaveBeenCalledWith('s1');
  });

  it("isn't there for the agent's page", async () => {
    previewStore.applyState('s1', 'user', page());
    previewStore.applyState('s1', 'agent', page());
    previewStore.setMode('s1', 'agent');
    const { container } = render(PreviewPanel, { sessionId: 's1', active: true });
    const reload = screen.getByRole('button', { name: 'Reload' });
    reload.focus();
    await fireEvent.keyDown(reload, { key: 'f', ctrlKey: true });
    await tick();
    expect(bar()).toBeNull();
    expect(container.querySelector('[data-find]')).toBeNull();
  });
});
