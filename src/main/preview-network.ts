/**
 * The network requests of the agent's Preview page, for preview_network:
 * built from the DevTools protocol's Network events, listed newest last, and
 * one request in full (headers and bodies). The bodies themselves stay in
 * the page's DevTools buffer; PreviewManager fetches them when asked.
 */

/** Sign-in headers: shown as present, never with their value. */
const SECRET_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie']);
/** Other headers that usually carry a key or token: X-API-Key, X-Auth-Token,
 *  X-CSRF-Token, X-Amz-Security-Token, X-Session-Id, X-Hub-Signature. */
const SECRET_HEADER_WORDS = /(api-?key|token|secret|session|csrf|xsrf|signature|password|credential)/i;

function isSecretHeader(lower: string): boolean {
  return SECRET_HEADERS.has(lower) || SECRET_HEADER_WORDS.test(lower.replace(/_/g, '-'));
}

/** Types listed by default: what an app's own code asks for, not its files. */
const API_TYPES = new Set(['Document', 'Fetch', 'XHR', 'EventSource', 'WebSocket', 'Preflight']);

const MAX_BODY_CHARS = 20_000;
const DEFAULT_LIST = 50;
const MAX_LIST = 300;

export interface NetworkRequest {
  /** The number the agent passes back. */
  id: string;
  /** The DevTools protocol's requestId, for fetching bodies. A redirect keeps
   *  it, so the newest request with it is the one that holds the body. */
  cdpId: string;
  method: string;
  url: string;
  /** The protocol's resource type: Document, Fetch, XHR, Script, Image, ... */
  type: string;
  /** The frame that made it. */
  frameId?: string;
  /** Wall-clock start, ms since the epoch. */
  startedAt: number;
  /** The protocol's monotonic timestamps, seconds, for durations. */
  startTs: number;
  endTs?: number;
  requestHeaders: Record<string, string>;
  postData?: string;
  hasPostData: boolean;
  status?: number;
  statusText?: string;
  mimeType?: string;
  responseHeaders?: Record<string, string>;
  /** Bytes received, as sent (compressed). */
  size?: number;
  fromCache?: boolean;
  state: 'pending' | 'done' | 'failed';
  error?: string;
  redirectedTo?: string;
  /** Whether Chromium sends this one's headers as they went over the wire.
   *  Unknown until its response. */
  hasWire?: boolean;
  wireRequest?: Record<string, string>;
  wireResponse?: Record<string, string>;
}

/** A request's or a response's headers as they went over the wire, with the
 *  cookies, which the other events leave out. They come in events of their
 *  own, before or after the request's, and every hop of a redirect has the
 *  same requestId: so they're kept in order and matched to the hops that have
 *  them. */
interface WireHeaders {
  hops: NetworkRequest[];
  request: Array<Record<string, string>>;
  response: Array<Record<string, string>>;
}

/** The fields read from the protocol's Network events. */
interface CdpRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  postData?: string;
  hasPostData?: boolean;
}

interface CdpResponse {
  url?: string;
  status: number;
  statusText?: string;
  headers?: Record<string, string>;
  mimeType?: string;
  fromDiskCache?: boolean;
  fromServiceWorker?: boolean;
  fromPrefetchCache?: boolean;
}

interface CdpEvent {
  requestId?: string;
  frameId?: string;
  timestamp?: number;
  wallTime?: number;
  type?: string;
  request?: CdpRequest;
  redirectResponse?: CdpResponse;
  redirectHasExtraInfo?: boolean;
  response?: CdpResponse;
  hasExtraInfo?: boolean;
  /** The ExtraInfo events'. */
  headers?: Record<string, string>;
  errorMessage?: string;
  encodedDataLength?: number;
  errorText?: string;
  canceled?: boolean;
  blockedReason?: string;
  url?: string;
}

export class PreviewNetwork {
  private requests: NetworkRequest[] = [];
  /** The newest request for each protocol requestId. */
  private byCdpId = new Map<string, NetworkRequest>();
  private wire = new Map<string, WireHeaders>();
  private seq = 0;

  constructor(private readonly limit = 300) {}

  /** Take one DevTools protocol event; anything but Network.* is ignored. */
  handle(method: string, params: unknown): void {
    if (!method.startsWith('Network.')) return;
    const p = (params ?? {}) as CdpEvent;
    const cdpId = p.requestId;
    if (!cdpId) return;
    const req = this.byCdpId.get(cdpId);
    switch (method) {
      case 'Network.requestWillBeSent': {
        if (!p.request) return;
        if (req && p.redirectResponse) {
          this.respond(req, p.redirectResponse);
          req.state = 'done';
          req.endTs = p.timestamp;
          req.redirectedTo = p.request.url;
          req.hasWire = p.redirectHasExtraInfo;
        }
        this.add({
          cdpId,
          method: p.request.method,
          url: p.request.url,
          type: p.type ?? 'Other',
          frameId: p.frameId,
          startedAt: p.wallTime ? p.wallTime * 1000 : Date.now(),
          startTs: p.timestamp ?? 0,
          requestHeaders: p.request.headers ?? {},
          postData: p.request.postData,
          hasPostData: !!p.request.hasPostData || p.request.postData !== undefined,
          state: 'pending',
        });
        this.matchWire(cdpId);
        return;
      }
      case 'Network.requestWillBeSentExtraInfo':
        this.wireFor(cdpId).request.push(p.headers ?? {});
        this.matchWire(cdpId);
        return;
      case 'Network.responseReceivedExtraInfo':
        this.wireFor(cdpId).response.push(p.headers ?? {});
        this.matchWire(cdpId);
        return;
      case 'Network.requestServedFromCache':
        if (req) req.fromCache = true;
        return;
      case 'Network.responseReceived':
        if (req && p.response) {
          this.respond(req, p.response);
          if (p.type) req.type = p.type;
          req.hasWire = p.hasExtraInfo;
          this.matchWire(cdpId);
        }
        return;
      case 'Network.loadingFinished':
        if (req) {
          req.state = 'done';
          req.endTs = p.timestamp;
          if (typeof p.encodedDataLength === 'number') req.size = p.encodedDataLength;
        }
        return;
      case 'Network.loadingFailed':
        if (req) {
          req.state = 'failed';
          req.endTs = p.timestamp;
          req.error = p.canceled ? 'canceled' : p.blockedReason ? `blocked (${p.blockedReason})` : (p.errorText || 'failed');
        }
        return;
      case 'Network.webSocketCreated':
        if (p.url) {
          this.add({ cdpId, method: 'GET', url: p.url, type: 'WebSocket', startedAt: Date.now(), startTs: 0, requestHeaders: {}, hasPostData: false, state: 'pending' });
        }
        return;
      case 'Network.webSocketHandshakeResponseReceived':
        if (req && p.response) this.respond(req, p.response);
        return;
      case 'Network.webSocketFrameError':
        if (req) req.error = p.errorMessage;
        return;
      case 'Network.webSocketClosed':
        if (req) {
          // Without an answer it never opened.
          req.state = req.status === undefined ? 'failed' : 'done';
          if (req.state === 'failed') req.error ??= 'closed before it connected';
          req.endTs = p.timestamp;
        }
        return;
    }
  }

  private add(fields: Omit<NetworkRequest, 'id'>): void {
    const req: NetworkRequest = { id: String(++this.seq), ...fields };
    this.requests.push(req);
    this.byCdpId.set(req.cdpId, req);
    this.wireFor(req.cdpId).hops.push(req);
    if (this.requests.length > this.limit) {
      for (const old of this.requests.splice(0, this.requests.length - this.limit)) {
        if (this.byCdpId.get(old.cdpId) === old) {
          this.byCdpId.delete(old.cdpId);
          this.wire.delete(old.cdpId);
        }
      }
    }
  }

  private wireFor(cdpId: string): WireHeaders {
    let wire = this.wire.get(cdpId);
    if (!wire) {
      wire = { hops: [], request: [], response: [] };
      this.wire.set(cdpId, wire);
      // Ones whose request never shows here go, oldest first.
      if (this.wire.size > this.limit * 2) {
        for (const [id, { hops }] of this.wire) {
          if (hops.length === 0 && id !== cdpId) { this.wire.delete(id); break; }
        }
      }
    }
    return wire;
  }

  /** Give each hop its headers as they went over the wire. Done again on every
   *  event, as what came early may belong to a hop that isn't here yet. */
  private matchWire(cdpId: string): void {
    const { hops, request, response } = this.wireFor(cdpId);
    let i = 0;
    for (const hop of hops) {
      const at = hop.hasWire === false ? -1 : i++;
      hop.wireRequest = request[at];
      hop.wireResponse = response[at];
    }
  }

  private respond(req: NetworkRequest, res: CdpResponse): void {
    req.status = res.status;
    req.statusText = res.statusText;
    req.responseHeaders = res.headers;
    req.mimeType = res.mimeType;
    if (res.fromDiskCache || res.fromPrefetchCache) req.fromCache = true;
  }

  /** A request by the number the list shows ("12" or "#12"). */
  get(id: string): NetworkRequest | null {
    const want = id.trim().replace(/^#/, '');
    return this.requests.find((r) => r.id === want) ?? null;
  }

  /** Whether `req` is the newest with its protocol id, so its body is still
   *  the one the buffer holds (an earlier hop of a redirect has none). */
  holdsBody(req: NetworkRequest): boolean {
    return this.byCdpId.get(req.cdpId) === req && !req.redirectedTo;
  }

  /** Whether `req` is the document its frame has loaded most recently. */
  isLatestDocument(req: NetworkRequest): boolean {
    if (req.type !== 'Document' || req.redirectedTo) return false;
    const latest = this.requests.findLast((r) => r.type === 'Document' && r.frameId === req.frameId);
    return latest === req;
  }

  get size(): number {
    return this.requests.length;
  }

  /** The newest requests matching the options, oldest first. */
  list(opts: { filter?: string; include?: 'api' | 'all'; limit?: number } = {}): { shown: NetworkRequest[]; matched: number; hidden: number } {
    const filter = opts.filter?.trim().toLowerCase();
    const byUrl = filter ? this.requests.filter((r) => r.url.toLowerCase().includes(filter)) : this.requests;
    const matching = opts.include === 'all' ? byUrl : byUrl.filter(isApiRequest);
    const limit = Math.min(MAX_LIST, Math.max(1, Math.round(opts.limit ?? DEFAULT_LIST)));
    return { shown: matching.slice(-limit), matched: matching.length, hidden: byUrl.length - matching.length };
  }
}

/** Listed by default: the app's own calls and pages, and anything that failed. */
function isApiRequest(r: NetworkRequest): boolean {
  return API_TYPES.has(r.type) || r.state === 'failed' || (r.status ?? 0) >= 400;
}

// ─── Formatting ───

function clock(time: number): string {
  const d = new Date(time);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)} kB`;
  return `${(n / 1_000_000).toFixed(1)} MB`;
}

function duration(r: NetworkRequest): string | null {
  if (r.endTs === undefined || !r.startTs) return null;
  return `${Math.max(0, Math.round((r.endTs - r.startTs) * 1000))} ms`;
}

/** A URL on the page's own origin as just its path. */
function shortUrl(url: string, origin: string | null): string {
  if (origin && url.startsWith(origin + '/')) return url.slice(origin.length);
  return url;
}

function outcome(r: NetworkRequest, origin: string | null): string {
  if (r.state === 'failed') return `failed: ${r.error}`;
  if (r.redirectedTo) return `${r.status ?? ''} → ${shortUrl(r.redirectedTo, origin)}`.trim();
  if (r.status !== undefined) return String(r.status);
  return 'pending';
}

/** One line per request. */
export function formatRequestLine(r: NetworkRequest, origin: string | null): string {
  const details = [r.type, r.size !== undefined && r.state === 'done' && !r.redirectedTo ? formatBytes(r.size) : null, duration(r), r.fromCache ? 'cached' : null]
    .filter(Boolean).join(', ');
  return `#${r.id} ${clock(r.startedAt)} ${r.method} ${shortUrl(r.url, origin)} → ${outcome(r, origin)} (${details})`;
}

/** The list preview_network returns. `pageUrl` lets same-site URLs show as paths. */
export function formatRequestList(result: ReturnType<PreviewNetwork['list']>, opts: { pageUrl: string; filter?: string; include?: 'api' | 'all' }): string {
  let origin: string | null = null;
  try { origin = /^https?:/.test(opts.pageUrl) ? new URL(opts.pageUrl).origin : null; } catch { /* no page */ }
  const { shown, matched, hidden } = result;
  const what = opts.filter ? ` matching ${JSON.stringify(opts.filter)}` : '';
  const hiddenFiles = `${hidden} script, style, image or other file ${hidden === 1 ? 'request is' : 'requests are'} hidden`;
  if (shown.length === 0) {
    const more = hidden > 0 ? ` ${hiddenFiles}: pass include "all" to list them.` : '';
    const workers = opts.filter ? ' Ones that web workers and service workers make themselves aren\'t listed.' : '';
    return `No requests${what} yet.${more}${workers}`;
  }
  const head = matched > shown.length
    ? `The last ${shown.length} of ${matched} requests${what}, oldest first:`
    : `${matched} ${matched === 1 ? 'request' : 'requests'}${what}, oldest first:`;
  const notes: string[] = [];
  if (origin) notes.push(`Paths are on ${origin}.`);
  if (hidden > 0) notes.push(`${hiddenFiles} (include "all" lists them).`);
  notes.push('Pass id to see a request\'s headers and bodies.');
  return [head, ...shown.map((r) => formatRequestLine(r, origin)), '', ...notes].join('\n');
}

/** What a request's or response's body turned out to be. */
export type BodyResult =
  | { kind: 'text'; text: string }
  /** `bytes` when known. */
  | { kind: 'binary'; bytes?: number }
  | { kind: 'none' }
  | { kind: 'unavailable'; reason: string };

/** Whether a MIME type is text worth showing. */
export function isTextMime(mime: string | undefined): boolean {
  if (!mime) return false;
  const m = mime.toLowerCase();
  return m.startsWith('text/') || /json|javascript|xml|x-www-form-urlencoded|graphql|svg|csv|yaml|ecmascript/.test(m);
}

/** A body from Network.getResponseBody. */
export function decodeBody(body: string, base64Encoded: boolean, mime: string | undefined): BodyResult {
  if (!base64Encoded) return { kind: 'text', text: body };
  const bytes = Buffer.from(body, 'base64');
  return isTextMime(mime) ? { kind: 'text', text: bytes.toString('utf8') } : { kind: 'binary', bytes: bytes.length };
}

/** The Content-Length a response gave, if any. */
export function contentLength(headers: Record<string, string> | undefined): number | undefined {
  const value = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === 'content-length')?.[1];
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isInteger(n) && n >= 0 ? n : undefined;
}

/** A header's value with any sign-in secret taken out. */
export function headerValue(name: string, value: string): string {
  const lower = name.toLowerCase();
  if (!isSecretHeader(lower)) return value;
  if (lower === 'cookie') {
    const names = value.split(';').map((c) => c.split('=')[0].trim()).filter(Boolean);
    return `${names.join(', ') || '(empty)'} (values hidden)`;
  }
  if (lower === 'set-cookie') {
    // One cookie per line when a response sets several.
    return value.split('\n').map((line) => {
      const [first, ...attrs] = line.split(';');
      const cookie = first.split('=')[0].trim();
      return [`${cookie}=(hidden)`, ...attrs.map((a) => a.trim())].join('; ');
    }).join('\n    ');
  }
  const [scheme, ...rest] = value.split(' ');
  const secret = rest.join(' ');
  return secret ? `${scheme} (hidden, ${secret.length} characters)` : `(hidden, ${value.length} characters)`;
}

function formatHeaders(headers: Record<string, string> | undefined, wire?: Record<string, string>): string[] {
  const entries = Object.entries(headers ?? {});
  const names = new Set(entries.map(([name]) => name.toLowerCase()));
  // The names of HTTP/2's own fields aren't headers.
  entries.push(...Object.entries(wire ?? {}).filter(([name]) => !names.has(name.toLowerCase()) && !name.startsWith(':')));
  if (entries.length === 0) return ['  (none)'];
  return entries.map(([name, value]) => `  ${name}: ${headerValue(name, value)}`);
}

function formatBody(label: string, body: BodyResult, mime?: string): string[] {
  switch (body.kind) {
    case 'none':
      return [];
    case 'unavailable':
      return ['', `${label}: ${body.reason}`];
    case 'binary':
      return ['', `${label}: ${[mime, body.bytes !== undefined ? formatBytes(body.bytes) : null, 'binary data (not shown)'].filter(Boolean).join(', ')}`];
    case 'text': {
      if (body.text === '') return ['', `${label}: empty`];
      const cut = body.text.length > MAX_BODY_CHARS;
      const text = cut ? body.text.slice(0, MAX_BODY_CHARS) : body.text;
      const about = [mime, `${body.text.length.toLocaleString('en-US')} characters`].filter(Boolean).join(', ');
      return ['', `${label} (${about}):`, text, ...(cut ? [`[Cut at ${MAX_BODY_CHARS.toLocaleString('en-US')} characters.]`] : [])];
    }
  }
}

/** One request in full. */
export function formatRequest(r: NetworkRequest, bodies: { request: BodyResult; response: BodyResult }): string {
  const lines = [`#${r.id} ${r.method} ${r.url}`, `Type: ${r.type}`];
  if (r.state === 'failed') lines.push(`Failed: ${r.error}`);
  if (r.status !== undefined) lines.push(`Status: ${r.status}${r.statusText ? ` ${r.statusText}` : ''}`);
  if (r.redirectedTo) lines.push(`Redirected to: ${r.redirectedTo}`);
  if (r.state === 'pending') lines.push('Still pending.');
  const timing = [
    `Started ${clock(r.startedAt)}`,
    duration(r) ? `took ${duration(r)}` : null,
    r.size !== undefined && r.state === 'done' && !r.redirectedTo ? `${formatBytes(r.size)} received` : null,
    r.fromCache ? 'from the cache' : null,
  ].filter(Boolean).join(', ');
  lines.push(timing, '', 'Request headers:', ...formatHeaders(r.requestHeaders, r.wireRequest));
  lines.push(...formatBody('Request body', bodies.request));
  if (r.responseHeaders || r.wireResponse) lines.push('', 'Response headers:', ...formatHeaders(r.responseHeaders, r.wireResponse));
  lines.push(...formatBody('Response body', bodies.response, r.mimeType));
  return lines.join('\n');
}
