import { describe, it, expect } from 'vitest';
import { PreviewNetwork, contentLength, decodeBody, formatRequest, formatRequestList, headerValue, isTextMime } from './preview-network.js';

/** Protocol events for one request, as Chromium sends them. */
function sent(network: PreviewNetwork, id: string, url: string, extra: Record<string, unknown> = {}) {
  network.handle('Network.requestWillBeSent', {
    requestId: id,
    timestamp: 100,
    wallTime: new Date(2026, 0, 1, 14, 3, 22).getTime() / 1000,
    type: 'Fetch',
    request: { url, method: 'GET', headers: { Accept: '*/*' } },
    ...extra,
  });
}

function finished(network: PreviewNetwork, id: string, status: number, extra: { mimeType?: string; size?: number; type?: string } = {}) {
  network.handle('Network.responseReceived', {
    requestId: id,
    timestamp: 100.01,
    type: extra.type,
    response: { status, statusText: status === 200 ? 'OK' : '', headers: { 'Content-Type': extra.mimeType ?? 'application/json' }, mimeType: extra.mimeType ?? 'application/json' },
  });
  network.handle('Network.loadingFinished', { requestId: id, timestamp: 100.012, encodedDataLength: extra.size ?? 120 });
}

describe('PreviewNetwork', () => {
  it('builds a request from its events', () => {
    const network = new PreviewNetwork();
    sent(network, 'a', 'http://localhost:5173/api/items', { request: { url: 'http://localhost:5173/api/items', method: 'POST', headers: {}, postData: '{"a":1}', hasPostData: true } });
    finished(network, 'a', 201);
    const req = network.get('#1')!;
    expect(req).toMatchObject({ id: '1', method: 'POST', status: 201, state: 'done', size: 120, postData: '{"a":1}', hasPostData: true, mimeType: 'application/json' });
    expect(network.get('1')).toBe(req);
    expect(network.get('2')).toBeNull();
  });

  it('records failures, cancels and blocks', () => {
    const network = new PreviewNetwork();
    sent(network, 'a', 'http://localhost:3001/api');
    network.handle('Network.loadingFailed', { requestId: 'a', timestamp: 101, errorText: 'net::ERR_CONNECTION_REFUSED' });
    sent(network, 'b', 'http://localhost:5173/slow');
    network.handle('Network.loadingFailed', { requestId: 'b', timestamp: 101, errorText: 'net::ERR_ABORTED', canceled: true });
    sent(network, 'c', 'http://localhost:5173/x');
    network.handle('Network.loadingFailed', { requestId: 'c', timestamp: 101, errorText: 'net::ERR_BLOCKED_BY_CLIENT', blockedReason: 'inspector' });
    expect(network.get('1')).toMatchObject({ state: 'failed', error: 'net::ERR_CONNECTION_REFUSED' });
    expect(network.get('2')).toMatchObject({ state: 'failed', error: 'canceled' });
    expect(network.get('3')).toMatchObject({ state: 'failed', error: 'blocked (inspector)' });
  });

  describe('the cookies, which Chromium reports on their own', () => {
    const wireRequest = (network: PreviewNetwork, id: string, headers: Record<string, string>) =>
      network.handle('Network.requestWillBeSentExtraInfo', { requestId: id, headers });
    const wireResponse = (network: PreviewNetwork, id: string, headers: Record<string, string>) =>
      network.handle('Network.responseReceivedExtraInfo', { requestId: id, statusCode: 200, headers });
    const shown = (network: PreviewNetwork, id: string) =>
      formatRequest(network.get(id)!, { request: { kind: 'none' }, response: { kind: 'none' } });

    it.each(['before', 'after'])('shows their names, never their values, when they come %s the request', (when) => {
      const network = new PreviewNetwork();
      const wire = () => {
        wireRequest(network, 'a', { Cookie: 'sid=abc; theme=dark', accept: 'x' });
        wireResponse(network, 'a', { 'set-cookie': 'sid=def; HttpOnly', 'content-type': 'x' });
      };
      if (when === 'before') wire();
      sent(network, 'a', 'http://localhost:5173/api/login');
      finished(network, 'a', 200);
      if (when === 'after') wire();
      const text = shown(network, '1');
      expect(text).toContain('Cookie: sid, theme (values hidden)');
      expect(text).toContain('set-cookie: sid=(hidden); HttpOnly');
      expect(text).not.toMatch(/abc|def/);
      // What both events have is shown once.
      expect(text.match(/accept:/gi)).toHaveLength(1);
    });

    it('matches them to the hops of a redirect, past one that came from the cache', () => {
      const network = new PreviewNetwork();
      const hop = (to: string, redirectHasExtraInfo: boolean) => sent(network, 'a', `http://localhost:5173/${to}`, { redirectResponse: { status: 302, headers: {} }, redirectHasExtraInfo });
      wireRequest(network, 'a', { Cookie: 'first=1' });
      sent(network, 'a', 'http://localhost:5173/one');
      wireResponse(network, 'a', { 'Set-Cookie': 'from1=1' });
      hop('cached', true);
      // The third one's come before the second says it has none.
      wireRequest(network, 'a', { Cookie: 'third=1' });
      hop('three', false);
      wireResponse(network, 'a', { 'Set-Cookie': 'from3=1' });
      network.handle('Network.responseReceived', { requestId: 'a', hasExtraInfo: true, response: { status: 200, headers: {} } });
      expect(shown(network, '1')).toMatch(/Cookie: first \(values hidden\)[^]*Set-Cookie: from1=/);
      expect(shown(network, '2')).not.toMatch(/cookie/i);
      expect(shown(network, '3')).toMatch(/Cookie: third \(values hidden\)[^]*Set-Cookie: from3=/);
    });
  });

  it('calls a WebSocket that never connected failed, not pending', () => {
    const network = new PreviewNetwork();
    const open = (id: string) => network.handle('Network.webSocketCreated', { requestId: id, url: 'ws://localhost:1/x' });
    open('refused');
    network.handle('Network.webSocketFrameError', { requestId: 'refused', timestamp: 1, errorMessage: 'net::ERR_CONNECTION_REFUSED' });
    network.handle('Network.webSocketClosed', { requestId: 'refused', timestamp: 1 });
    open('dropped');
    network.handle('Network.webSocketClosed', { requestId: 'dropped', timestamp: 1 });
    open('used');
    network.handle('Network.webSocketHandshakeResponseReceived', { requestId: 'used', response: { status: 101 } });
    network.handle('Network.webSocketClosed', { requestId: 'used', timestamp: 1 });
    expect(network.get('1')).toMatchObject({ state: 'failed', error: 'net::ERR_CONNECTION_REFUSED' });
    expect(network.get('2')).toMatchObject({ state: 'failed', error: 'closed before it connected' });
    expect(network.get('3')).toMatchObject({ state: 'done', status: 101 });
  });

  it('keeps each hop of a redirect, and only the last holds the body', () => {
    const network = new PreviewNetwork();
    sent(network, 'doc', 'http://localhost:5173/redir', { type: 'Document' });
    sent(network, 'doc', 'http://localhost:5173/', {
      type: 'Document',
      timestamp: 100.005,
      redirectResponse: { status: 302, statusText: 'Found', headers: { Location: '/' } },
    });
    finished(network, 'doc', 200, { mimeType: 'text/html', type: 'Document' });
    const [hop, final] = [network.get('1')!, network.get('2')!];
    expect(hop).toMatchObject({ status: 302, redirectedTo: 'http://localhost:5173/', state: 'done' });
    expect(final).toMatchObject({ url: 'http://localhost:5173/', status: 200, state: 'done' });
    expect(network.holdsBody(hop)).toBe(false);
    expect(network.holdsBody(final)).toBe(true);
  });

  it('knows which document each frame loaded last', () => {
    const network = new PreviewNetwork();
    sent(network, 'd1', 'http://localhost:5173/', { type: 'Document', frameId: 'main' });
    sent(network, 'f1', 'http://localhost:5173/frame', { type: 'Document', frameId: 'child' });
    sent(network, 'api', 'http://localhost:5173/api', { frameId: 'main' });
    expect(network.isLatestDocument(network.get('1')!)).toBe(true);
    expect(network.isLatestDocument(network.get('2')!)).toBe(true);
    expect(network.isLatestDocument(network.get('3')!)).toBe(false);
    sent(network, 'd2', 'http://localhost:5173/next', { type: 'Document', frameId: 'main' });
    expect(network.isLatestDocument(network.get('1')!)).toBe(false);
    expect(network.isLatestDocument(network.get('4')!)).toBe(true);
    expect(network.get('4')!.frameId).toBe('main');
  });

  it('marks cached responses and tracks sockets', () => {
    const network = new PreviewNetwork();
    sent(network, 'a', 'http://localhost:5173/api/me');
    network.handle('Network.requestServedFromCache', { requestId: 'a' });
    finished(network, 'a', 200);
    network.handle('Network.webSocketCreated', { requestId: 'ws', url: 'ws://localhost:5173/' });
    network.handle('Network.webSocketHandshakeResponseReceived', { requestId: 'ws', timestamp: 1, response: { status: 101, statusText: 'Switching Protocols', headers: {} } });
    expect(network.get('1')!.fromCache).toBe(true);
    expect(network.get('2')).toMatchObject({ type: 'WebSocket', status: 101, state: 'pending' });
    network.handle('Network.webSocketClosed', { requestId: 'ws', timestamp: 2 });
    expect(network.get('2')!.state).toBe('done');
  });

  it('ignores events it does not know and requests it never saw', () => {
    const network = new PreviewNetwork();
    network.handle('Network.dataReceived', { requestId: 'a' });
    network.handle('Network.loadingFinished', { requestId: 'nope' });
    network.handle('Page.loadEventFired', {});
    network.handle('Network.requestWillBeSent', { requestId: 'x' });
    expect(network.size).toBe(0);
  });

  it('keeps only the newest requests', () => {
    const network = new PreviewNetwork(3);
    for (let i = 0; i < 5; i++) sent(network, `r${i}`, `http://localhost/${i}`);
    expect(network.size).toBe(3);
    expect(network.get('1')).toBeNull();
    expect(network.get('5')!.url).toBe('http://localhost/4');
    // An event for a dropped request is ignored.
    network.handle('Network.loadingFinished', { requestId: 'r0', timestamp: 1 });
    expect(network.list({ include: 'all' }).shown.map((r) => r.id)).toEqual(['3', '4', '5']);
  });

  it('lists the app\'s own requests and failures unless asked for all', () => {
    const network = new PreviewNetwork();
    sent(network, 'doc', 'http://localhost:5173/', { type: 'Document' });
    sent(network, 'js', 'http://localhost:5173/src/main.ts', { type: 'Script' });
    finished(network, 'js', 200, { type: 'Script' });
    sent(network, 'img', 'http://localhost:5173/logo.png', { type: 'Image' });
    finished(network, 'img', 404, { type: 'Image' });
    sent(network, 'api', 'http://localhost:5173/api/items');
    const api = network.list();
    expect(api.shown.map((r) => r.id)).toEqual(['1', '3', '4']);
    expect(api).toMatchObject({ matched: 3, hidden: 1 });
    expect(network.list({ include: 'all' }).shown).toHaveLength(4);
    expect(network.list({ filter: '/API/' }).shown.map((r) => r.id)).toEqual(['4']);
    expect(network.list({ limit: 2 }).shown.map((r) => r.id)).toEqual(['3', '4']);
  });
});

describe('formatRequestList', () => {
  it('shows paths on the page\'s own site, outcome and details', () => {
    const network = new PreviewNetwork();
    sent(network, 'a', 'http://localhost:5173/api/items', { request: { url: 'http://localhost:5173/api/items', method: 'POST', headers: {} } });
    finished(network, 'a', 201, { size: 1234 });
    sent(network, 'b', 'http://localhost:3001/api');
    network.handle('Network.loadingFailed', { requestId: 'b', timestamp: 100.5, errorText: 'net::ERR_CONNECTION_REFUSED' });
    sent(network, 'c', 'http://localhost:5173/api/slow');
    sent(network, 'd', 'http://localhost:5173/old', { type: 'Document' });
    sent(network, 'd', 'http://localhost:5173/new', { type: 'Document', redirectResponse: { status: 301, headers: {} }, timestamp: 100.002 });
    const text = formatRequestList(network.list(), { pageUrl: 'http://localhost:5173/' });
    expect(text.split('\n')).toEqual([
      '5 requests, oldest first:',
      '#1 14:03:22 POST /api/items → 201 (Fetch, 1.2 kB, 12 ms)',
      '#2 14:03:22 GET http://localhost:3001/api → failed: net::ERR_CONNECTION_REFUSED (Fetch, 500 ms)',
      '#3 14:03:22 GET /api/slow → pending (Fetch)',
      '#4 14:03:22 GET /old → 301 → /new (Document, 2 ms)',
      '#5 14:03:22 GET /new → pending (Document)',
      '',
      'Paths are on http://localhost:5173.',
      'Pass id to see a request\'s headers and bodies.',
    ]);
  });

  it('says how many are hidden and how to see them', () => {
    const network = new PreviewNetwork();
    sent(network, 'js', 'http://localhost:5173/a.js', { type: 'Script' });
    expect(formatRequestList(network.list(), { pageUrl: 'http://localhost:5173/' }))
      .toBe('No requests yet. 1 script, style, image or other file request is hidden: pass include "all" to list them.');
    sent(network, 'api', 'http://localhost:5173/api');
    const one = formatRequestList(network.list({ limit: 1 }), { pageUrl: 'file:///C:/x.html' });
    expect(one).toContain('1 request, oldest first:');
    expect(one).toContain('1 script, style, image or other file request is hidden (include "all" lists them).');
    expect(one).not.toContain('Paths are on');
    sent(network, 'css', 'http://localhost:5173/b.css', { type: 'Stylesheet' });
    for (let i = 0; i < 3; i++) sent(network, `n${i}`, `http://localhost:5173/api/${i}`);
    const text = formatRequestList(network.list({ limit: 2, filter: 'api' }), { pageUrl: '', filter: 'api' });
    expect(text).toMatch(/^The last 2 of 4 requests matching "api", oldest first:/);
    // The filter leaves out the script and the stylesheet, so nothing it matched is hidden.
    expect(text).not.toContain('hidden');
    expect(formatRequestList(network.list(), { pageUrl: '' })).toContain('2 script, style, image or other file requests are hidden');
    expect(formatRequestList(network.list({ filter: '/nope' }), { pageUrl: '', filter: '/nope' }))
      .toBe('No requests matching "/nope" yet. Ones that web workers and service workers make themselves aren\'t listed.');
  });
});

describe('contentLength', () => {
  it('reads the header in any case', () => {
    expect(contentLength({ 'Content-Length': '7' })).toBe(7);
    expect(contentLength({ 'content-length': '0' })).toBe(0);
    expect(contentLength({ 'Content-Length': 'x' })).toBeUndefined();
    expect(contentLength({})).toBeUndefined();
    expect(contentLength(undefined)).toBeUndefined();
  });
});

describe('headerValue', () => {
  it('hides sign-in secrets but says they are there', () => {
    expect(headerValue('Authorization', 'Bearer abc.def.ghi')).toBe('Bearer (hidden, 11 characters)');
    expect(headerValue('authorization', 'opaque')).toBe('(hidden, 6 characters)');
    expect(headerValue('Cookie', 'sid=abc; theme=dark')).toBe('sid, theme (values hidden)');
    expect(headerValue('set-cookie', 'sid=abc; HttpOnly; Path=/\ntheme=dark'))
      .toBe('sid=(hidden); HttpOnly; Path=/\n    theme=(hidden)');
    expect(headerValue('Content-Type', 'application/json')).toBe('application/json');
  });

  it('hides headers that usually carry a key or token', () => {
    expect(headerValue('X-API-Key', 'sk_live_123')).toBe('(hidden, 11 characters)');
    expect(headerValue('x-auth-token', 'abc')).toBe('(hidden, 3 characters)');
    expect(headerValue('X-CSRF-Token', 'abc')).toBe('(hidden, 3 characters)');
    expect(headerValue('x_api_key', 'abc')).toBe('(hidden, 3 characters)');
    expect(headerValue('X-Amz-Security-Token', 'abc')).toBe('(hidden, 3 characters)');
    expect(headerValue('Content-Security-Policy', "default-src 'self'")).toBe("default-src 'self'");
    expect(headerValue('Sec-Fetch-Mode', 'cors')).toBe('cors');
  });
});

describe('bodies', () => {
  it('decodes text and leaves binary out', () => {
    expect(decodeBody('{"a":1}', false, 'application/json')).toEqual({ kind: 'text', text: '{"a":1}' });
    expect(decodeBody(Buffer.from('héllo').toString('base64'), true, 'text/plain')).toEqual({ kind: 'text', text: 'héllo' });
    expect(decodeBody(Buffer.from([0, 1, 2, 3]).toString('base64'), true, 'image/png')).toEqual({ kind: 'binary', bytes: 4 });
    expect(isTextMime('application/problem+json')).toBe(true);
    expect(isTextMime('image/svg+xml')).toBe(true);
    expect(isTextMime('font/woff2')).toBe(false);
    expect(isTextMime(undefined)).toBe(false);
  });

  it('shows one request in full, secrets hidden, long bodies cut', () => {
    const network = new PreviewNetwork();
    sent(network, 'a', 'http://localhost:5173/api/login', {
      request: { url: 'http://localhost:5173/api/login', method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-token' }, hasPostData: true },
    });
    network.handle('Network.responseReceived', {
      requestId: 'a',
      response: { status: 200, statusText: 'OK', headers: { 'Set-Cookie': 'sid=abc; HttpOnly' }, mimeType: 'application/json' },
    });
    network.handle('Network.loadingFinished', { requestId: 'a', timestamp: 100.04, encodedDataLength: 30000 });
    const text = formatRequest(network.get('1')!, {
      request: { kind: 'text', text: '{"user":"a"}' },
      response: { kind: 'text', text: 'x'.repeat(25_000) },
    });
    expect(text).toContain('#1 POST http://localhost:5173/api/login\nType: Fetch\nStatus: 200 OK\nStarted 14:03:22, took 40 ms, 30.0 kB received');
    expect(text).toContain('Request headers:\n  Content-Type: application/json\n  Authorization: Bearer (hidden, 12 characters)');
    expect(text).not.toContain('secret-token');
    expect(text).toContain('Request body (12 characters):\n{"user":"a"}');
    expect(text).toContain('Response headers:\n  Set-Cookie: sid=(hidden); HttpOnly');
    expect(text).toContain('Response body (application/json, 25,000 characters):');
    expect(text).toContain('[Cut at 20,000 characters.]');
    expect(text).not.toContain('x'.repeat(20_001));
  });

  it('says why a body is missing', () => {
    const network = new PreviewNetwork();
    sent(network, 'a', 'http://localhost:5173/logo.png', { type: 'Image' });
    const text = formatRequest(network.get('1')!, { request: { kind: 'none' }, response: { kind: 'unavailable', reason: 'not finished yet' } });
    expect(text).toContain('Still pending.');
    expect(text).toContain('Response body: not finished yet');
    expect(text).not.toContain('Request body');
    expect(formatRequest(network.get('1')!, { request: { kind: 'none' }, response: { kind: 'binary', bytes: 2048 } }))
      .toContain('Response body: 2.0 kB, binary data (not shown)');
    expect(formatRequest(network.get('1')!, { request: { kind: 'none' }, response: { kind: 'binary' } }))
      .toContain('Response body: binary data (not shown)');
  });
});
