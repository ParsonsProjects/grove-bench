import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { BrowserWindow, WebContentsView, app, session } from 'electron';
import { frameWasUsed } from './preview-devtools.js';
import { PreviewCall } from './preview-call.js';
import { PreviewManager, blocksCookies, isOffMachineRequest, previewPartition, withoutHeader } from './preview.js';
import type { PreviewLogin, PreviewPageState } from '../shared/types.js';
import { DEFAULT_EMULATION } from '../shared/preview-emulation.js';
import { KEPT_SHUT, keepShutScript, openInTabScript, quietWhileHiddenScript } from './preview-scripts.js';

vi.mock('./preview-devtools.js', async (original) => ({ ...await original<object>(), frameWasUsed: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
});

describe('PreviewManager tool calls', () => {
  type Serial = <T>(sessionId: string, what: string, fn: () => Promise<T>) => Promise<T>;
  const serialOf = (m: PreviewManager) => (m as unknown as { serial: Serial }).serial.bind(m);

  it('runs one conversation\'s calls one at a time, in call order', async () => {
    const serial = serialOf(new PreviewManager());
    const order: string[] = [];
    let finishOpen!: () => void;
    const open = serial('s1', 'Open', () => new Promise<string>((r) => { finishOpen = () => { order.push('open'); r('opened'); }; }));
    const shot = serial('s1', 'Shot', async () => { order.push('shot'); return 'shot'; });
    const other = serial('s2', 'Other', async () => { order.push('other conversation'); return 'x'; });
    await other;
    expect(order).toEqual(['other conversation']);
    finishOpen();
    await expect(open).resolves.toBe('opened');
    await expect(shot).resolves.toBe('shot');
    expect(order).toEqual(['other conversation', 'open', 'shot']);
  });

  it('keeps going after a failed call', async () => {
    const serial = serialOf(new PreviewManager());
    await expect(serial('s1', 'Bad', async () => { throw new Error('No page is open.'); })).rejects.toThrow('No page is open.');
    await expect(serial('s1', 'Good', async () => 'ok')).resolves.toBe('ok');
  });

  it('fails a call that takes too long, so the turn does not stall', async () => {
    vi.useFakeTimers();
    const serial = serialOf(new PreviewManager());
    const stuck = serial('s1', 'The click', () => new Promise(() => {}));
    const check = expect(stuck).rejects.toThrow('The click took longer than 45s');
    await vi.advanceTimersByTimeAsync(45_000);
    await check;
    const next = serial('s1', 'Next', async () => 'ran');
    await vi.advanceTimersByTimeAsync(0);
    await expect(next).resolves.toBe('ran');
  });
});

describe('PreviewManager: what the agent\'s calls send to its page', () => {
  const LOOK = '"purpose":"look"';
  const TYPE = '"purpose":"type"';
  const TYPED = '"purpose":"typed"';

  /** An open page whose scripts get `answer(expression)`; input just arrives. */
  function setUp(answer: (expression: string) => unknown) {
    vi.useFakeTimers();
    const m = new PreviewManager();
    const sent: string[] = [];
    const wc = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isLoading: vi.fn(() => false),
      loadURL: vi.fn((_url: string): Promise<void> => Promise.resolve()),
      executeJavaScript: vi.fn(() => new Promise(() => {})),
      mainFrame: { executeJavaScript: vi.fn((_script: string): Promise<unknown> => Promise.resolve(1)) },
      navigationHistory: { canGoBack: () => false, canGoForward: () => false, clear: vi.fn() },
      getURL: () => 'http://localhost:5173/',
      debugger: {
        isAttached: () => true,
        sendCommand: vi.fn(async (method: string, params: { expression?: string; type?: string; text?: string }) => {
          if (method === 'Runtime.evaluate') return { result: { value: await answer(params.expression!) } };
          sent.push([method.replace('Input.', ''), params.type ?? params.text].join(' '));
          return {};
        }),
      },
    });
    const agent = {
      win: { isDestroyed: () => false, destroy: vi.fn(), webContents: wc },
      state: { url: 'http://localhost:5173/', title: '', loading: false, crashed: false, size: { width: 1280, height: 800 } },
      log: { lastSeq: 0, since: () => [] },
      emulation: { ...DEFAULT_EMULATION },
      dialogAnswer: 'accept',
      dialogsOf: null,
      ensureDebugger: () => {},
      loadsStarted: 1,
      loadsShown: 1,
      goingTo: null as string | null,
      loadWaitedFor: 1,
    };
    const internals = m as unknown as { entries: Map<string, { agent: unknown }>; window: unknown; ensureAgentPage: (entry: { agent: unknown }, from?: unknown) => unknown };
    internals.entries.set('s1', { sessionId: 's1', worktreePath: path.join(os.tmpdir(), 'wt'), agent, user: null } as never);
    return { m, ops: m.operationsFor('s1', '', ''), wc, agent, sent, internals };
  }
  const spot = { ok: true, x: 5, y: 5, description: '<button> "Buy"', matches: 1 };
  const CLICK = ['dispatchMouseEvent mouseMoved', 'dispatchMouseEvent mousePressed', 'dispatchMouseEvent mouseReleased'];

  it('sends nothing for a click that took too long, even once the page answers', async () => {
    let wake!: () => void;
    const stuck = new Promise((resolve) => { wake = () => resolve(spot); });
    const { ops, sent } = setUp(() => stuck);
    const click = expect(ops.click({ text: 'Buy' })).rejects.toThrow(/The click took longer than 45s.*The click was not sent to the page/);
    await vi.advanceTimersByTimeAsync(45_000);
    await click;
    wake();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([]);

    const again = ops.click({ text: 'Buy' });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(again).resolves.toContain('Clicked <button> "Buy".');
    expect(sent).toEqual(CLICK);
  });

  it('says that a click may have happened when it was sent', async () => {
    const { ops, wc } = setUp(() => spot);
    wc.debugger.sendCommand.mockImplementation((method, params) =>
      method === 'Runtime.evaluate' ? Promise.resolve({ result: { value: spot } }) : params.type === 'mouseMoved' ? Promise.resolve({}) : new Promise(() => {}));
    const click = expect(ops.click({ text: 'Buy' })).rejects.toThrow('The click was sent to the page, so it may have happened');
    await vi.advanceTimersByTimeAsync(45_000);
    await click;
  });

  it('stops a running call and the ones behind it when the agent stops waiting', async () => {
    const { ops, sent } = setUp(() => new Promise(() => {}));
    const stop = new AbortController();
    const calls = [ops.click({ text: 'Buy' }, {}, stop.signal), ops.pressKey('Enter', {}, stop.signal)]
      .map((call) => expect(call).rejects.toThrow('The agent stopped waiting for this call.'));
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    await Promise.all(calls);
    expect(sent).toEqual([]);
  });

  it.each(['close', 'closeAgentPage'] as const)('drops waiting calls on %s, so none opens the page again', async (how) => {
    const { m, ops, internals } = setUp(() => new Promise(() => {}));
    const ensure = vi.spyOn(internals, 'ensureAgentPage');
    const calls = [ops.read({}), ops.open({ url: 'localhost:5173' })].map((call) => expect(call).rejects.toThrow('The browser was closed.'));
    await vi.advanceTimersByTimeAsync(0);
    m[how]('s1');
    await Promise.all(calls);
    expect(ensure).not.toHaveBeenCalled();
  });

  it('waits a few seconds for a page that is still loading, once, and then uses it as it is', async () => {
    const { ops, wc, agent, sent } = setUp(() => spot);
    wc.isLoading.mockReturnValue(true);
    agent.loadsStarted++;
    const click = ops.click({ text: 'Buy' });
    await vi.advanceTimersByTimeAsync(4900);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(click).resolves.toContain('Clicked');
    expect(sent).toEqual(CLICK);

    const again = ops.click({ text: 'Buy' });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(again).resolves.toContain('Clicked');
  });

  it('goes on as soon as the page has loaded, and says when what it read may not be all', async () => {
    const { ops, wc, agent } = setUp(() => ({ ok: true, url: 'http://localhost:5173/', title: '', text: 'Hello', controls: [] }));
    wc.isLoading.mockReturnValue(true);
    agent.loadsStarted++;
    const read = ops.read({});
    await vi.advanceTimersByTimeAsync(1000);
    wc.isLoading.mockReturnValue(false);
    wc.emit('did-stop-loading');
    await vi.advanceTimersByTimeAsync(0);
    await expect(read).resolves.toBe('URL: http://localhost:5173/\nTitle: (none)\n\nHello');
    agent.state.loading = true;
    await expect(ops.read({})).resolves.toContain('Still loading, so more may come');
  });

  it('sends no script to a page that is going elsewhere, as the next one would run it', async () => {
    const { ops, wc, agent, sent } = setUp(() => new Promise(() => {}));
    wc.isLoading.mockReturnValue(true);
    agent.goingTo = 'http://localhost:5173/b';
    const waiting = expect(ops.click({ text: 'Buy' })).rejects.toThrow("The page is still going to http://localhost:5173/b, whose server hasn't answered yet.");
    await vi.advanceTimersByTimeAsync(7000);
    await waiting;

    // It leaves as the mouse moves over the button.
    agent.goingTo = null;
    wc.isLoading.mockReturnValue(false);
    wc.debugger.sendCommand.mockImplementation(async (method, params) => {
      if (method === 'Runtime.evaluate') return { result: { value: spot } };
      sent.push(params.type!);
      agent.loadsStarted++;
      return {};
    });
    await expect(ops.click({ text: 'Buy' })).rejects.toThrow('The page went to another address in the middle of this.');
    expect(sent).toEqual(['mouseMoved']);
  });

  it('uses a page that still loads after a link in it turned out to be a download', async () => {
    const { ops, wc, agent } = setUp(() => spot);
    wc.isLoading.mockReturnValue(true);
    agent.goingTo = 'http://localhost:5173/report.pdf';
    const click = ops.click({ text: 'Buy' });
    await vi.advanceTimersByTimeAsync(6000);
    await expect(click).resolves.toContain('Clicked <button> "Buy".');
    expect(agent.goingTo).toBeNull();
  });

  it.each([
    [{ description: '<div>', control: true }, 'Clicked <button> "Buy".\nThe mouse goes through it, so <div> around it got the click.'],
    [{ description: '<div>', control: false }, 'Clicked <div> around <button> "Buy".\n<button> "Buy" doesn\'t get the mouse itself (pointer-events: none?), so this may have done nothing.'],
  ])('says what got the click when that is around the element: %o', async (gotBy, said) => {
    const { ops } = setUp(() => ({ ...spot, gotBy }));
    const click = ops.click({ text: 'Buy' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await click).toContain(said);
  });

  it('lets go of every key when a key press ends early', async () => {
    const { ops, wc, sent } = setUp(() => '<input>');
    wc.debugger.sendCommand.mockImplementation((method, params) => {
      if (method === 'Runtime.evaluate') return Promise.resolve({ result: { value: { ...spot, holds: { value: '', length: 0 } } } });
      sent.push(`${params.type} ${(params as { key?: string }).key}`);
      return new Promise(() => {});
    });
    const pressed = expect(ops.pressKey('Control+A')).rejects.toThrow('The key press was sent to the page');
    await vi.advanceTimersByTimeAsync(45_000);
    await pressed;
    expect(sent).toEqual(['rawKeyDown Control', 'rawKeyDown a', 'keyUp a', 'keyUp Control']);

    sent.length = 0;
    const cleared = expect(ops.type({ label: 'Name' }, '', {})).rejects.toThrow('The text was sent to the page');
    await vi.advanceTimersByTimeAsync(45_000);
    await cleared;
    expect(sent).toEqual(['keyDown Backspace', 'keyUp Backspace']);
  });

  it('still waits for a page the action itself opened', async () => {
    const { ops, wc, agent } = setUp(() => spot);
    let done = false;
    const click = ops.click({ text: 'Buy' }).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(100);
    agent.loadsStarted++;
    wc.isLoading.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(done).toBe(false);
    wc.emit('did-stop-loading');
    await vi.advanceTimersByTimeAsync(1000);
    await click;
  });

  it('has the answer to a dialog ready before choosing an option, which can open one', async () => {
    const answers: string[] = [];
    const { ops, agent } = setUp((expression) => {
      if (expression.includes(TYPE)) answers.push(agent.dialogAnswer);
      return { ...spot, sets: true, selected: 'Member' };
    });
    const type = ops.type({ label: 'Role' }, 'Member', { dialogs: 'dismiss' });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(type).resolves.toContain('Chose "Member" in');
    expect(answers).toEqual(['dismiss']);
    expect(agent.dialogAnswer).toBe('accept');
  });

  it('keeps answering Cancel after a call that ended early, whose dialog can still come', async () => {
    const { ops, agent } = setUp((expression) => expression.includes(LOOK) ? { ...spot, sets: true } : new Promise(() => {}));
    const type = expect(ops.type({ label: 'Role' }, 'Member', { dialogs: 'dismiss' })).rejects.toThrow('The text was sent to the page');
    await vi.advanceTimersByTimeAsync(45_000);
    await type;
    expect(agent.dialogAnswer).toBe('dismiss');
  });

  it('gives the dialog of a call that ended early its answer, before the next call sets its own', async () => {
    let wake!: () => void;
    const answers: string[] = [];
    const { ops, agent } = setUp((expression) => {
      if (expression === '1') return new Promise<void>((resolve) => { wake = () => { answers.push(agent.dialogAnswer); resolve(); }; });
      return expression.includes(TYPE) ? new Promise(() => {}) : { ...spot, sets: true };
    });
    const type = expect(ops.type({ label: 'Role' }, 'Member', { dialogs: 'dismiss' })).rejects.toThrow('The text was sent to the page');
    await vi.advanceTimersByTimeAsync(45_000);
    await type;
    const click = ops.click({ text: 'Buy' });
    await vi.advanceTimersByTimeAsync(1000);
    wake();
    await vi.advanceTimersByTimeAsync(1000);
    await click;
    expect(answers).toEqual(['dismiss']);
    expect(agent.dialogAnswer).toBe('accept');
  });

  it.each([
    ['as typed', { value: 'hey', length: 3 }, {}, undefined],
    ['changed by the app', { value: 'HEY', length: 3 }, {}, 'The field now holds "HEY".'],
    ['empty', { value: '', length: 0 }, {}, 'The field is empty now.'],
    ['a shorter password', { length: 2 }, {}, 'The field now holds 2 characters, not 3.'],
    ['an editor with its own spacing', { value: 'hey\n\n', length: 5, loose: true }, {}, undefined],
    ['added to what was there', { value: 'oldhey', length: 6 }, { clear: false }, undefined],
  ])('says what a field holds after typing when it is not what was typed: %s', async (_name, holds, opts, note) => {
    const { ops } = setUp((expression) => ({ ...spot, description: '<input>', holds: expression.includes(TYPED) ? holds : { value: 'old', length: 3 }, matches: 2 }));
    const type = ops.type({ label: 'Name' }, 'hey', opts);
    await vi.advanceTimersByTimeAsync(1000);
    const [said, next] = (await type).split('\n');
    expect(said).toBe('Typed "hey" into <input> (the first of 2 matches).');
    expect(next).toBe(note ?? 'Page: http://localhost:5173/');
  });

  it('says when a list no longer shows the option that was chosen', async () => {
    let shown = 'Member';
    const { ops } = setUp((expression) => ({ ...spot, description: '<select>', sets: true, ...(expression.includes(TYPED) ? { holds: { value: shown, length: shown.length } } : { selected: 'Member' }) }));
    const choose = async () => {
      const type = ops.type({ label: 'Role' }, 'Member', {});
      await vi.advanceTimersByTimeAsync(1000);
      return type;
    };
    expect(await choose()).toBe('Chose "Member" in <select>.\nPage: http://localhost:5173/');
    shown = 'Admin';
    expect(await choose()).toContain('Chose "Member" in <select>.\nThe field shows "Admin" now, so the page may have refused that');
  });

  it.each([true, false])('leaves the next page alone when a field sends itself off as it is filled in (submit: %s)', async (submit) => {
    const { ops, wc, agent, sent } = setUp((expression) => (agent.goingTo ? new Promise(() => {}) : { ...spot, description: '<input>', holds: { value: expression.includes(TYPED) ? 'x' : '', length: 0 } }));
    const send = wc.debugger.sendCommand.getMockImplementation()!;
    wc.debugger.sendCommand.mockImplementation(async (method, params) => {
      if (method === 'Input.insertText') {
        agent.goingTo = 'http://localhost:5173/check';
        agent.loadsStarted++;
      }
      return send(method, params);
    });
    const type = ops.type({ label: 'Code' }, '1234', { submit });
    await vi.advanceTimersByTimeAsync(1000);
    const said = await type;
    expect(said).toContain('Typed "1234" into <input>.');
    expect(said).not.toContain('The field');
    expect(said.includes('so Enter was not pressed')).toBe(submit);
    expect(sent).toEqual(['insertText 1234']);
  });

  it('opens the address in a new page when the old one is stuck and keeps it from coming up', async () => {
    const { ops, wc, agent, internals } = setUp(() => new Promise(() => {}));
    wc.mainFrame.executeJavaScript.mockReturnValue(new Promise(() => {}));
    const freshContents = Object.assign(new EventEmitter(), { ...wc, loadURL: vi.fn(async (_url: string) => {}) });
    wc.loadURL.mockReturnValue(new Promise(() => {}));
    const fresh = { ...agent, win: { ...agent.win, webContents: freshContents }, state: { ...agent.state, url: 'http://localhost:5173/b' } };
    const ensure = vi.spyOn(internals, 'ensureAgentPage').mockImplementation((entry, from) => {
      if (!from) return agent;
      entry.agent = fresh;
      return fresh;
    });
    const open = ops.open({ url: 'localhost:5173/b' });
    await vi.advanceTimersByTimeAsync(25_000);
    await expect(open).resolves.toMatch(/^Opened http:\/\/localhost:5173\/b at 1280×800\.\nThe page before it had stopped answering/);
    expect(agent.win.destroy).toHaveBeenCalledOnce();
    expect(ensure).toHaveBeenLastCalledWith(expect.anything(), agent);
    expect(freshContents.loadURL).toHaveBeenCalledExactlyOnceWith('http://localhost:5173/b');
  });

  it.each([
    ['its server takes long to answer', false, "Its server hasn't answered yet."],
    ['it came up but something in it takes long', true, 'What it shows so far can be used.'],
    ['it comes up just as the page is asked', 'late', 'What it shows so far can be used.'],
  ])('leaves a page that is only slow alone: %s', async (_name, comesUp, said) => {
    // Chromium holds scripts sent over the protocol until the address comes up.
    const { ops, wc, agent, internals } = setUp(() => (agent.loadsShown === 1 ? new Promise(() => {}) : 1));
    vi.spyOn(internals, 'ensureAgentPage').mockReturnValue(agent);
    wc.loadURL.mockReturnValue(new Promise(() => {}));
    const comeUp = () => { agent.loadsShown++; wc.emit('did-navigate', {}, 'http://localhost:5173/b'); };
    if (comesUp === 'late') wc.mainFrame.executeJavaScript.mockReturnValue(new Promise(() => {}));
    const open = ops.open({ url: 'localhost:5173/b' });
    await vi.advanceTimersByTimeAsync(1000);
    if (comesUp === true) comeUp();
    await vi.advanceTimersByTimeAsync(20_000);
    if (comesUp === 'late') comeUp();
    await vi.advanceTimersByTimeAsync(4000);
    await expect(open).resolves.toMatch(/^Still loading http:\/\/localhost:5173\/b after 2[01]s\. /);
    expect(await open).toContain(said);
    expect(agent.win.destroy).not.toHaveBeenCalled();
    expect(wc.loadURL).toHaveBeenCalledExactlyOnceWith('http://localhost:5173/b');
  });

  it('gives a page that takes another\'s place its size, settings and logs', () => {
    const { internals, agent } = setUp(() => 1);
    const contents = Object.assign(new EventEmitter(), {
      setFrameRate: vi.fn(), setAudioMuted: vi.fn(), setWindowOpenHandler: vi.fn(), isDestroyed: () => false, debugger: Object.assign(new EventEmitter(), { isAttached: () => true }),
    });
    vi.mocked(BrowserWindow).mockImplementationOnce(function () { return { webContents: contents, on: vi.fn(), isDestroyed: () => false }; });
    const emulation = { ...DEFAULT_EMULATION, colorScheme: 'dark' as const };
    const from = { ...agent, network: {}, frameVersion: 7, emulation, state: { ...agent.state, size: { width: 390, height: 844 }, emulation } };
    const entry = { sessionId: 's1', worktreePath: '', agent: null, user: null };
    const page = internals.ensureAgentPage(entry, from);
    expect(vi.mocked(BrowserWindow)).toHaveBeenLastCalledWith(expect.objectContaining({ width: 390, height: 844 }));
    expect(page).toMatchObject({ frameVersion: 8, emulation, state: { url: '', size: { width: 390, height: 844 }, emulation } });
    expect((page as typeof from).log).toBe(from.log);
    expect((page as typeof from).network).toBe(from.network);
  });

  it('keeps Cancel for the dialog of a call that ended early until another page comes up', () => {
    const { internals } = setUp(() => 1);
    const contents = Object.assign(new EventEmitter(), {
      setFrameRate: vi.fn(), setAudioMuted: vi.fn(), setWindowOpenHandler: vi.fn(), isDestroyed: () => false, debugger: Object.assign(new EventEmitter(), { isAttached: () => true }),
    });
    vi.mocked(BrowserWindow).mockImplementationOnce(function () { return { webContents: contents, on: vi.fn(), isDestroyed: () => false }; });
    const page = internals.ensureAgentPage({ agent: null }) as { dialogAnswer: string; dialogsOf: PreviewCall | null; goingTo: string | null };
    const call = new PreviewCall('The click');
    Object.assign(page, { dialogAnswer: 'dismiss', dialogsOf: call });
    const go = (isSameDocument: boolean) => contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument, url: 'http://localhost:5173/b' });
    // The page an action still going opens is part of it.
    contents.emit('did-navigate', {}, 'http://localhost:5173/a');
    expect(page.dialogAnswer).toBe('dismiss');
    call.cancel('Stopped.');
    go(true);
    expect(page.goingTo).toBeNull();
    go(false);
    expect(page).toMatchObject({ dialogAnswer: 'dismiss', goingTo: 'http://localhost:5173/b' });
    contents.emit('did-navigate', {}, 'http://localhost:5173/b');
    expect(page).toMatchObject({ dialogAnswer: 'accept', goingTo: null });
  });
});

describe('PreviewManager.closeAgentPage', () => {
  type Internals = { entries: Map<string, { agent: unknown; user: unknown }>; window: unknown };

  function setUp() {
    const m = new PreviewManager();
    const win = { isDestroyed: vi.fn(() => false), destroy: vi.fn() };
    const send = vi.fn();
    const internals = m as unknown as Internals;
    internals.window = { isDestroyed: () => false, webContents: { send } };
    const user = { visible: false };
    internals.entries.set('s1', { agent: { win }, user });
    return { m, win, send, internals, user };
  }

  it('closes the agent\'s page and tells the renderer, keeping yours', () => {
    const { m, win, send, internals, user } = setUp();

    m.closeAgentPage('s1');

    expect(win.destroy).toHaveBeenCalledOnce();
    expect(internals.entries.get('s1')).toMatchObject({ agent: null, user });
    expect(send).toHaveBeenCalledWith('preview:state', 's1', 'agent', null);
  });

  it('does nothing without a page', () => {
    const { m, win, send } = setUp();
    m.closeAgentPage('s1');
    m.closeAgentPage('s1');
    m.closeAgentPage('unknown');
    expect(win.destroy).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
  });
});

describe('PreviewManager: your page\'s life', () => {
  type FakeContents = EventEmitter & { mainFrame: { executeJavaScript: ReturnType<typeof vi.fn> }; close: ReturnType<typeof vi.fn> };
  type Internals = {
    ensureEntry(sessionId: string, worktreePath: string, repoPath: string): { user: unknown };
    ensureUserPage(entry: unknown): { view: { webContents: FakeContents }; state: { url: string } };
    window: unknown;
    wirePage: unknown;
  };

  function setUp() {
    vi.mocked(WebContentsView).mockReset().mockImplementation(function () {
      return {
        setBackgroundColor: vi.fn(), setVisible: vi.fn(), setBounds: vi.fn(),
        webContents: Object.assign(new EventEmitter(), {
          id: 1, isDestroyed: () => false, isFocused: () => true, focus: vi.fn(), close: vi.fn(), stop: vi.fn(),
          loadURL: vi.fn(() => Promise.resolve()), setWindowOpenHandler: vi.fn(), getURL: () => '',
          mainFrame: { executeJavaScript: vi.fn(() => Promise.resolve()) },
          navigationHistory: { canGoBack: () => false, canGoForward: () => false },
        }),
      };
    });
    const ses = { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(), on: vi.fn(), clearStorageData: vi.fn(),
      webRequest: { onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn(), onHeadersReceived: vi.fn(), onCompleted: vi.fn(), onErrorOccurred: vi.fn() } };
    vi.mocked(session.fromPartition).mockReset().mockReturnValue(ses as never);
    const m = new PreviewManager();
    const internals = m as unknown as Internals;
    const send = vi.fn();
    const grove = { focus: vi.fn(), send, getZoomFactor: () => 1 };
    const contentView = { addChildView: vi.fn(), removeChildView: vi.fn() };
    internals.window = { isDestroyed: () => false, isFocused: () => true, webContents: grove, contentView };
    const entry = internals.ensureEntry('s1', path.resolve('/wt'), path.resolve('/repo'));
    const page = internals.ensureUserPage(entry);
    page.state.url = 'https://staging.test/';
    const wc = page.view.webContents;
    /** The sign-in question the Preview tab shows now. */
    const shown = (): PreviewLogin | null => (send.mock.calls.filter((c) => c[0] === 'preview:state' && c[2] === 'user').at(-1)?.[3] as PreviewPageState | null | undefined)?.login ?? null;
    const login = (url: string, over = {}) => {
      const event = { preventDefault: vi.fn() };
      const callback = vi.fn();
      wc.emit('login', event, { url, firstAuthAttempt: true }, { isProxy: false, realm: 'Team', ...over }, callback);
      return { event, callback };
    };
    return { m, internals, entry, page, wc, grove, send, contentView, ses, shown, login };
  }

  it('Close page ends your page, gives Grove the keyboard and keeps the sign-ins; the next address opens a new one', () => {
    const { m, internals, entry, page, wc, grove, send, contentView, ses } = setUp();
    m.closeUserPage('s1');
    expect(wc.close).toHaveBeenCalledOnce();
    expect(contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(page.view);
    expect(grove.focus).toHaveBeenCalledOnce();
    expect(send).toHaveBeenLastCalledWith('preview:state', 's1', 'user', null);
    expect(ses.clearStorageData).not.toHaveBeenCalled();
    m.closeUserPage('s1');
    m.closeUserPage('unknown');
    expect(wc.close).toHaveBeenCalledOnce();

    expect(internals.ensureUserPage(entry)).not.toBe(page);
    send.mockClear();
    // The closed page's last events aren't the new one's.
    wc.emit('did-start-loading');
    expect(send).not.toHaveBeenCalled();
  });

  it("asks for a name and password for the page's own site, and passes the answer on", () => {
    const { m, shown, login } = setUp();
    const { event, callback } = login('https://staging.test/');
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(shown()).toMatchObject({ site: 'staging.test', realm: 'Team', encrypted: true, failed: false });
    m.answerLogin('s1', shown()!.id, { username: 'ann', password: 'pw' });
    expect(callback).toHaveBeenCalledExactlyOnceWith('ann', 'pw');
    expect(shown()).toBeNull();
  });

  it('leaves a proxy as it is, and lets another site\'s picture go without, which its console says', () => {
    const { wc, shown, login } = setUp();
    expect(login('https://staging.test/', { isProxy: true }).event.preventDefault).not.toHaveBeenCalled();
    expect(wc.mainFrame.executeJavaScript).not.toHaveBeenCalled();
    const { event, callback } = login('https://ads.test/a.png?token=1');
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(callback).not.toHaveBeenCalled();
    expect(shown()).toBeNull();
    expect(wc.mainFrame.executeJavaScript).toHaveBeenCalledExactlyOnceWith('console.warn("https://ads.test asked for a name and password, and went without.")');
  });

  it('drops the question when the page goes elsewhere, is stopped, ends or is closed', () => {
    const { m, wc, shown, login } = setUp();
    for (const leave of [
      () => wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: 'https://staging.test/b' }),
      () => m.command('s1', 'user', 'stop'),
      () => wc.emit('render-process-gone', {}, { reason: 'crashed' }),
      () => m.closeUserPage('s1'),
    ]) {
      const { callback } = login('https://staging.test/');
      expect(shown()).not.toBeNull();
      leave();
      expect(callback).toHaveBeenCalledExactlyOnceWith();
      expect(shown()).toBeNull();
    }
  });

  it('lets you stop a page that keeps opening boxes, and keeps its alerts shut while it is hidden', () => {
    const { wc } = setUp();
    expect(vi.mocked(WebContentsView).mock.calls[0][0]?.webPreferences).toMatchObject({
      safeDialogs: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: expect.stringMatching(/preload[\\/]preview-preload\.js$/), nodeIntegrationInSubFrames: true,
    });
    const frame = Object.assign(new EventEmitter(), { executeJavaScript: vi.fn(() => Promise.resolve()) });
    wc.emit('frame-created', {}, { frame });
    expect(frame.executeJavaScript).not.toHaveBeenCalled();
    frame.emit('dom-ready');
    expect(frame.executeJavaScript).toHaveBeenCalledExactlyOnceWith(quietWhileHiddenScript());
  });

  it('opens a file of the worktree you typed by its name, and says when a page isn\'t there', () => {
    const { m, wc } = setUp();
    const loadURL = (wc as unknown as { loadURL: ReturnType<typeof vi.fn> }).loadURL;
    const wt = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-preview-typed-')));
    try {
      fs.mkdirSync(path.join(wt, 'dist'));
      fs.writeFileSync(path.join(wt, 'dist', 'index.html'), '');
      const go = (typed: string) => m.navigate('s1', wt, path.resolve('/repo'), 'user', typed);
      go('dist/index.html#top');
      expect(loadURL).toHaveBeenLastCalledWith(`${pathToFileURL(path.join(wt, 'dist', 'index.html')).href}#top`);
      expect(() => go('dist/other.html')).toThrow("There's no dist/other.html in this thread's worktree.");
      go('example.com/index.html');
      expect(loadURL).toHaveBeenLastCalledWith('https://example.com/index.html');
      go('localhost/index.html');
      expect(loadURL).toHaveBeenLastCalledWith('http://localhost/index.html');
    } finally {
      fs.rmSync(wt, { recursive: true, force: true });
    }
  });

  it("says in your page's console which kind of link it blocked, never where a redirect led", () => {
    const { wc } = setUp();
    const go = (event: string, url: string) => {
      const e = { preventDefault: vi.fn(), url, isMainFrame: true };
      wc.emit(event, e, url, false, true);
      expect(e.preventDefault).toHaveBeenCalledOnce();
      return String(wc.mainFrame.executeJavaScript.mock.calls.at(-1)?.[0]);
    };
    expect(go('will-navigate', 'mailto:ann@example.com')).toBe('console.warn("Blocked a mailto: link. The Preview opens web pages and files in this thread\'s worktree.")');
    const outside = go('will-redirect', pathToFileURL(path.resolve('/elsewhere/secret.html')).href);
    expect(outside).toContain("Blocked a link to a file outside this thread's worktree.");
    expect(outside).not.toContain('secret');
  });
});

describe('PreviewManager: the keyboard and your page', () => {
  function setUp() {
    const m = new PreviewManager();
    const send = vi.fn();
    const grove = { focus: vi.fn(), send, getZoomFactor: () => 1 };
    const wc = Object.assign(new EventEmitter(), { focus: vi.fn(), isFocused: vi.fn(() => true), isDestroyed: vi.fn(() => false), reload: vi.fn() });
    const view = { webContents: wc, setBounds: vi.fn(), setVisible: vi.fn() };
    const entry = { sessionId: 's1', agent: null, user: { view, visible: false }, viewport: null };
    const internals = m as unknown as { entries: Map<string, unknown>; window: unknown; wireUserExtras: (entry: unknown, wc: unknown) => void };
    const win = { isDestroyed: () => false, isFocused: vi.fn(() => true), webContents: grove };
    internals.window = win;
    internals.entries.set('s1', entry);
    internals.wireUserExtras(entry, wc);
    const press = (key: string, over = {}) => {
      const event = { preventDefault: vi.fn() };
      wc.emit('before-input-event', event, { type: 'keyDown', key, code: key, control: false, shift: false, alt: false, meta: false, ...over });
      return event;
    };
    return { m, wc, win, grove, send, press };
  }

  it('goes into the page only while it is on screen and Grove is in front', () => {
    const { m, wc, win } = setUp();
    expect(m.focusPage('s1')).toBe(false);
    m.setViewport('s1', { x: 0, y: 0, width: 100, height: 100 });
    expect(m.focusPage('s1')).toBe(true);
    expect(wc.focus).toHaveBeenCalledOnce();

    m.setViewport('s1', null);
    expect(m.focusPage('s1')).toBe(false);
    expect(m.focusPage('unknown')).toBe(false);
    m.setViewport('s1', { x: 0, y: 0, width: 100, height: 100 });
    // That would bring Grove over the app you went to.
    win.isFocused.mockReturnValueOnce(false);
    expect(m.focusPage('s1')).toBe(false);
    wc.isDestroyed.mockReturnValue(true);
    expect(m.focusPage('s1')).toBe(false);
    expect(wc.focus).toHaveBeenCalledOnce();
  });

  it('goes back into the page shown again after Grove hid it, if it was there and nothing in Grove took it', () => {
    const { m, wc, win, grove, send } = setUp();
    const bounds = { x: 0, y: 0, width: 100, height: 100 };
    const hideAndShow = (giveBack: boolean) => { m.setViewport('s1', null); m.setViewport('s1', bounds, giveBack); };
    m.setViewport('s1', bounds, true);
    expect(wc.focus).not.toHaveBeenCalled();

    m.setViewport('s1', null);
    expect(send).toHaveBeenCalledExactlyOnceWith('preview:key', 's1', { action: 'left' });
    expect(grove.focus).toHaveBeenCalledOnce();
    m.setViewport('s1', bounds, true);
    expect(wc.focus).toHaveBeenCalledOnce();

    hideAndShow(false);
    win.isFocused.mockReturnValue(false);
    hideAndShow(true);
    win.isFocused.mockReturnValue(true);
    wc.isFocused.mockReturnValue(false);
    hideAndShow(true);
    expect(wc.focus).toHaveBeenCalledOnce();
  });

  it('tells Grove of a press in the page, which its menus close on', () => {
    const { wc, send } = setUp();
    wc.emit('before-mouse-event', {}, { type: 'mouseMove' });
    expect(send).not.toHaveBeenCalled();
    wc.emit('before-mouse-event', {}, { type: 'mouseDown' });
    expect(send).toHaveBeenCalledExactlyOnceWith('preview:key', 's1', { action: 'clicked' });
  });

  it('comes back to Grove with F6 and Shift+F6, which Grove then acts on', () => {
    const { grove, send, press } = setUp();
    for (const shift of [false, true]) {
      const event = press('F6', { shift });
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(send).toHaveBeenLastCalledWith('preview:key', 's1', { action: 'key', key: 'F6', code: 'F6', ctrlKey: false, shiftKey: shift, altKey: false, metaKey: false });
    }
    expect(grove.focus).toHaveBeenCalledTimes(2);
    // First, or the key would act on a window without the keyboard.
    expect(grove.focus.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
  });

  it('leaves Tab and typing to the page', () => {
    const { grove, send, press } = setUp();
    for (const key of ['Tab', 'a', 'Escape']) expect(press(key).preventDefault).not.toHaveBeenCalled();
    expect(grove.focus).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('PreviewManager: find in your page', () => {
  function setUp() {
    const m = new PreviewManager();
    const send = vi.fn();
    let request = -1;
    const findInPage = vi.fn((_text: string, _opts: object) => ++request);
    const wc = Object.assign(new EventEmitter(), { isDestroyed: () => false, findInPage, stopFindInPage: vi.fn() });
    const page = { view: { webContents: wc }, state: { crashed: false, loading: false }, visible: true, find: null };
    const entry = { sessionId: 's1', agent: null, user: page };
    const internals = m as unknown as { entries: Map<string, unknown>; window: unknown; wireUserExtras: (entry: unknown, wc: unknown) => void };
    internals.window = { isDestroyed: () => false, webContents: { send, focus: vi.fn() } };
    internals.entries.set('s1', entry);
    internals.wireUserExtras(entry, wc);
    const answer = (requestId: number, over = {}) =>
      wc.emit('found-in-page', {}, { requestId, activeMatchOrdinal: 1, matches: 3, finalUpdate: true, ...over });
    return { m, wc, page, send, answer };
  }

  it('looks once for a text, then steps through its matches', () => {
    const { m, wc } = setUp();
    m.find('s1', 'user');
    // Chromium would go on to the next match.
    m.find('s1', 'user');
    m.find('s1', 'user', 'next');
    m.find('s1', 'user', 'previous');
    m.find('s1', 'users', 'next');
    expect(wc.findInPage.mock.calls).toEqual([
      ['user', { findNext: true, forward: true }],
      ['user', { findNext: false, forward: true }],
      ['user', { findNext: false, forward: false }],
      ['users', { findNext: true, forward: true }],
    ]);
  });

  it('sends the count of the latest search once it is complete', () => {
    const { m, send, answer } = setUp();
    m.find('s1', 'use');
    m.find('s1', 'user');
    answer(0);
    answer(1, { finalUpdate: false });
    expect(send).not.toHaveBeenCalled();
    answer(1);
    expect(send).toHaveBeenCalledExactlyOnceWith('preview:found', 's1', { at: 1, of: 3 });
  });

  it('looks again once another page has loaded, unless it was closed', () => {
    const { m, wc, send, answer } = setUp();
    m.find('s1', 'user');
    wc.emit('did-navigate', {}, 'http://localhost/2');
    expect(send).toHaveBeenLastCalledWith('preview:found', 's1', null);
    answer(0);
    expect(send).toHaveBeenCalledOnce();
    wc.emit('did-stop-loading');
    wc.emit('did-stop-loading');
    expect(wc.findInPage).toHaveBeenCalledTimes(2);

    m.find('s1', null);
    expect(wc.stopFindInPage).toHaveBeenLastCalledWith('keepSelection');
    wc.emit('did-navigate', {}, 'http://localhost/3');
    wc.emit('did-stop-loading');
    expect(wc.findInPage).toHaveBeenCalledTimes(2);
  });

  it('looks again when the app itself goes to another page, once that is drawn', () => {
    vi.useFakeTimers();
    try {
      const { m, wc, send } = setUp();
      const goTo = (url: string, mainFrame = true) => {
        wc.emit('did-navigate-in-page', {}, url, mainFrame);
        wc.emit('did-stop-loading');
      };
      wc.emit('did-navigate', {}, 'http://localhost/');
      m.find('s1', 'user');
      goTo('http://localhost/#top');
      goTo('http://localhost/frame', false);
      vi.runAllTimers();
      expect(wc.findInPage).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();

      goTo('http://localhost/users');
      expect(send).toHaveBeenLastCalledWith('preview:found', 's1', null);
      expect(wc.findInPage).toHaveBeenCalledOnce();
      vi.runAllTimers();
      expect(wc.stopFindInPage).toHaveBeenLastCalledWith('clearSelection');
      expect(wc.findInPage).toHaveBeenCalledTimes(2);
      expect(wc.findInPage).toHaveBeenLastCalledWith('user', { findNext: true, forward: true });
      goTo('http://localhost/users#/new');
      vi.runAllTimers();
      expect(wc.findInPage).toHaveBeenCalledTimes(3);

      goTo('http://localhost/');
      m.find('s1', null);
      vi.runAllTimers();
      expect(wc.findInPage).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops on an empty box, which Chromium refuses to look for, and leaves a crashed page alone', () => {
    const { m, wc, page } = setUp();
    m.find('s1', '');
    expect(wc.stopFindInPage).toHaveBeenLastCalledWith('clearSelection');
    page.state.crashed = true;
    m.find('s1', 'user');
    m.find('unknown', 'user');
    expect(wc.findInPage).not.toHaveBeenCalled();
  });
});

describe('PreviewManager: pop-ups', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(frameWasUsed).mockReset().mockResolvedValue(false);
  });

  type FakeFrame = { url: string; origin: string; executeJavaScript: ReturnType<typeof vi.fn> };
  const frame = (url: string): FakeFrame => ({ url, origin: new URL(url).origin, executeJavaScript: vi.fn(() => Promise.resolve()) });

  function setUp(kind: 'user' | 'agent' = 'user') {
    const m = new PreviewManager();
    const main = Object.assign(frame('https://app.test/page'), { framesInSubtree: [] as FakeFrame[] });
    main.framesInSubtree.push(main);
    const embed = frame('https://ads.test/ad');
    let handler!: (details: { url: string; referrer: { url: string }; postBody?: unknown }) => unknown;
    const wc = Object.assign(new EventEmitter(), {
      mainFrame: main,
      focusedFrame: null as FakeFrame | null,
      isDestroyed: () => false,
      getURL: () => '',
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      debugger: {},
      loadURL: vi.fn(() => Promise.resolve()),
      setWindowOpenHandler: (fn: typeof handler) => { handler = fn; },
    });
    const add = vi.fn();
    const entry = { sessionId: 's1', worktreePath: path.resolve('/wt'), user: null, agent: { log: { add } } };
    (m as unknown as { wirePage: (entry: unknown, kind: string, wc: unknown) => void }).wirePage(entry, kind, wc);
    const open = (url: string, referrer = '', postBody?: unknown) => { expect(handler({ url, referrer: { url: referrer }, postBody })).toEqual({ action: 'deny' }); };
    const embedAd = () => { main.framesInSubtree.push(embed); };
    const click = () => { wc.emit('before-mouse-event', {}, { type: 'mouseDown' }); wc.emit('before-mouse-event', {}, { type: 'mouseUp' }); };
    /** Long enough for a frame to have started opening the address. */
    const settle = () => vi.advanceTimersByTimeAsync(300);
    return { wc, main, embed, embedAd, open, click, settle, add };
  }

  it('opens one in the same page as a link in it would, not as an address you typed', async () => {
    const { wc, main, open } = setUp();
    open('https://bank.test/send', 'https://app.test/');
    expect(main.executeJavaScript).toHaveBeenCalledExactlyOnceWith(openInTabScript('https://bank.test/send', true));
    open('https://bank.test/help');
    expect(main.executeJavaScript).toHaveBeenLastCalledWith(openInTabScript('https://bank.test/help', false));
    // loadURL would send SameSite=Strict cookies.
    await vi.runAllTimersAsync();
    expect(wc.loadURL).not.toHaveBeenCalled();
  });

  it('never puts one opened empty in place of your page, and says why', () => {
    const { main, open } = setUp();
    for (const url of ['', 'about:blank', 'about:blank#x']) {
      main.executeJavaScript.mockClear();
      open(url, 'https://app.test/');
      expect(main.executeJavaScript).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Blocked an empty pop-up window.'));
    }
  });

  it('sends a form on with its fields, from the frame it was in only', async () => {
    const { main, embedAd, open, settle } = setUp();
    const post = (contentType: string) => ({ contentType, data: [{ type: 'rawData', bytes: Buffer.from('a=1+2&') }, { type: 'rawData', bytes: Buffer.from('b=%C3%A9&a=3') }] });
    open('https://bank.test/send', 'https://app.test/', post('application/x-www-form-urlencoded'));
    expect(main.executeJavaScript).toHaveBeenCalledExactlyOnceWith(openInTabScript('https://bank.test/send', true, [['a', '1 2'], ['b', '\uf7c3\uf7a9'], ['a', '3']]));
    // A page in Windows-1252: its é is one byte, and stays one.
    open('https://bank.test/send', 'https://app.test/', { contentType: 'application/x-www-form-urlencoded', data: [{ type: 'rawData', bytes: Buffer.from('q=caf%E9%2B=') }] });
    expect(main.executeJavaScript).toHaveBeenLastCalledWith(openInTabScript('https://bank.test/send', true, [['q', 'caf\uf7e9+=']]));
    open('https://bank.test/send', 'https://app.test/', post('multipart/form-data'));
    expect(main.executeJavaScript).toHaveBeenLastCalledWith(openInTabScript('https://bank.test/send', true));

    embedAd();
    vi.mocked(frameWasUsed).mockResolvedValue(true);
    open('https://bank.test/send', 'https://ads.test/', post('application/x-www-form-urlencoded'));
    await settle();
    expect(main.executeJavaScript).toHaveBeenLastCalledWith('console.warn("Blocked pop-up to https://bank.test/send")');
  });

  it("opens an embedded frame's from that frame, so Chromium's rule for frames applies", () => {
    const { main, embed, embedAd, open } = setUp();
    embedAd();
    open('https://bank.test/send', 'https://ads.test/');
    expect(embed.executeJavaScript).toHaveBeenCalledOnce();
    expect(main.executeJavaScript).not.toHaveBeenCalled();
  });

  it("takes one with no referrer to come from the frame just clicked in, and blocks it when nobody clicked", () => {
    const { wc, main, embed, embedAd, open, click } = setUp('agent');
    embedAd();
    wc.focusedFrame = main;
    open('http://localhost:3000/a');
    expect(main.executeJavaScript).not.toHaveBeenCalled();
    click();
    open('http://localhost:3000/b');
    expect(main.executeJavaScript).toHaveBeenCalledOnce();
    wc.focusedFrame = embed;
    open('http://localhost:3000/c');
    expect(embed.executeJavaScript).toHaveBeenCalledOnce();
  });

  it("takes a key pressed in the page for use of it too, but not the click that opened the page", () => {
    const { wc, main, embedAd, open, click } = setUp('agent');
    embedAd();
    click();
    wc.emit('input-event', {}, { type: 'mouseDown' });
    wc.emit('did-navigate', {}, 'https://app.test/page');
    wc.emit('input-event', {}, { type: 'mouseUp' });
    open('http://localhost:3000/a');
    expect(main.executeJavaScript).not.toHaveBeenCalled();
    wc.emit('input-event', {}, { type: 'rawKeyDown' });
    open('http://localhost:3000/b');
    expect(main.executeJavaScript).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(5_000);
    open('http://localhost:3000/c');
    expect(main.executeJavaScript).toHaveBeenCalledOnce();
  });

  it("opens one for a frame you clicked in whose sandbox can't move the page, once the frame has tried", async () => {
    const { wc, main, embed, embedAd, open, settle } = setUp();
    embedAd();
    vi.mocked(frameWasUsed).mockResolvedValue(true);
    open('https://docs.test/a', 'https://ads.test/');
    expect(embed.executeJavaScript).toHaveBeenCalledOnce();
    expect(main.executeJavaScript).not.toHaveBeenCalled();
    await settle();
    expect(frameWasUsed).toHaveBeenCalledExactlyOnceWith(wc.debugger, 'https://ads.test/ad', true);
    expect(main.executeJavaScript).toHaveBeenCalledExactlyOnceWith(openInTabScript('https://docs.test/a', false));

    // Without scripts it can't have asked by itself.
    embed.executeJavaScript.mockRejectedValue('Script not run');
    open('https://docs.test/b', 'https://ads.test/');
    await settle();
    expect(frameWasUsed).toHaveBeenLastCalledWith(wc.debugger, 'https://ads.test/ad', false);
  });

  it('leaves it to the frame when that worked', async () => {
    const { wc, main, embedAd, open, settle } = setUp();
    embedAd();
    open('https://docs.test/a', 'https://ads.test/');
    wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    await settle();
    expect(frameWasUsed).not.toHaveBeenCalled();
    expect(main.executeJavaScript).not.toHaveBeenCalled();

    // Another frame's load, or a new #part of the page, isn't it.
    open('https://docs.test/b', 'https://ads.test/');
    wc.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    await settle();
    expect(frameWasUsed).toHaveBeenCalledOnce();
  });

  it("drops one from a frame you didn't click in, and says so in your page's console", async () => {
    const { main, embedAd, open, settle } = setUp();
    embedAd();
    open('https://docs.test/a', 'https://ads.test/');
    await settle();
    expect(main.executeJavaScript).toHaveBeenCalledExactlyOnceWith('console.warn("Blocked pop-up to https://docs.test/a")');
    // With no telling whose it is, and for an address that isn't allowed.
    open('https://docs.test/b');
    open('vscode://file/x', 'https://app.test/');
    expect(main.executeJavaScript.mock.calls.slice(1)).toEqual([['console.warn("Blocked pop-up to https://docs.test/b")'], ['console.warn("Blocked pop-up to vscode://file/x")']]);
  });

  it("logs one the agent's page drops, and leaves its DevTools connection alone", async () => {
    const { embedAd, open, settle, add } = setUp('agent');
    embedAd();
    open('http://localhost:3000/a', 'https://ads.test/');
    await settle();
    expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Blocked pop-up to http://localhost:3000/a' }));
    expect(frameWasUsed).not.toHaveBeenCalled();
  });

  it("still blocks one the page's rules don't allow, and logs it", () => {
    const { main, open, add } = setUp('agent');
    for (const url of ['https://example.com/', 'vscode://file/x', pathToFileURL(path.resolve('/elsewhere/x.html')).href]) {
      open(url, 'https://app.test/');
      expect(add).toHaveBeenLastCalledWith(expect.objectContaining({ text: `Blocked pop-up to ${url}` }));
    }
    expect(main.executeJavaScript).not.toHaveBeenCalled();
  });
});

describe('PreviewManager: what the agent\'s page can\'t open', () => {
  function setUp() {
    const sent: { method: string; params?: Record<string, unknown>; session?: string }[] = [];
    const dbg = Object.assign(new EventEmitter(), {
      isAttached: () => sent.length > 0,
      attach: vi.fn(),
      sendCommand: vi.fn((method: string, params?: Record<string, unknown>, session?: string) => {
        sent.push({ method, params, session });
        return Promise.resolve({});
      }),
    });
    const wc = { isDestroyed: () => false, debugger: dbg };
    const add = vi.fn();
    const page = { log: { add }, network: { handle: vi.fn() }, emulation: { ...DEFAULT_EMULATION }, ensureDebugger: () => {}, devtoolsReady: Promise.resolve() };
    (new PreviewManager() as unknown as { wireDevTools: (page: unknown, wc: unknown) => void }).wireDevTools(page, wc);
    return { sent, dbg, add, page };
  }
  const shut = (session?: string) => [
    expect.objectContaining({ method: 'Page.setInterceptFileChooserDialog', params: { enabled: true }, session }),
    expect.objectContaining({ method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: keepShutScript(), runImmediately: true }, session }),
    expect.objectContaining({ method: 'Target.setAutoAttach', session }),
  ];

  it('is set up before the page\'s first load', async () => {
    const { sent, page } = setUp();
    expect(sent).toEqual(expect.arrayContaining(shut()));
    await page.devtoolsReady;
  });

  it('is set up in a frame from another site before the frame may run', async () => {
    const { sent, dbg } = setUp();
    sent.length = 0;
    dbg.emit('message', {}, 'Target.attachedToTarget', { sessionId: 'frame-1', targetInfo: { type: 'iframe' } });
    expect(sent.map((s) => s.method)).not.toContain('Runtime.runIfWaitingForDebugger');
    await vi.waitFor(() => { expect(sent.at(-1)).toMatchObject({ method: 'Runtime.runIfWaitingForDebugger', session: 'frame-1' }); });
    expect(sent).toEqual(expect.arrayContaining(shut('frame-1')));
  });

  it('logs a file picker it closed', () => {
    const { dbg, add } = setUp();
    dbg.emit('message', {}, 'Page.fileChooserOpened', { mode: 'selectSingle' });
    expect(add).toHaveBeenCalledExactlyOnceWith({ kind: 'page', level: 'warning', text: KEPT_SHUT.files });
  });
});

describe('PreviewManager: a new agent page\'s first load', () => {
  type WarmUp = (entry: unknown, page: unknown) => Promise<void>;

  function setUp() {
    const m = new PreviewManager();
    const internals = m as unknown as { entries: Map<string, unknown>; window: unknown; warmUpAgentPage: WarmUp };
    internals.window = { isDestroyed: () => false, webContents: { send: vi.fn() } };
    let url = '';
    const wc = Object.assign(new EventEmitter(), {
      getURL: () => url,
      isDestroyed: () => false,
      navigationHistory: { clear: vi.fn(), canGoBack: () => false, canGoForward: () => false },
      loadURL: vi.fn(async (to: string) => { url = to; wc.emit('did-navigate', {}, to); }),
    });
    const page = { win: { isDestroyed: () => false, webContents: wc }, state: { url: '' }, devtoolsReady: Promise.resolve(), warmUp: null, warmingUp: false };
    const entry = { sessionId: 's1', agent: page, user: null };
    internals.entries.set('s1', entry);
    return { warmUp: () => internals.warmUpAgentPage.call(m, entry, page), wc, page };
  }

  it('loads a blank page once, however many callers ask, and clears it from history once a real page commits', async () => {
    const { warmUp, wc, page } = setUp();
    await Promise.all([warmUp(), warmUp()]);
    expect(wc.loadURL).toHaveBeenCalledOnce();
    expect(wc.loadURL).toHaveBeenCalledWith('about:blank');
    expect(page.warmingUp).toBe(true);
    expect(wc.navigationHistory.clear).not.toHaveBeenCalled();

    await wc.loadURL('http://localhost:5173/');
    expect(page.warmingUp).toBe(false);
    expect(wc.navigationHistory.clear).toHaveBeenCalledOnce();
    await wc.loadURL('http://localhost:5173/about');
    expect(wc.navigationHistory.clear).toHaveBeenCalledOnce();
  });

  it('leaves a page that already has something loaded alone', async () => {
    const { warmUp, wc } = setUp();
    await wc.loadURL('http://localhost:5173/');
    await warmUp();
    expect(wc.loadURL).toHaveBeenCalledOnce();
  });
});

describe('PreviewManager: the agent\'s device settings', () => {
  type Emulate = (sessionId: string, changes: object, call: PreviewCall) => Promise<string>;
  type Internals = { entries: Map<string, unknown>; window: unknown; agentEmulate: Emulate };

  function setUp() {
    const m = new PreviewManager();
    const internals = m as unknown as Internals;
    const send = vi.fn();
    internals.window = { isDestroyed: () => false, webContents: { send } };
    const sendCommand = vi.fn(async (_method: string, _params?: object) => ({}));
    const wc = {
      isDestroyed: () => false,
      isLoading: () => false,
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      debugger: { isAttached: () => true, sendCommand },
    };
    const agent = {
      win: { isDestroyed: () => false, webContents: wc },
      state: { url: 'http://localhost:5173/', title: '', loading: false, canGoBack: false, canGoForward: false, error: null, crashed: false, lastAction: null },
      emulation: { colorScheme: 'default', reducedMotion: false, network: 'none', cpuSlowdown: 1 },
      ensureDebugger: vi.fn(),
    };
    internals.entries.set('s1', { sessionId: 's1', worktreePath: path.join(os.tmpdir(), 'wt'), agent, user: null });
    return { emulate: (sessionId: string, changes: object) => internals.agentEmulate.call(m, sessionId, changes, new PreviewCall()), send, sendCommand };
  }

  const lastState = (send: ReturnType<typeof vi.fn>) => send.mock.calls.filter((c) => c[2] === 'agent').at(-1)?.[3];

  it('tells the Preview tab which settings differ, and clears them when they\'re back to normal', async () => {
    vi.useFakeTimers();
    const { emulate, send, sendCommand } = setUp();

    const dark = emulate('s1', { colorScheme: 'dark', cpuSlowdown: 4 });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(dark).resolves.toContain('CPU: 4× slower');
    expect(sendCommand).toHaveBeenCalledWith('Emulation.setCPUThrottlingRate', { rate: 4 });
    expect(lastState(send)).toMatchObject({
      emulation: { colorScheme: 'dark', reducedMotion: false, network: 'none', cpuSlowdown: 4 },
      lastAction: { text: 'Switched to dark mode, 4× slower CPU' },
    });

    const back = emulate('s1', { colorScheme: 'default', cpuSlowdown: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    await back;
    expect(lastState(send)).toMatchObject({ emulation: null });
  });

  it('shows what the page has when a setting fails partway', async () => {
    const { emulate, send, sendCommand } = setUp();
    sendCommand.mockImplementation(async (method: string) => {
      if (method === 'Network.emulateNetworkConditions') throw new Error('Inspected target navigated or closed');
      return {};
    });
    await expect(emulate('s1', { colorScheme: 'dark', network: 'slow-4g' })).rejects.toThrow('Inspected target navigated or closed');
    // Dark mode went through; the network didn't.
    expect(lastState(send)).toMatchObject({ emulation: { colorScheme: 'dark', network: 'none' } });
    expect(lastState(send).lastAction).toBeNull();
  });
});

describe('previewPartition', () => {
  it('gives each project one store kept on disk, whatever the path\'s case', () => {
    const a = previewPartition('C:/dev/App', true);
    expect(a).toMatch(/^persist:grove-preview-[0-9a-f]{16}$/);
    expect(previewPartition('c:/DEV/app', true)).toBe(a);
    expect(previewPartition('C:/dev/other', true)).not.toBe(a);
  });

  it('gives a dev build its own store, which the installed app\'s encrypted cookies would break', () => {
    expect(previewPartition('C:/dev/App', false)).toMatch(/^persist:grove-preview-dev-[0-9a-f]{16}$/);
    expect(previewPartition('C:/dev/App', false).slice(-16)).toBe(previewPartition('C:/dev/App', true).slice(-16));
  });
});

describe('isOffMachineRequest, blocksCookies and withoutHeader', () => {
  it('counts requests to other sites, in any scheme, as off this machine', () => {
    expect(isOffMachineRequest('https://github.com/login')).toBe(true);
    expect(isOffMachineRequest('wss://api.example.com/socket')).toBe(true);
    for (const local of ['http://localhost:3000/', 'ws://localhost:5173/', 'http://127.0.0.1:8080', 'http://[::1]:3000', 'http://app.localhost/']) {
      expect(isOffMachineRequest(local)).toBe(false);
    }
    expect(isOffMachineRequest('file:///C:/repo/index.html')).toBe(false);
    expect(isOffMachineRequest('data:text/plain,hi')).toBe(false);
    expect(isOffMachineRequest('not a url')).toBe(false);
  });

  it('blocks cookies to other sites for the agent\'s page and for workers a local page started', () => {
    const site = 'https://github.com/api';
    expect(blocksCookies('agent', site, 'http://localhost:3000/')).toBe(true);
    expect(blocksCookies('user', site, 'http://localhost:3000/')).toBe(false);
    // A service worker's request has no page; its referrer is its own origin.
    expect(blocksCookies(null, site, 'http://localhost:3000/')).toBe(true);
    expect(blocksCookies(null, site, '')).toBe(true);
    expect(blocksCookies(null, site, undefined)).toBe(true);
    expect(blocksCookies(null, site, 'https://github.com/sw.js')).toBe(false);
    // Local requests keep their cookies, whoever makes them.
    expect(blocksCookies('agent', 'http://localhost:3000/api', 'http://localhost:3000/')).toBe(false);
    expect(blocksCookies(null, 'ws://127.0.0.1:5173/', '')).toBe(false);
  });

  it('drops a header in any case and keeps the rest', () => {
    expect(withoutHeader({ Cookie: 'a=1', cookie: 'b=2', Accept: '*/*' }, 'cookie')).toEqual({ Accept: '*/*' });
    expect(withoutHeader({ 'Set-Cookie': ['a=1'], 'content-type': ['text/html'] }, 'set-cookie')).toEqual({ 'content-type': ['text/html'] });
  });
});

describe('PreviewManager: one store per project', () => {
  type Handler = (details: Record<string, unknown>, callback: (r: unknown) => void) => void;
  type Internals = {
    ensureEntry(sessionId: string, worktreePath: string, repoPath: string): { partition: string; user: unknown; agent: unknown };
    entries: Map<string, { partition: string; user: unknown; agent: unknown }>;
  };

  function fakeSession() {
    const handlers: Record<string, Handler> = {};
    const capture = (name: string) => vi.fn((fn: Handler) => { handlers[name] = fn; });
    return {
      handlers,
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      setDevicePermissionHandler: vi.fn(),
      webRequest: {
        onBeforeRequest: capture('beforeRequest'),
        onBeforeSendHeaders: capture('beforeSendHeaders'),
        onHeadersReceived: capture('headersReceived'),
        onCompleted: vi.fn(),
        onErrorOccurred: vi.fn(),
      },
      on: vi.fn(),
      clearStorageData: vi.fn(() => Promise.resolve()),
      clearCache: vi.fn(() => Promise.resolve()),
      clearAuthCache: vi.fn(() => Promise.resolve()),
    };
  }

  const contents = (id: number, url = 'http://localhost:3000/') =>
    ({ id, isDestroyed: () => false, getURL: () => url, reload: vi.fn(), mainFrame: { executeJavaScript: vi.fn((_code: string) => Promise.resolve()) } });
  const userPage = (id: number, url?: string) => ({ view: { webContents: contents(id, url) } });
  const agentPage = (id: number, url?: string) => ({ win: { isDestroyed: () => false, webContents: contents(id, url) } });

  const repo = path.resolve('/projects/app');
  const wt1 = path.join(repo, 'wt1');
  const wt2 = path.join(repo, 'wt2');
  let ses: ReturnType<typeof fakeSession>;
  let m: PreviewManager;
  let internals: Internals;

  beforeEach(() => {
    ses = fakeSession();
    vi.mocked(session.fromPartition).mockReset().mockReturnValue(ses as never);
    m = new PreviewManager();
    internals = m as unknown as Internals;
  });

  function request(handler: string, details: Record<string, unknown>): unknown {
    let result: unknown;
    ses.handlers[handler](details, (r) => { result = r; });
    return result;
  }

  it('sets up a project\'s store once, for all its threads', () => {
    const a = internals.ensureEntry('s1', wt1, repo);
    const b = internals.ensureEntry('s2', wt2, repo);
    expect(a.partition).toBe(b.partition);
    expect(ses.webRequest.onBeforeRequest).toHaveBeenCalledOnce();
    expect(internals.ensureEntry('s3', '/elsewhere/wt', '/elsewhere').partition).not.toBe(a.partition);
  });

  describe('files', () => {
    let base: string;
    let file: string;
    const ask = (details: Record<string, unknown>) =>
      new Promise((resolve) => ses.handlers.beforeRequest({ resourceType: 'mainFrame', ...details }, resolve));

    beforeEach(() => {
      base = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-preview-files-'));
      fs.mkdirSync(path.join(base, 'wt1'));
      fs.mkdirSync(path.join(base, 'wt2'));
      fs.writeFileSync(path.join(base, 'wt2', 'index.html'), '');
      fs.writeFileSync(path.join(base, 'wt2', '.env'), '');
      file = pathToFileURL(path.join(base, 'wt2', 'index.html')).href;
    });
    afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

    it('loads a file only for the page whose worktree holds it', async () => {
      internals.ensureEntry('s1', path.join(base, 'wt1'), repo).user = userPage(1);
      internals.ensureEntry('s2', path.join(base, 'wt2'), repo).user = userPage(2);

      expect(await ask({ url: file, webContentsId: 2 })).toEqual({ cancel: false });
      expect(await ask({ url: file, webContentsId: 1 })).toEqual({ cancel: true });
      // A request no open page made has no worktree, so no file loads.
      expect(await ask({ url: file, webContentsId: 99 })).toEqual({ cancel: true });
      expect(await ask({ url: file })).toEqual({ cancel: true });
      expect(await ask({ url: 'https://example.com/', webContentsId: 1 })).toEqual({});
    });

    it("says in your page's console why a file it fetched was blocked", async () => {
      const page = userPage(2);
      const run = vi.fn((_code: string) => Promise.resolve());
      Object.assign(page.view.webContents, { mainFrame: { executeJavaScript: run } });
      internals.ensureEntry('s2', path.join(base, 'wt2'), repo).user = page;

      expect(await ask({ url: file.replace('index.html', '.env'), webContentsId: 2, resourceType: 'xhr' })).toEqual({ cancel: true });
      expect(run).toHaveBeenCalledOnce();
      expect(run.mock.calls[0][0]).toMatch(/^console\.warn\("Blocked a file that isn't a web file.*\.env\..*dev server\."\)$/);
    });
  });

  it('sends no cookies from the agent\'s page or a local worker to other sites, and takes none back', () => {
    internals.ensureEntry('s1', wt1, repo).user = userPage(1);
    internals.entries.get('s1')!.agent = agentPage(2);
    const requestHeaders = { Cookie: 'session=secret', Accept: '*/*' };
    const responseHeaders = { 'Set-Cookie': ['planted=1'], 'Content-Type': ['text/html'] };
    const local = 'http://localhost:3000/';
    const send = (url: string, webContentsId: number | undefined, referrer = local) =>
      request('beforeSendHeaders', { url, webContentsId, referrer, requestHeaders });
    const reply = (url: string, webContentsId: number | undefined, referrer = local) =>
      request('headersReceived', { url, webContentsId, referrer, responseHeaders });

    expect(send('https://github.com/api', 2)).toEqual({ requestHeaders: { Accept: '*/*' } });
    expect(reply('https://github.com/login', 2)).toEqual({ responseHeaders: { 'Content-Type': ['text/html'] } });
    // A service worker the local page started: no page, local referrer.
    expect(send('https://github.com/api', undefined)).toEqual({ requestHeaders: { Accept: '*/*' } });
    expect(reply('https://github.com/login', undefined, '')).toEqual({ responseHeaders: { 'Content-Type': ['text/html'] } });

    expect(send('http://localhost:3000/api', 2)).toEqual({});
    expect(reply('http://localhost:3000/login', 2)).toEqual({});
    expect(send('https://github.com/api', 1)).toEqual({});
    expect(reply('https://github.com/login', 1)).toEqual({});
    expect(send('https://github.com/api', undefined, 'https://github.com/sw.js')).toEqual({});
  });

  it('lets your page copy to the clipboard, but not the agent\'s, which logs it', () => {
    const add = vi.fn();
    const entry = internals.ensureEntry('s1', wt1, repo);
    entry.user = userPage(1);
    entry.agent = { ...agentPage(2), log: { add } };
    const ask = ses.setPermissionRequestHandler.mock.calls[0][0] as (wc: unknown, permission: string, callback: (ok: boolean) => void) => void;
    const check = ses.setPermissionCheckHandler.mock.calls[0][0] as (wc: unknown, permission: string) => boolean;
    const allowed = (id: number, permission: string) => {
      let ok: boolean | undefined;
      ask(contents(id), permission, (r) => { ok = r; });
      expect(check(contents(id), permission)).toBe(ok);
      return ok;
    };
    expect(allowed(1, 'clipboard-sanitized-write')).toBe(true);
    expect(add).not.toHaveBeenCalled();
    expect(allowed(2, 'clipboard-sanitized-write')).toBe(false);
    expect(add).toHaveBeenCalledExactlyOnceWith({ kind: 'page', level: 'warning', text: KEPT_SHUT.copy });
    for (const id of [1, 2]) expect(allowed(id, 'clipboard-read')).toBe(false);
  });

  it("says in your page's console what it may not use, and leaves the agent's page's alone", () => {
    const entry = internals.ensureEntry('s1', wt1, repo);
    entry.user = userPage(1);
    entry.agent = { ...agentPage(2), log: { add: vi.fn() } };
    const ask = ses.setPermissionRequestHandler.mock.calls[0][0] as (wc: unknown, permission: string, callback: (ok: boolean) => void) => void;
    const [mine, agents] = [contents(1), contents(2)];
    const callback = vi.fn();
    ask(mine, 'geolocation', callback);
    ask(agents, 'geolocation', callback);
    expect(callback.mock.calls).toEqual([[false], [false]]);
    expect(mine.mainFrame.executeJavaScript.mock.calls[0][0]).toContain('Grove Bench refused this page \\"geolocation\\"');
    expect(agents.mainFrame.executeJavaScript).not.toHaveBeenCalled();
  });

  it('closing a thread keeps the project\'s sign-ins', () => {
    internals.ensureEntry('s1', wt1, repo);
    m.close('s1');
    expect(ses.clearStorageData).not.toHaveBeenCalled();
    expect(ses.clearCache).not.toHaveBeenCalled();
  });

  it('Clear sign-ins empties the project\'s store and reloads its open pages only', async () => {
    const mine = userPage(1);
    const mineAgent = agentPage(2);
    const blank = userPage(3, '');
    internals.ensureEntry('s1', wt1, repo).user = mine;
    internals.entries.get('s1')!.agent = mineAgent;
    internals.ensureEntry('s2', wt2, repo).user = blank;
    const other = userPage(4);
    internals.ensureEntry('s3', '/elsewhere/wt', '/elsewhere').user = other;

    await m.clearSignIns(repo);

    expect(session.fromPartition).toHaveBeenLastCalledWith(previewPartition(repo, false));
    expect(ses.clearStorageData).toHaveBeenCalledOnce();
    expect(ses.clearCache).toHaveBeenCalledOnce();
    expect(ses.clearAuthCache).toHaveBeenCalledOnce();
    expect(mine.view.webContents.reload).toHaveBeenCalledOnce();
    expect(mineAgent.win.webContents.reload).toHaveBeenCalledOnce();
    expect(blank.view.webContents.reload).not.toHaveBeenCalled();
    expect(other.view.webContents.reload).not.toHaveBeenCalled();
  });

  it('Remove project clears its store only if Preview was used there', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-preview-'));
    vi.mocked(app.getPath).mockReturnValue(userData);
    try {
      await m.forgetProject(repo);
      expect(ses.clearStorageData).not.toHaveBeenCalled();

      const name = previewPartition(repo, false).slice('persist:'.length);
      fs.mkdirSync(path.join(userData, 'Partitions', name), { recursive: true });
      await m.forgetProject(repo);
      expect(ses.clearStorageData).toHaveBeenCalledOnce();
    } finally {
      vi.mocked(app.getPath).mockImplementation((n: string) => `/mock/${n}`);
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });
});
