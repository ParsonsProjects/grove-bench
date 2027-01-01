import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import posthog from 'posthog-js';

// Runs the real posthog-js against a local server: what opting out leaves
// behind and sends depends on PostHog's own storage and requests.
let requests: string[] = [];
/** The names of the events that reached the server. */
let events: string[] = [];
/** Those events, whole. */
let sent: SentEvent[] = [];
const server = http.createServer((req, res) => {
  requests.push(`${req.method} ${req.url?.split('?')[0]}`);
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    const arrived = eventsIn(Buffer.concat(chunks));
    sent.push(...arrived);
    events.push(...arrived.map((e) => e.event));
    res.setHeader('access-control-allow-origin', '*');
    res.end('{}');
  });
});

interface SentEvent { event: string; properties: Record<string, unknown> }

/** The events in a request: one or a batch, gzipped (sent at once) or not
 *  (sent from PostHog's queue). */
function eventsIn(body: Buffer): SentEvent[] {
  try {
    const gzipped = body[0] === 0x1f && body[1] === 0x8b;
    const json = JSON.parse((gzipped ? gunzipSync(body) : body).toString('utf8')) as unknown;
    const list = (Array.isArray(json) ? json : (json as { batch?: unknown[] }).batch ?? [json]) as Partial<SentEvent>[];
    return list.filter((e): e is SentEvent => typeof e.event === 'string');
  } catch {
    return [];
  }
}

const KEY = 'phc_test';
const STORED = `ph_${KEY}_posthog`;
let analytics: typeof import('./analytics.js');

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  vi.stubEnv('VITE_POSTHOG_API_KEY', KEY);
  vi.stubEnv('VITE_POSTHOG_HOST', `http://127.0.0.1:${port}`);
  analytics = await import('./analytics.js');
  analytics.setCrashReportsEnabled(true);
});

afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  requests = [];
  events = [];
  sent = [];
});

// Off again for the next test: opting in sends something only when it was off.
afterEach(() => analytics.setAnalyticsEnabled(false));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Longer than PostHog holds a tracked event in its queue before sending it
 *  (DEFAULT_FLUSH_INTERVAL_MS, 3 s, in posthog-js's request-queue.js). */
const QUEUE_WAIT_MS = 4000;

/** Turns analytics on and waits until PostHog is loaded and sending. */
async function optIn(): Promise<void> {
  analytics.setAnalyticsEnabled(true);
  await vi.waitFor(() => expect(analytics.crashReportingActive()).toBe(true));
  await vi.waitFor(() => expect(posthog.has_opted_in_capturing()).toBe(true));
}

// First: PostHog loads once, as the first test to opt in does.
describe('an event before PostHog has loaded', () => {
  it('goes once it has, if the user still agrees', async () => {
    analytics.trackEvent('not_agreed');
    analytics.setAnalyticsEnabled(true);
    analytics.trackEvent('app_launched');
    await vi.waitFor(() => expect(events).toContain('app_launched'), { timeout: QUEUE_WAIT_MS * 2 });
    expect(events).not.toContain('not_agreed');
  }, QUEUE_WAIT_MS * 3);
});

describe('analytics opt-out', () => {
  it('deletes the anonymous IDs PostHog stored', async () => {
    await optIn();
    expect(localStorage.getItem(STORED)).toContain(posthog.get_distinct_id());

    analytics.setAnalyticsEnabled(false);

    expect(localStorage.getItem(STORED)).toBeNull();
  });

  it('sends nothing once the user has opted out', async () => {
    await optIn();
    // Let what was captured while opted in go out first.
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
    await wait(500);

    // An event tracked while opted in arrives within the wait below, so
    // finding nothing after it means nothing was sent, not that it is
    // still queued.
    analytics.trackEvent('before_opt_out');
    await vi.waitFor(() => expect(events).toContain('before_opt_out'), { timeout: QUEUE_WAIT_MS });
    await wait(500);
    requests = [];

    analytics.setAnalyticsEnabled(false);
    analytics.trackEvent('after_opt_out');
    await wait(QUEUE_WAIT_MS);

    expect(requests).toEqual([]);
  });

  it('starts as someone new when the user opts in again', async () => {
    await optIn();
    const before = { id: posthog.get_distinct_id(), device: posthog.get_property('$device_id') as string };

    analytics.setAnalyticsEnabled(false);
    await optIn();

    expect(posthog.get_distinct_id()).not.toBe(before.id);
    expect(posthog.get_property('$device_id')).not.toBe(before.device);
    expect(localStorage.getItem(STORED)).toContain(posthog.get_distinct_id());
  });
});

/** Long enough for the queue on a slow runner. */
const ARRIVES = { timeout: QUEUE_WAIT_MS * 2.5 };

describe('what an event says', () => {
  it("leaves the page's address out of every event PostHog sends", async () => {
    await optIn();
    analytics.trackEvent('session_created', { mode: 'new' });
    await vi.waitFor(() => expect(events).toContain('session_created'), ARRIVES);

    expect(sent.find((e) => e.event === 'session_created')?.properties).toMatchObject({ mode: 'new', distinct_id: posthog.get_distinct_id() });
    const all = JSON.stringify(sent);
    expect(all).not.toContain(window.location.host);
    for (const name of ['$current_url', '$pathname', '$host', '$referrer', '$session_entry_url']) expect(all).not.toContain(`"${name}"`);
  });

  it("cuts a crash report down to the error, its files' names and their lines", async () => {
    await optIn();
    analytics.reportCrash({
      source: 'main',
      kind: 'unhandledRejection',
      message: "ENOENT: no such file or directory, open 'C:\\clients\\Acme Secret\\notes.md'\nthe plan for Acme",
      stack: "Error: ENOENT: no such file or directory, open 'C:\\clients\\Acme Secret\\notes.md'\nthe plan for Acme\n"
        + '    at Object.open (C:\\Users\\Jo Smith\\AppData\\Local\\Programs\\grove-bench\\resources\\app.asar\\dist\\main\\index.js:10:5)\n'
        + '    at load (file:///C:/Users/Jo%20Smith/AppData/Local/Programs/grove-bench/resources/app.asar/dist/main/memory-D4fG5hJk.js:20:7)',
      timestamp: 1,
    });
    await vi.waitFor(() => expect(events).toContain('$exception'), ARRIVES);

    const { properties } = sent.find((e) => e.event === '$exception')!;
    const [error] = properties.$exception_list as { type: string; value: string; stacktrace: { frames: Record<string, unknown>[] } }[];
    expect(error).toMatchObject({ type: 'unhandledRejection', value: "ENOENT: no such file or directory, open 'notes.md'" });
    // PostHog lists the innermost call last.
    expect(error.stacktrace.frames).toEqual([
      expect.objectContaining({ function: 'load', filename: 'memory-D4fG5hJk.js', lineno: 20, colno: 7 }),
      expect.objectContaining({ function: 'Object.open', filename: 'index.js', lineno: 10, colno: 5 }),
    ]);
    expect(JSON.stringify(sent)).not.toMatch(/Acme|Smith|AppData|grove-bench/);
  });
});
