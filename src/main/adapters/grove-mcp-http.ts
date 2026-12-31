/**
 * Grove's tool servers (grove-tools.ts) over MCP's Streamable HTTP transport,
 * for agents that connect to MCP servers by address rather than taking
 * in-process SDK servers the way Claude Code does (ACP agents, which get
 * them in `session/new`).
 *
 * One local HTTP server per agent query, on 127.0.0.1 and a free port, with
 * each Grove server at `/mcp/<name>`. Every request must carry the bearer
 * token made for that query, and Host must name the loopback address, so
 * other local processes and web pages (DNS rebinding) can't reach the
 * user's memory or Preview browser. Stateless: each request gets its own
 * MCP server and transport, so an agent that reconnects just works.
 *
 * An agent may call a tool without asking first, so the server itself asks
 * `gate` about each call. That can wait on the user for a long time, and
 * MCP clients give up on a quiet call (OpenCode after 30 seconds, Node's
 * fetch after five minutes): replies are event streams, kept going by
 * progress notes and empty lines.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { GroveServer, GroveServerName } from './grove-tools.js';
import { logger } from '../logger.js';

export interface GroveMcpEndpoint {
  name: GroveServerName;
  url: string;
  /** Headers the agent must send, as ACP's HttpHeader list. */
  headers: Array<{ name: string; value: string }>;
}

export interface GroveMcpHttp {
  endpoints: GroveMcpEndpoint[];
  close(): Promise<void>;
}

/** A call an agent sent to one of Grove's tools. */
export interface GroveCall {
  server: GroveServerName;
  tool: string;
  /** Checked against the tool's shape, unknown fields left out. */
  args: Record<string, unknown>;
  /** Aborts when the agent stops waiting for it. */
  signal: AbortSignal;
}

export interface GroveMcpOptions {
  /** Whether a call may run: null, or what to tell the agent if not. */
  gate?: (call: GroveCall) => Promise<string | null>;
  /** An agent reached this server. */
  onContact?: (server: GroveServerName) => void;
  /** How often a waiting call tells the agent it still is. */
  keepAliveMs?: number;
}

const KEEP_ALIVE_MS = 10_000;

function mcpServerFor(def: GroveServer, { gate, keepAliveMs = KEEP_ALIVE_MS }: GroveMcpOptions, givenUp: (requestId: unknown) => AbortSignal): McpServer {
  const server = new McpServer(
    { name: def.name, version: '1.0.0' },
    def.instructions ? { instructions: def.instructions } : undefined,
  );
  for (const tool of def.tools) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.shape, annotations: tool.annotations },
      // The MCP layer has validated args against the shape.
      async (args: unknown, extra) => {
        const input = (args ?? {}) as Record<string, unknown>;
        const signal = AbortSignal.any([extra.signal, givenUp(extra.requestId)]);
        // Until it's answered: the gate may ask the user, and so may a tool.
        const progressToken = extra._meta?.progressToken;
        let progress = 0;
        const waiting = setInterval(() => {
          if (progressToken === undefined) return;
          extra.sendNotification({
            method: 'notifications/progress',
            params: { progressToken, progress: ++progress, message: 'Waiting for an answer in Grove Bench' },
          }).catch(() => { /* gone: its signal says so */ });
        }, keepAliveMs);
        try {
          const refusal = gate ? await gate({ server: def.name, tool: tool.name, args: input, signal }) : null;
          // Nobody would hear of what it did.
          const why = refusal ?? (signal.aborted ? 'The agent stopped waiting for this call, so it did not run.' : null);
          if (why !== null) return { content: [{ type: 'text' as const, text: why }], isError: true };
          return await tool.run(input, signal);
        } finally {
          clearInterval(waiting);
        }
      },
    );
  }
  return server;
}

/** Start serving `servers`. Resolves once the port is open. */
export async function startGroveMcpHttp(servers: GroveServer[], options: GroveMcpOptions = {}): Promise<GroveMcpHttp> {
  const token = crypto.randomBytes(32).toString('base64url');
  const byName = new Map(servers.map((s) => [s.name, s]));
  let port = 0;
  /** Calls being answered, by server and request id: a client that gives up
   *  on one says so in a request of its own (notifications/cancelled). */
  const answering = new Map<string, AbortController>();

  const httpServer = http.createServer((req, res) => {
    void handle(req, res).catch((e) => {
      logger.warn('[grove-mcp-http] request failed:', e);
      if (!res.headersSent) res.writeHead(500).end();
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    const name = /^\/mcp\/([a-z-]+)\/?$/.exec(new URL(req.url ?? '/', 'http://localhost').pathname)?.[1];
    const def = name ? byName.get(name as GroveServerName) : undefined;
    if (!def) {
      res.writeHead(404).end();
      return;
    }
    options.onContact?.(def.name);
    let body: unknown;
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400).end();
        return;
      }
      const note = body as { method?: unknown; params?: { requestId?: unknown } } | null;
      if (note?.method === 'notifications/cancelled') answering.get(`${def.name} ${String(note.params?.requestId)}`)?.abort();
    }
    const calls: string[] = [];
    const server = mcpServerFor(def, options, (requestId) => {
      const key = `${def.name} ${String(requestId)}`;
      const controller = new AbortController();
      answering.set(key, controller);
      calls.push(key);
      return controller.signal;
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableDnsRebindingProtection: true,
      allowedHosts: [`127.0.0.1:${port}`, `localhost:${port}`],
    });
    // A comment line, which clients skip: bytes that keep the connection open.
    const alive = setInterval(() => {
      if (res.headersSent && String(res.getHeader('content-type')).includes('text/event-stream')) res.write(': waiting\n\n');
    }, options.keepAliveMs ?? KEEP_ALIVE_MS);
    res.on('close', () => {
      clearInterval(alive);
      for (const key of calls) answering.delete(key);
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', () => {
      httpServer.off('error', reject);
      resolve();
    });
  });
  port = (httpServer.address() as AddressInfo).port;

  return {
    endpoints: servers.map((s) => ({
      name: s.name,
      url: `http://127.0.0.1:${port}/mcp/${s.name}`,
      headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
    })),
    close: () => new Promise<void>((resolve) => {
      httpServer.closeAllConnections();
      httpServer.close(() => resolve());
    }),
  };
}
