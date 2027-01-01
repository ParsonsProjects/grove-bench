import { describe, it, expect, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { JsonRpcConnection, JsonRpcError, RPC_ERRORS, errorText, type RpcHandlers } from './rpc.js';

/** A connection whose agent side is two streams: `send` writes a line as the
 *  agent, `sent` reads what the connection wrote back. */
function connect(handlers: Partial<RpcHandlers> = {}) {
  const fromAgent = new PassThrough();
  const toAgent = new PassThrough();
  const sent: unknown[] = [];
  toAgent.setEncoding('utf8');
  toAgent.on('data', (chunk: string) => {
    for (const line of chunk.split('\n')) if (line) sent.push(JSON.parse(line));
  });
  const all: RpcHandlers = {
    onRequest: vi.fn(() => Promise.resolve('ok')),
    onNotification: vi.fn(),
    onBadLine: vi.fn(),
    ...handlers,
  };
  const rpc = new JsonRpcConnection(fromAgent, toAgent, all);
  const send = (message: unknown) => fromAgent.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
  return { rpc, send, sent, handlers: all, fromAgent, toAgent };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('errorText', () => {
  it('adds the cause an agent keeps in the data, unless the message has it', () => {
    const text = (message: string, data?: unknown) => errorText(new JsonRpcError(RPC_ERRORS.internal, message, data));
    expect(text('Internal error', { details: 'No quota left' })).toBe('Internal error: No quota left');
    expect(text('Internal error', { error: { code: 429, message: 'No quota left' } })).toBe('Internal error: No quota left');
    expect(text('No quota left', { details: 'No quota left' })).toBe('No quota left');
    for (const data of [undefined, null, 'x', {}, { details: 5 }, { details: ' ' }]) expect(text('Internal error', data)).toBe('Internal error');
    expect(errorText(new Error('gone'))).toBe('gone');
    expect(errorText('gone')).toBe('gone');
  });
});

describe('JsonRpcConnection', () => {
  it('matches a response to its request', async () => {
    const { rpc, send, sent } = connect();
    const result = rpc.request('session/new', { cwd: '/x' });
    await settle();
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd: '/x' } }]);
    send({ jsonrpc: '2.0', id: 1, result: { sessionId: 's1' } });
    await expect(result).resolves.toEqual({ sessionId: 's1' });
  });

  it("rejects a request the agent answers with an error, keeping its code", async () => {
    const { rpc, send } = connect();
    const result = rpc.request('session/load');
    send({ jsonrpc: '2.0', id: 1, error: { code: RPC_ERRORS.resourceNotFound, message: 'No such session' } });
    await expect(result).rejects.toEqual(new JsonRpcError(RPC_ERRORS.resourceNotFound, 'No such session'));
  });

  it('answers an error that is not an object as an internal error', async () => {
    const { rpc, send } = connect();
    const result = rpc.request('x');
    send({ jsonrpc: '2.0', id: 1, error: 'broken' });
    const err = await result.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JsonRpcError);
    expect(err).toMatchObject({ code: RPC_ERRORS.internal, message: 'Agent error' });
  });

  it("answers the agent's request, and passes on its notifications", async () => {
    const { send, sent, handlers } = connect();
    send({ jsonrpc: '2.0', id: 'a', method: 'fs/read_text_file', params: { path: 'f' } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { update: 1 } });
    await settle();
    expect(handlers.onRequest).toHaveBeenCalledWith('fs/read_text_file', { path: 'f' });
    expect(handlers.onNotification).toHaveBeenCalledWith('session/update', { update: 1 });
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 'a', result: 'ok' }]);
  });

  it('sends no answer once the agent has gone', async () => {
    let answer!: (value: unknown) => void;
    const { rpc, send, sent } = connect({ onRequest: () => new Promise((resolve) => { answer = resolve; }) });
    send({ jsonrpc: '2.0', id: 'a', method: 'session/request_permission' });
    await settle();
    rpc.close(new Error('The agent closed its output'));
    answer('late');
    await settle();
    expect(sent).toEqual([]);
  });

  it('closes when writing to the agent fails, rather than throw it uncaught', async () => {
    const { rpc, toAgent } = connect();
    const result = expect(rpc.request('x')).rejects.toThrow('write EPIPE');
    toAgent.destroy(new Error('write EPIPE'));
    await result;
    expect(rpc.closed).toBe(true);
  });

  it('puts a line that comes in many chunks together, without reading it again for each', async () => {
    const { rpc, fromAgent, handlers } = connect();
    const result = rpc.request('fs/read');
    const text = 'x'.repeat(1_000_000);
    const sent = ` ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: text })}\r\n\n not json \n{"jsonrpc":"2.0",`;
    let searched = 0;
    const { indexOf } = String.prototype;
    const spy = vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, find: string, from?: number) {
      if (find === '\n') searched += this.length;
      return indexOf.call(this, find, from);
    });
    try {
      for (let at = 0; at < sent.length; at += 10_000) fromAgent.write(sent.slice(at, at + 10_000));
      await settle();
    } finally {
      spy.mockRestore();
    }
    await expect(result).resolves.toBe(text);
    expect(handlers.onBadLine).toHaveBeenCalledExactlyOnceWith('not json');
    expect(searched).toBeLessThan(3 * sent.length);
    // What came after the last line end starts the next one.
    fromAgent.write('"method":"done"}\n');
    await settle();
    expect(handlers.onNotification).toHaveBeenCalledExactlyOnceWith('done', undefined);
  });

  it('reports lines that are not JSON-RPC messages, or have an id that is not a string or number', async () => {
    const { send, sent, handlers } = connect();
    send('not json');
    send({ jsonrpc: '1.0', id: 1, method: 'x' });
    send({ jsonrpc: '2.0', id: { n: 1 }, method: 'x' });
    await settle();
    expect(handlers.onBadLine).toHaveBeenCalledTimes(3);
    expect(handlers.onRequest).not.toHaveBeenCalled();
    expect(handlers.onNotification).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});
