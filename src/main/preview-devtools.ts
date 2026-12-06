/**
 * What two of the agent's browser tools send over the DevTools protocol:
 * preview_eval (run a script in the page and bring its value back) and
 * preview_emulate (colour scheme, reduced motion, network and CPU speed;
 * the settings themselves are in shared/preview-emulation.ts). Separate
 * from PreviewManager so they can be tested without Electron.
 */
import { plainValueFunction } from './preview-scripts.js';
import type { NetworkPreset, PreviewEmulation } from '../shared/preview-emulation.js';

/** Sends one DevTools protocol command (webContents.debugger.sendCommand). */
export type DevToolsSend = (method: string, params?: object) => Promise<unknown>;

// ─── preview_emulate ───

interface NetworkConditions {
  offline: boolean;
  /** Added round-trip time, ms. */
  latency: number;
  /** Bytes per second; -1 is no limit. */
  downloadThroughput: number;
  uploadThroughput: number;
}

/**
 * Chrome DevTools' own presets, with its adjustment factors (front_end/core/sdk/
 * NetworkManager.ts in devtools-frontend). DevTools titles them "Fast 4G",
 * "Slow 4G" (called "Fast 3G" before May 2024) and "3G".
 */
const NETWORK_CONDITIONS: Record<NetworkPreset, NetworkConditions> = {
  'none': { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
  'fast-4g': { offline: false, latency: 60 * 2.75, downloadThroughput: 9 * 1000 * 1000 / 8 * 0.9, uploadThroughput: 1.5 * 1000 * 1000 / 8 * 0.9 },
  'slow-4g': { offline: false, latency: 150 * 3.75, downloadThroughput: 1.6 * 1000 * 1000 / 8 * 0.9, uploadThroughput: 750 * 1000 / 8 * 0.9 },
  '3g': { offline: false, latency: 400 * 5, downloadThroughput: 500 * 1000 / 8 * 0.8, uploadThroughput: 500 * 1000 / 8 * 0.8 },
  'offline': { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
};

/** The commands that put the page in `e`. Each sets its whole area, so
 *  sending them all again (after the debugger reattaches) is safe. */
export function emulationCommands(e: PreviewEmulation): Array<{ method: string; params: object }> {
  return [
    {
      method: 'Emulation.setEmulatedMedia',
      params: {
        features: [
          // An empty value goes back to the real setting.
          { name: 'prefers-color-scheme', value: e.colorScheme === 'default' ? '' : e.colorScheme },
          { name: 'prefers-reduced-motion', value: e.reducedMotion ? 'reduce' : '' },
        ],
      },
    },
    { method: 'Network.emulateNetworkConditions', params: { ...NETWORK_CONDITIONS[e.network] } },
    { method: 'Emulation.setCPUThrottlingRate', params: { rate: e.cpuSlowdown } },
  ];
}

// ─── preview_eval ───

/** Stops a script that runs this long without yielding (an endless loop). */
export const EVAL_TIMEOUT_MS = 30_000;
const MAX_RESULT_CHARS = 20_000;
const OBJECT_GROUP = 'grove-preview-eval';

/** The fields read from a DevTools protocol RemoteObject. */
interface RemoteObject {
  type: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  objectId?: string;
}

interface ExceptionDetails {
  text: string;
  exception?: RemoteObject;
}

interface EvaluateResult {
  result: RemoteObject;
  exceptionDetails?: ExceptionDetails;
}

function thrown(details: ExceptionDetails, when: string): Error {
  const what = details.exception?.description ?? details.exception?.value ?? details.text;
  return new Error(`${when}: ${typeof what === 'string' ? what : JSON.stringify(what)}`);
}

/**
 * Run `script` in the page's main world, as the DevTools console does: the
 * last expression's value comes back, top-level await works and `let` can be
 * declared again (REPL mode). A promise it returns is awaited too, so
 * `fetch(...).then(...)` gives its result. Objects are turned into plain data
 * in the page (plainValueFunction), so DOM nodes, Maps and cycles read well.
 * Throws with what the script threw.
 */
export async function evaluateInPage(send: DevToolsSend, script: string): Promise<string> {
  const started = Date.now();
  try {
    let res: EvaluateResult;
    try {
      res = await send('Runtime.evaluate', {
        expression: script,
        replMode: true,
        awaitPromise: true,
        returnByValue: false,
        objectGroup: OBJECT_GROUP,
        timeout: EVAL_TIMEOUT_MS,
      }) as EvaluateResult;
    } catch (e) {
      // A script stopped by the timeout fails the command itself.
      if (Date.now() - started >= EVAL_TIMEOUT_MS) {
        throw new Error(`The script ran for more than ${EVAL_TIMEOUT_MS / 1000}s without finishing and was stopped.`, { cause: e });
      }
      throw e;
    }
    if (res.exceptionDetails) throw thrown(res.exceptionDetails, 'The script threw');

    let value = res.result;
    if (value.subtype === 'promise' && value.objectId) {
      const awaited = await send('Runtime.awaitPromise', { promiseObjectId: value.objectId, returnByValue: false }) as EvaluateResult;
      if (awaited.exceptionDetails) throw thrown(awaited.exceptionDetails, 'The promise it returned was rejected');
      value = awaited.result;
    }
    return clip(await plainText(send, value));
  } finally {
    send('Runtime.releaseObjectGroup', { objectGroup: OBJECT_GROUP }).catch(() => {});
  }
}

async function plainText(send: DevToolsSend, value: RemoteObject): Promise<string> {
  if (value.type === 'undefined') return 'undefined';
  if (value.unserializableValue !== undefined) return value.unserializableValue;
  if (value.type === 'symbol') return value.description ?? 'Symbol()';
  if (!value.objectId) return JSON.stringify(value.value) ?? String(value.value);
  const plain = await send('Runtime.callFunctionOn', {
    objectId: value.objectId,
    functionDeclaration: plainValueFunction(),
    returnByValue: true,
    objectGroup: OBJECT_GROUP,
  }) as EvaluateResult;
  if (plain.exceptionDetails) return value.description ?? `[${value.type}]`;
  const data = plain.result.value;
  return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
}

function clip(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n[Result cut at ${MAX_RESULT_CHARS} characters. Return less, for example one property or .slice(0, 20).]`;
}
