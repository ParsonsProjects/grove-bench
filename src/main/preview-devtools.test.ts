import { EventEmitter } from 'node:events';
import type { Debugger } from 'electron';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EVAL_TIMEOUT_MS, emulationCommands, evaluateInPage, frameWasUsed, runInPage, type DevToolsSend } from './preview-devtools.js';
import { DEFAULT_EMULATION } from '../shared/preview-emulation.js';

describe('emulationCommands', () => {
  it('sends the real settings back for the defaults', () => {
    expect(emulationCommands(DEFAULT_EMULATION)).toEqual([
      { method: 'Emulation.setEmulatedMedia', params: { features: [{ name: 'prefers-color-scheme', value: '' }, { name: 'prefers-reduced-motion', value: '' }] }, sets: ['colorScheme', 'reducedMotion'] },
      { method: 'Network.emulateNetworkConditions', params: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, sets: ['network'] },
      { method: 'Emulation.setCPUThrottlingRate', params: { rate: 1 }, sets: ['cpuSlowdown'] },
    ]);
  });

  it('uses Chrome DevTools\' network presets', () => {
    const net = (network: Parameters<typeof emulationCommands>[0]['network']) =>
      emulationCommands({ ...DEFAULT_EMULATION, network })[1].params;
    expect(net('3g')).toEqual({ offline: false, latency: 2000, downloadThroughput: 50_000, uploadThroughput: 50_000 });
    expect(net('slow-4g')).toEqual({ offline: false, latency: 562.5, downloadThroughput: 180_000, uploadThroughput: 84_375 });
    expect(net('fast-4g')).toEqual({ offline: false, latency: 165, downloadThroughput: 1_012_500, uploadThroughput: 168_750 });
    expect(net('offline')).toEqual({ offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  });

  it('sets dark mode, reduced motion and a slower CPU', () => {
    const [media, , cpu] = emulationCommands({ colorScheme: 'dark', reducedMotion: true, network: 'none', cpuSlowdown: 4 });
    expect(media.params).toEqual({ features: [{ name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    expect(cpu.params).toEqual({ rate: 4 });
  });
});

/** The object group an evaluateInPage call used. */
function groupOf(send: ReturnType<typeof vi.fn>): string {
  const call = send.mock.calls.find(([m]) => m === 'Runtime.evaluate' || m === 'Runtime.releaseObjectGroup');
  return (call?.[1] as { objectGroup: string }).objectGroup;
}

/** A fake DevTools connection answering by method. */
function fakeSend(answers: Record<string, unknown>) {
  const send = vi.fn(async (method: string, _params?: object) => {
    const answer = answers[method];
    if (answer instanceof Error) throw answer;
    return answer ?? {};
  });
  return send as typeof send & DevToolsSend;
}

describe('runInPage', () => {
  it('returns the value of one of Grove\'s scripts, and says when the page was replaced in the middle of it', async () => {
    const send = fakeSend({ 'Runtime.evaluate': { result: { type: 'object', value: { ok: true } } } });
    await expect(runInPage(send, '(1)')).resolves.toEqual({ ok: true });
    expect(send).toHaveBeenCalledExactlyOnceWith('Runtime.evaluate', { expression: '(1)', returnByValue: true });
    for (const message of ['Inspected target navigated or closed', 'Execution context was destroyed.', 'Cannot find context with specified id']) {
      await expect(runInPage(fakeSend({ 'Runtime.evaluate': new Error(message) }), '1')).rejects.toThrow('The page went to another address');
    }
    await expect(runInPage(fakeSend({ 'Runtime.evaluate': { result: { type: 'object' }, exceptionDetails: { text: 'Uncaught', exception: { type: 'object', description: 'TypeError: x' } } } }), '1'))
      .rejects.toThrow("Grove's script failed in the page: TypeError: x");
  });
});

describe('evaluateInPage', () => {
  it('runs the script like the console and returns a primitive as JSON', async () => {
    const send = fakeSend({ 'Runtime.evaluate': { result: { type: 'string', value: 'Home' } } });
    expect(await evaluateInPage(send, 'document.title')).toBe('"Home"');
    expect(send).toHaveBeenCalledWith('Runtime.evaluate', expect.objectContaining({
      expression: 'document.title', replMode: true, includeCommandLineAPI: true, awaitPromise: true, returnByValue: false, timeout: EVAL_TIMEOUT_MS,
    }));
    expect(send).toHaveBeenCalledWith('Runtime.releaseObjectGroup', { objectGroup: groupOf(send) });
  });

  it('reads undefined, NaN, bigints and symbols', async () => {
    expect(await evaluateInPage(fakeSend({ 'Runtime.evaluate': { result: { type: 'undefined' } } }), 'x')).toBe('undefined');
    expect(await evaluateInPage(fakeSend({ 'Runtime.evaluate': { result: { type: 'number', unserializableValue: 'NaN' } } }), 'x')).toBe('NaN');
    expect(await evaluateInPage(fakeSend({ 'Runtime.evaluate': { result: { type: 'bigint', unserializableValue: '10n' } } }), 'x')).toBe('10n');
    expect(await evaluateInPage(fakeSend({ 'Runtime.evaluate': { result: { type: 'symbol', description: 'Symbol(a)', objectId: 's' } } }), 'x')).toBe('Symbol(a)');
  });

  it('turns an object into plain data in the page', async () => {
    const send = fakeSend({
      'Runtime.evaluate': { result: { type: 'object', objectId: 'obj-1' } },
      'Runtime.callFunctionOn': { result: { type: 'object', value: { items: [1, 2], el: '<button#save> "Save"' } } },
    });
    expect(await evaluateInPage(send, '({ items: [1, 2], el: $0 })')).toBe('{\n  "items": [\n    1,\n    2\n  ],\n  "el": "<button#save> \\"Save\\""\n}');
    expect(send).toHaveBeenCalledWith('Runtime.callFunctionOn', expect.objectContaining({ objectId: 'obj-1', returnByValue: true }));
    const fn = (send.mock.calls.find(([m]) => m === 'Runtime.callFunctionOn')![1] as { functionDeclaration: string }).functionDeclaration;
    expect(fn).toMatch(/^function plainValueInPage\(/);
  });

  it('shows a DOM element as its description, unquoted', async () => {
    const send = fakeSend({
      'Runtime.evaluate': { result: { type: 'object', subtype: 'node', objectId: 'n' } },
      'Runtime.callFunctionOn': { result: { type: 'string', value: '<h1> "Welcome"' } },
    });
    expect(await evaluateInPage(send, 'document.querySelector("h1")')).toBe('<h1> "Welcome"');
  });

  it('awaits a promise the script returns', async () => {
    const send = fakeSend({
      'Runtime.evaluate': { result: { type: 'object', subtype: 'promise', objectId: 'p' } },
      'Runtime.awaitPromise': { result: { type: 'number', value: 200 } },
    });
    expect(await evaluateInPage(send, 'fetch("/api").then((r) => r.status)')).toBe('200');
    expect(send).toHaveBeenCalledWith('Runtime.awaitPromise', { promiseObjectId: 'p', returnByValue: false });
  });

  it('reports what the script threw, or the promise rejected with', async () => {
    const threw = fakeSend({ 'Runtime.evaluate': { result: { type: 'object' }, exceptionDetails: { text: 'Uncaught', exception: { type: 'object', description: 'ReferenceError: x is not defined\n    at <anonymous>:1:1' } } } });
    await expect(evaluateInPage(threw, 'x')).rejects.toThrow('The script threw: ReferenceError: x is not defined');
    expect(threw).toHaveBeenCalledWith('Runtime.releaseObjectGroup', { objectGroup: groupOf(threw) });

    const rejected = fakeSend({
      'Runtime.evaluate': { result: { type: 'object', subtype: 'promise', objectId: 'p' } },
      'Runtime.awaitPromise': { result: { type: 'string' }, exceptionDetails: { text: 'Uncaught (in promise)', exception: { type: 'string', value: 'nope' } } },
    });
    await expect(evaluateInPage(rejected, 'Promise.reject("nope")')).rejects.toThrow('The promise it returned was rejected: nope');
  });

  it('says when a script ran too long and was stopped', async () => {
    vi.useFakeTimers();
    try {
      const send = fakeSend({});
      // What Electron 45 answers when Runtime.evaluate's timeout stops a script.
      send.mockImplementationOnce(async () => {
        vi.advanceTimersByTime(EVAL_TIMEOUT_MS + 200);
        throw new Error('Internal error');
      });
      await expect(evaluateInPage(send, 'while (true) {}')).rejects.toThrow('ran for more than 30s without finishing and was stopped');

      // A late failure for another reason isn't called a timeout.
      const navigated = fakeSend({});
      navigated.mockImplementationOnce(async () => {
        vi.advanceTimersByTime(EVAL_TIMEOUT_MS + 200);
        throw new Error('Inspected target navigated or closed');
      });
      await expect(evaluateInPage(navigated, 'await later()')).rejects.toThrow('Inspected target navigated or closed');
    } finally {
      vi.useRealTimers();
    }
    const failed = fakeSend({ 'Runtime.evaluate': new Error('Target closed') });
    await expect(evaluateInPage(failed, '1')).rejects.toThrow('Target closed');
  });

  it('stops waiting for a promise that never settles, and keeps its objects apart from the next call', async () => {
    vi.useFakeTimers();
    try {
      let settle!: (v: object) => void;
      const send = fakeSend({});
      send.mockImplementationOnce(() => new Promise<object>((r) => { settle = r; }));
      const waiting = evaluateInPage(send, 'await new Promise(() => {})');
      const check = expect(waiting).rejects.toThrow('was still waiting after 30s, on a promise that didn\'t settle');
      await vi.advanceTimersByTimeAsync(EVAL_TIMEOUT_MS + 2_000);
      await check;
      const first = groupOf(send);

      const next = fakeSend({ 'Runtime.evaluate': { result: { type: 'number', value: 2 } } });
      await expect(evaluateInPage(next, '1 + 1')).resolves.toBe('2');
      expect(groupOf(next)).not.toBe(first);

      // The first script settles late: its own group is released again, not the next call's.
      send.mockClear();
      settle({ result: { type: 'object', objectId: 'late' } });
      await vi.advanceTimersByTimeAsync(0);
      expect(send).toHaveBeenCalledWith('Runtime.releaseObjectGroup', { objectGroup: first });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cuts a long result', async () => {
    const send = fakeSend({ 'Runtime.evaluate': { result: { type: 'string', value: 'a'.repeat(30_000) } } });
    const text = await evaluateInPage(send, 'x');
    expect(text.length).toBeLessThan(20_200);
    expect(text).toContain('[Result cut at 20000 characters.');
  });
});

describe('frameWasUsed', () => {
  afterEach(() => { vi.useRealTimers(); });

  interface FakeFrame { url: string; used: boolean; frames?: FakeFrame[] }

  /** A page whose top-level frames each have a process (session) of their own,
   *  as other sites' and sandboxed frames do. */
  function fakePage(frames: FakeFrame[]) {
    const byId = new Map<string, FakeFrame>();
    const sessions = new Map<string | undefined, FakeFrame>([[undefined, { url: 'https://app.test/', used: true, frames }]]);
    let attached = false;
    const dbg = Object.assign(new EventEmitter(), {
      isAttached: () => attached,
      attach: vi.fn(() => { attached = true; }),
      detach: vi.fn(() => { attached = false; }),
      sendCommand: vi.fn((method: string, params: { frameId?: string; contextId?: string }, session?: string): Promise<unknown> => {
        const own = sessions.get(session)!;
        switch (method) {
          case 'Target.setAutoAttach':
            for (const [i, frame] of (own.frames ?? []).entries()) {
              const sessionId = `${session ?? 'page'}/${i}`;
              sessions.set(sessionId, frame);
              dbg.emit('message', {}, 'Target.attachedToTarget', { sessionId });
            }
            return Promise.resolve({});
          case 'Page.getFrameTree':
            byId.set(`${session}`, own);
            return Promise.resolve({ frameTree: { frame: { id: `${session}`, url: own.url } } });
          case 'Page.createIsolatedWorld':
            return Promise.resolve({ executionContextId: params.frameId });
          default:
            return Promise.resolve({ result: { type: 'boolean', value: byId.get(params.contextId!)!.used } });
        }
      }),
    });
    return { dbg: dbg as unknown as Debugger, sendCommand: dbg.sendCommand, detach: dbg.detach };
  }

  it('says whether the frame was clicked in, wherever it is in the page', async () => {
    const { dbg, sendCommand, detach } = fakePage([
      { url: 'https://ads.test/ad', used: false },
      { url: 'https://docs.test/', used: true, frames: [{ url: 'about:srcdoc', used: true }] },
    ]);
    expect(await frameWasUsed(dbg, 'https://ads.test/ad#top', true)).toBe(false);
    expect(await frameWasUsed(dbg, 'about:srcdoc', true)).toBe(true);
    expect(await frameWasUsed(dbg, 'https://gone.test/', true)).toBe(false);
    expect(detach).toHaveBeenCalledTimes(3);
    // Read where the page's own scripts can't fake it.
    const world = expect.objectContaining({ contextId: expect.any(String) });
    for (const [method, params] of sendCommand.mock.calls) if (method === 'Runtime.evaluate') expect(params).toEqual(world);
  });

  it('can ask for every frame at the address, when there is no telling which one it was', async () => {
    const { dbg } = fakePage([{ url: 'about:srcdoc', used: true }, { url: 'about:srcdoc', used: false }]);
    expect(await frameWasUsed(dbg, 'about:srcdoc', true)).toBe(false);
    expect(await frameWasUsed(dbg, 'about:srcdoc', false)).toBe(true);
  });

  it("says no while another question is open, or when the page doesn't answer", async () => {
    vi.useFakeTimers();
    const { dbg, sendCommand, detach } = fakePage([{ url: 'https://docs.test/', used: true }]);
    sendCommand.mockImplementation(() => new Promise(() => {}));
    const first = frameWasUsed(dbg, 'https://docs.test/', true);
    expect(await frameWasUsed(dbg, 'https://docs.test/', true)).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await first).toBe(false);
    expect(detach).toHaveBeenCalledOnce();
  });
});
