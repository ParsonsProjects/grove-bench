/**
 * What two of the agent's browser tools send over the DevTools protocol:
 * preview_eval (run a script in the page and bring its value back) and
 * preview_emulate (colour scheme, reduced motion, network and CPU speed).
 * Separate from PreviewManager so they can be tested without Electron.
 */
import { plainValueFunction } from './preview-scripts.js';

/** Sends one DevTools protocol command (webContents.debugger.sendCommand). */
export type DevToolsSend = (method: string, params?: object) => Promise<unknown>;

// ─── preview_emulate ───

export type ColorSchemeSetting = 'light' | 'dark' | 'default';
export type NetworkPreset = 'none' | 'fast-4g' | 'slow-4g' | '3g' | 'offline';

export interface PreviewEmulation {
  /** prefers-color-scheme. 'default' follows Grove Bench's theme. */
  colorScheme: ColorSchemeSetting;
  /** prefers-reduced-motion: reduce. */
  reducedMotion: boolean;
  network: NetworkPreset;
  /** How many times slower scripts run. 1 is normal speed. */
  cpuSlowdown: number;
}

export const DEFAULT_EMULATION: Readonly<PreviewEmulation> = { colorScheme: 'default', reducedMotion: false, network: 'none', cpuSlowdown: 1 };

export const CPU_SLOWDOWN_MAX = 20;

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
const NETWORK: Record<NetworkPreset, { conditions: NetworkConditions; name: string; label: string }> = {
  'none': { conditions: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }, name: 'normal network', label: 'normal speed' },
  'fast-4g': { conditions: { offline: false, latency: 60 * 2.75, downloadThroughput: 9 * 1000 * 1000 / 8 * 0.9, uploadThroughput: 1.5 * 1000 * 1000 / 8 * 0.9 }, name: 'Fast 4G', label: 'Fast 4G (9 Mbps down, 1.5 Mbps up, 60 ms round trip)' },
  'slow-4g': { conditions: { offline: false, latency: 150 * 3.75, downloadThroughput: 1.6 * 1000 * 1000 / 8 * 0.9, uploadThroughput: 750 * 1000 / 8 * 0.9 }, name: 'Slow 4G', label: 'Slow 4G (1.6 Mbps down, 750 kbps up, 150 ms round trip)' },
  '3g': { conditions: { offline: false, latency: 400 * 5, downloadThroughput: 500 * 1000 / 8 * 0.8, uploadThroughput: 500 * 1000 / 8 * 0.8 }, name: '3G', label: '3G (500 kbps each way, 400 ms round trip)' },
  'offline': { conditions: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }, name: 'offline', label: 'offline' },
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
    { method: 'Network.emulateNetworkConditions', params: { ...NETWORK[e.network].conditions } },
    { method: 'Emulation.setCPUThrottlingRate', params: { rate: e.cpuSlowdown } },
  ];
}

export function isDefaultEmulation(e: PreviewEmulation): boolean {
  return e.colorScheme === DEFAULT_EMULATION.colorScheme && e.reducedMotion === DEFAULT_EMULATION.reducedMotion
    && e.network === DEFAULT_EMULATION.network && e.cpuSlowdown === DEFAULT_EMULATION.cpuSlowdown;
}

/** The settings as the agent reads them back. */
export function describeEmulation(e: PreviewEmulation): string {
  return [
    `Colour scheme: ${e.colorScheme === 'default' ? 'Grove Bench\'s theme' : e.colorScheme}`,
    `Reduced motion: ${e.reducedMotion ? 'on' : 'off'}`,
    `Network: ${NETWORK[e.network].label}`,
    `CPU: ${e.cpuSlowdown === 1 ? 'normal speed' : `${e.cpuSlowdown}× slower`}`,
  ].join('\n');
}

/** A few words for the Preview tab's last action line. */
export function emulationAction(changed: Partial<PreviewEmulation>): string {
  const parts: string[] = [];
  if (changed.colorScheme) parts.push(changed.colorScheme === 'default' ? 'the app\'s colour scheme' : `${changed.colorScheme} mode`);
  if (changed.reducedMotion !== undefined) parts.push(changed.reducedMotion ? 'reduced motion' : 'normal motion');
  if (changed.network) parts.push(NETWORK[changed.network].name);
  if (changed.cpuSlowdown !== undefined) parts.push(changed.cpuSlowdown === 1 ? 'normal CPU' : `${changed.cpuSlowdown}× slower CPU`);
  return parts.length > 0 ? `Switched to ${parts.join(', ')}` : 'Checked the device settings';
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
