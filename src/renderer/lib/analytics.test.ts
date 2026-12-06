import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import posthog from 'posthog-js';

// Runs the real posthog-js against a local server: what opting out leaves
// behind and sends depends on PostHog's own storage and requests.
let requests: string[] = [];
/** The names of the events that reached the server. */
let events: string[] = [];
const server = http.createServer((req, res) => {
  requests.push(`${req.method} ${req.url?.split('?')[0]}`);
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    events.push(...eventNames(Buffer.concat(chunks)));
    res.setHeader('access-control-allow-origin', '*');
    res.end('{}');
  });
});

/** The events in a request: one or a batch, gzipped (sent at once) or not
 *  (sent from PostHog's queue). */
function eventNames(body: Buffer): string[] {
  try {
    const gzipped = body[0] === 0x1f && body[1] === 0x8b;
    const json = JSON.parse((gzipped ? gunzipSync(body) : body).toString('utf8')) as unknown;
    const list = (Array.isArray(json) ? json : (json as { batch?: unknown[] }).batch ?? [json]) as { event?: unknown }[];
    return list.map((e) => e.event).filter((name): name is string => typeof name === 'string');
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
});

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
