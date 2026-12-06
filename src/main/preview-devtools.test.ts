import { describe, it, expect, vi } from 'vitest';
import { EVAL_TIMEOUT_MS, emulationCommands, evaluateInPage, type DevToolsSend } from './preview-devtools.js';
import { DEFAULT_EMULATION } from '../shared/preview-emulation.js';

describe('emulationCommands', () => {
  it('sends the real settings back for the defaults', () => {
    expect(emulationCommands(DEFAULT_EMULATION)).toEqual([
      { method: 'Emulation.setEmulatedMedia', params: { features: [{ name: 'prefers-color-scheme', value: '' }, { name: 'prefers-reduced-motion', value: '' }] } },
      { method: 'Network.emulateNetworkConditions', params: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 } },
      { method: 'Emulation.setCPUThrottlingRate', params: { rate: 1 } },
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

/** A fake DevTools connection answering by method. */
function fakeSend(answers: Record<string, unknown>) {
  const send = vi.fn(async (method: string, _params?: object) => {
    const answer = answers[method];
    if (answer instanceof Error) throw answer;
    return answer ?? {};
  });
  return send as typeof send & DevToolsSend;
}

describe('evaluateInPage', () => {
  it('runs the script like the console and returns a primitive as JSON', async () => {
    const send = fakeSend({ 'Runtime.evaluate': { result: { type: 'string', value: 'Home' } } });
    expect(await evaluateInPage(send, 'document.title')).toBe('"Home"');
    expect(send).toHaveBeenCalledWith('Runtime.evaluate', expect.objectContaining({
      expression: 'document.title', replMode: true, awaitPromise: true, returnByValue: false, timeout: EVAL_TIMEOUT_MS,
    }));
    expect(send).toHaveBeenLastCalledWith('Runtime.releaseObjectGroup', { objectGroup: 'grove-preview-eval' });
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
    expect(threw).toHaveBeenLastCalledWith('Runtime.releaseObjectGroup', { objectGroup: 'grove-preview-eval' });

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
      send.mockImplementationOnce(async () => {
        vi.advanceTimersByTime(EVAL_TIMEOUT_MS);
        throw new Error('Internal error');
      });
      await expect(evaluateInPage(send, 'while (true) {}')).rejects.toThrow('ran for more than 30s without finishing and was stopped');
    } finally {
      vi.useRealTimers();
    }
    const failed = fakeSend({ 'Runtime.evaluate': new Error('Target closed') });
    await expect(evaluateInPage(failed, '1')).rejects.toThrow('Target closed');
  });

  it('cuts a long result', async () => {
    const send = fakeSend({ 'Runtime.evaluate': { result: { type: 'string', value: 'a'.repeat(30_000) } } });
    const text = await evaluateInPage(send, 'x');
    expect(text.length).toBeLessThan(20_200);
    expect(text).toContain('[Result cut at 20000 characters.');
  });
});
