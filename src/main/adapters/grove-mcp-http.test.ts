import { describe, it, expect, afterEach, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startGroveMcpHttp, type GroveCall, type GroveMcpHttp } from './grove-mcp-http.js';
import { memoryServer, projectsServer } from './grove-tools.js';
import type { MemoryOperations } from './types.js';

vi.mock('../logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }));

function fakeMemory(): MemoryOperations {
  const files = new Map<string, string>([['repo/overview.md', '# Overview']]);
  return {
    list: () => [...files.keys()].map((path) => ({ path, name: path, description: '', type: 'repo' }) as any),
    read: (p) => files.get(p) ?? null,
    write: (p, c) => { files.set(p, c); },
    delete: (p) => files.delete(p),
    search: async (query, options) => {
      const hits = query === 'overview' && options.archived !== 'only'
        ? [{ relativePath: 'repo/overview.md', title: 'Overview', description: 'What it is', updatedAt: '', archived: null, snippet: '# Overview', score: 1 }]
        : [];
      return { words: query.split(' '), hits, total: hits.length };
    },
  };
}

let running: GroveMcpHttp | null = null;
afterEach(async () => {
  await running?.close();
  running = null;
});

async function connect(endpoint: GroveMcpHttp['endpoints'][number]) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  const headers = Object.fromEntries(endpoint.headers.map((h) => [h.name, h.value]));
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint.url), { requestInit: { headers } }));
  return client;
}

describe('startGroveMcpHttp', () => {
  it('serves each Grove server at its own loopback address', async () => {
    running = await startGroveMcpHttp([memoryServer(fakeMemory())]);
    expect(running.endpoints).toHaveLength(1);
    expect(running.endpoints[0].url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/grove-memory$/);

    const client = await connect(running.endpoints[0]);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['memory_list', 'memory_read', 'memory_search', 'memory_write', 'memory_delete']);

    const result = await client.callTool({ name: 'memory_read', arguments: { path: 'repo/overview.md' } });
    expect(result.content).toEqual([{ type: 'text', text: '# Overview' }]);
    await client.close();
  });

  it('asks the gate before a call, with its checked arguments, and hands the agent a refusal', async () => {
    const gate = vi.fn(async ({ args }: GroveCall) => (args.path === 'repo/overview.md' ? null : 'Not that one'));
    running = await startGroveMcpHttp([memoryServer(fakeMemory())], { gate });
    const client = await connect(running.endpoints[0]);
    expect(await client.callTool({ name: 'memory_read', arguments: { path: 'repo/overview.md', extra: 1 } })).toMatchObject({ content: [{ text: '# Overview' }] });
    expect(gate).toHaveBeenCalledWith(expect.objectContaining({ server: 'grove-memory', tool: 'memory_read', args: { path: 'repo/overview.md' } }));
    expect(await client.callTool({ name: 'memory_read', arguments: { path: 'b.md' } })).toMatchObject({ isError: true, content: [{ text: 'Not that one' }] });
    await client.close();
  });

  it('tells a client that a call is still waiting', async () => {
    let allow!: (answer: null) => void;
    running = await startGroveMcpHttp([memoryServer(fakeMemory())], { keepAliveMs: 5, gate: () => new Promise((resolve) => { allow = resolve; }) });
    const client = await connect(running.endpoints[0]);
    // Answered only once the client has heard of it.
    const onprogress = vi.fn(() => allow(null));
    const result = await client.callTool({ name: 'memory_read', arguments: { path: 'repo/overview.md' } }, undefined, { onprogress });
    expect(result).toMatchObject({ content: [{ text: '# Overview' }] });
    expect(onprogress).toHaveBeenCalled();
    await client.close();
  });

  it('tells a client that a tool is still at work, and the tool when the client stops waiting', async () => {
    let finish!: (text: string) => void;
    const link = vi.fn((_project: string, _reason?: string, _signal?: AbortSignal) => new Promise<string>((resolve) => { finish = resolve; }));
    running = await startGroveMcpHttp([projectsServer({ link })], { keepAliveMs: 5 });
    const client = await connect(running.endpoints[0]);
    const onprogress = vi.fn(() => finish('Its worktree is at /wt/b1'));
    expect(await client.callTool({ name: 'project_link', arguments: { project: 'b' } }, undefined, { onprogress })).toMatchObject({ content: [{ text: 'Its worktree is at /wt/b1' }] });
    expect(onprogress).toHaveBeenCalled();

    const abort = new AbortController();
    const given = client.callTool({ name: 'project_link', arguments: { project: 'b' } }, undefined, { signal: abort.signal }).catch(() => {});
    await vi.waitFor(() => expect(link).toHaveBeenCalledTimes(2));
    abort.abort();
    await given;
    await vi.waitFor(() => expect(link.mock.calls[1][2]!.aborted).toBe(true));
    finish('');
    await client.close();
  });

  it('doesn\'t run a call the client gave up on, whatever the answer', async () => {
    const memory = fakeMemory();
    const write = vi.spyOn(memory, 'write');
    const abort = new AbortController();
    const given = new Promise<void>((done) => {
      void startGroveMcpHttp([memoryServer(memory)], {
        gate: ({ signal }) => new Promise((resolve) => {
          signal.addEventListener('abort', () => { resolve(null); done(); });
          abort.abort();
        }),
      }).then(async (server) => {
        running = server;
        const client = await connect(server.endpoints[0]);
        await client.callTool({ name: 'memory_write', arguments: { path: 'a.md', content: 'x' } }, undefined, { signal: abort.signal }).catch(() => {});
      });
    });
    await given;
    await running!.close();
    expect(write).not.toHaveBeenCalled();
  });

  it('serves memory_search with its options', async () => {
    running = await startGroveMcpHttp([memoryServer(fakeMemory())]);
    const client = await connect(running.endpoints[0]);
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === 'memory_search')?.inputSchema as { properties: Record<string, { enum?: string[] }>; required?: string[] };
    expect(schema.required).toEqual(['query']);
    expect(schema.properties.archived.enum).toEqual(['include', 'exclude', 'only']);

    const found = await client.callTool({ name: 'memory_search', arguments: { query: 'overview' } });
    expect(found.content).toEqual([{ type: 'text', text: '1 file matches "overview":\n- repo/overview.md: Overview. What it is\n  # Overview\nRead a file with memory_read.' }]);
    const none = await client.callTool({ name: 'memory_search', arguments: { query: 'overview', archived: 'only' } });
    expect(none.content).toEqual([{ type: 'text', text: 'No archived thread note matches "overview". memory_list shows every file.' }]);
    const bad = await client.callTool({ name: 'memory_search', arguments: { query: 'overview', archived: 'all' } });
    expect(bad.isError).toBe(true);
    await client.close();
  });

  it('turns away requests without the token', async () => {
    running = await startGroveMcpHttp([memoryServer(fakeMemory())]);
    const res = await fetch(running.endpoints[0].url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
  });

  it('answers 404 for a server it does not serve', async () => {
    running = await startGroveMcpHttp([memoryServer(fakeMemory())]);
    const url = running.endpoints[0].url.replace('grove-memory', 'grove-preview');
    const res = await fetch(url, { method: 'POST', headers: { authorization: running.endpoints[0].headers[0].value } });
    expect(res.status).toBe(404);
  });
});
