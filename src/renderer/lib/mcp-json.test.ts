import { describe, it, expect } from 'vitest';
import { parseMcpJson } from './mcp-json.js';

/** Claude Code's rule, as its adapter describes it. */
const CLAUDE_NAMES = { pattern: '^[A-Za-z0-9_-]+$', rule: 'Server names can only contain letters, numbers, hyphens and underscores' };

describe('parseMcpJson()', () => {
  it('reads the mcpServers wrapper used by Claude Desktop and .mcp.json', () => {
    const text = JSON.stringify({
      mcpServers: {
        files: { command: 'npx', args: ['-y', '@acme/files'], env: { ROOT: 'C:\\work' } },
        docs: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer x' } },
      },
    });
    expect(parseMcpJson(text)).toEqual({
      ok: true,
      servers: [
        { name: 'files', transport: 'stdio', commandOrUrl: 'npx', args: ['-y', '@acme/files'], env: { ROOT: 'C:\\work' } },
        { name: 'docs', transport: 'http', commandOrUrl: 'https://example.com/mcp', headers: ['Authorization: Bearer x'] },
      ],
    });
  });

  it('reads the VS Code servers wrapper and a bare name map', () => {
    const vscode = parseMcpJson('{"servers":{"a":{"type":"sse","url":"https://a.example/sse"}}}');
    expect(vscode).toEqual({ ok: true, servers: [{ name: 'a', transport: 'sse', commandOrUrl: 'https://a.example/sse' }] });
    const bare = parseMcpJson('{"b":{"command":"uvx","args":["b-server"]}}');
    expect(bare).toEqual({ ok: true, servers: [{ name: 'b', transport: 'stdio', commandOrUrl: 'uvx', args: ['b-server'] }] });
  });

  it('names a single unwrapped config from the name field', () => {
    expect(parseMcpJson('{"url":"https://x.example/mcp"}', 'x')).toEqual({
      ok: true,
      servers: [{ name: 'x', transport: 'http', commandOrUrl: 'https://x.example/mcp' }],
      // Still, so the box being typed in stays.
      needsName: true,
    });
    expect(parseMcpJson('{"url":"https://x.example/mcp"}')).toMatchObject({ ok: false, needsName: true });
    expect(parseMcpJson('{"url":"https://x.example/mcp"}', 'my server', CLAUDE_NAMES)).toMatchObject({ ok: false, needsName: true });
  });

  it('maps streamable-http to http', () => {
    const r = parseMcpJson('{"mcpServers":{"s":{"type":"streamable-http","url":"https://s.example/mcp"}}}');
    expect(r).toMatchObject({ ok: true, servers: [{ transport: 'http' }] });
  });

  it('takes the transport from "transport" too, as some clients write it', () => {
    expect(parseMcpJson('{"mcpServers":{"s":{"transport":"sse","url":"https://s.example/sse"}}}')).toEqual({
      ok: true, servers: [{ name: 's', transport: 'sse', commandOrUrl: 'https://s.example/sse' }],
    });
    expect(parseMcpJson('{"mcpServers":{"s":{"transport":"ws","url":"wss://s"}}}')).toMatchObject({ ok: false, error: expect.stringMatching(/"ws" is not supported/) });
  });

  it("names what it leaves out and a server that is off, beside the servers, which are sent as they are", () => {
    const text = JSON.stringify({
      mcpServers: {
        files: { command: 'npx', cwd: 'C:\\work', disabled: true },
        docs: { url: 'https://d.example/mcp', oauth: { clientId: 'x' }, headersHelper: 'get.cmd', disabled: false },
        plain: { type: 'stdio', command: 'x', args: [], env: {} },
      },
    });
    expect(parseMcpJson(text)).toEqual({
      ok: true,
      servers: [
        { name: 'files', transport: 'stdio', commandOrUrl: 'npx' },
        { name: 'docs', transport: 'http', commandOrUrl: 'https://d.example/mcp' },
        { name: 'plain', transport: 'stdio', commandOrUrl: 'x' },
      ],
      leftOut: new Map([['files', ['cwd']], ['docs', ['oauth', 'headersHelper']]]),
      turnedOff: ['files'],
    });
    expect(parseMcpJson('{"mcpServers":{"a":{"command":"x","enabled":false}}}')).toMatchObject({ turnedOff: ['a'] });
  });

  it("names a VS Code config's inputs, which go with the file, and what still asks for one", () => {
    const text = JSON.stringify({
      inputs: [{ type: 'promptString', id: 'key', password: true }],
      servers: {
        gh: { type: 'http', url: 'https://g.example/mcp?t=${input:team}', headers: { Authorization: 'Bearer ${input:key}', 'X-Again': '${input:key}' } },
        files: { command: 'npx', args: ['--root', '${input:root}'], env: { KEY: '${input:key}' } },
        plain: { command: 'x', env: { HOME: '${HOME}' } },
      },
    });
    const parsed = parseMcpJson(text);
    expect(parsed).toMatchObject({
      ok: true,
      inputsLost: true,
      asksFor: new Map([['gh', ['${input:team}', '${input:key}']], ['files', ['${input:root}', '${input:key}']]]),
    });
    expect(parsed.ok && parsed.servers[0].headers).toContain('Authorization: Bearer ${input:key}');

    const without = parseMcpJson('{"inputs":[],"servers":{"a":{"command":"x"}}}');
    expect(without).not.toHaveProperty('inputsLost');
    expect(without).not.toHaveProperty('asksFor');
    // A server may be called that.
    expect(parseMcpJson('{"inputs":{"command":"x"}}')).toEqual({ ok: true, servers: [{ name: 'inputs', transport: 'stdio', commandOrUrl: 'x' }] });
  });

  it('rejects what the CLI would reject', () => {
    expect(parseMcpJson('not json')).toMatchObject({ ok: false, error: expect.stringMatching(/Not valid JSON/) });
    expect(parseMcpJson('{"mcpServers":{"my.server":{"command":"x"}}}', '', CLAUDE_NAMES)).toMatchObject({ ok: false, error: expect.stringMatching(/letters, numbers/) });
    // Another agent's rule, or none, decides instead
    expect(parseMcpJson('{"mcpServers":{"my.server":{"command":"x"}}}')).toMatchObject({ ok: true });
    expect(parseMcpJson('{"mcpServers":{"w":{"type":"ws","url":"wss://w"}}}')).toMatchObject({ ok: false, error: expect.stringMatching(/not supported/) });
    expect(parseMcpJson('{"mcpServers":{"e":{"command":"x","env":{"N":1}}}}')).toMatchObject({ ok: false, error: expect.stringMatching(/env/) });
    expect(parseMcpJson('{"mcpServers":{}}')).toMatchObject({ ok: false, error: expect.stringMatching(/No servers/) });
  });
});
