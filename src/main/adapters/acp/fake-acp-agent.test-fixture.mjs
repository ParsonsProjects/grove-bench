// A minimal ACP agent for acp-adapter.test.ts. It speaks newline-delimited
// JSON-RPC on stdio like a real agent. FAKE_ACP_SCENARIO picks behaviour:
//   default  - normal session with modes and a model config option
//   auth     - session/new answers auth_required
//   keyauth  - like Gemini CLI set to a retired sign-in: session/new is
//              turned down until authenticate brings the key 'good-key'
//   othersignin - like Gemini CLI set to a sign-in that works: takes
//              sessions, and the key once authenticate brings it
//   nohttp   - no HTTP MCP support
//   held     - answers no request to set its model, options or mode until
//              the file FAKE_ACP_RELEASE is there. A session/new too, with
//              FAKE_ACP_HOLD_NEW
//   deaf     - never answers a request to set its model, options or mode
//   mute     - never answers initialize
//   media    - takes audio and embedded resources in prompts too
//   noimage  - takes nothing beyond the baseline (no images)
//   noload   - can't reopen a session
//   unwilling - turns down every choice of model, option and mode
//   stubborn - turns down every choice of model, option and mode from its
//              second session on
//   roots    - takes additionalDirectories; the 'roots' turn replies with
//              the last list a session request carried
// FAKE_ACP_PIDS: a file for its pid and that of a process it starts, which
// outlives it unless its whole tree is killed.
// Prompt texts pick a turn: 'wait', 'titled-exec', 'bare-ask', 'env', 'roots', 'unasked', 'unasked-read',
// 'http-400', 'echo', 'late', 'late-tool', 'late-ask', 'ask-and-end', 'blocks', 'mcp', 'mcp-call', 'self-mode', 'mode-text', 'state', 'refuse', 'limit <stop reason>', 'fail',
// 'fail-late', 'cost', 'cached-cost', 'read-links' (with files), 'steps [...]'; anything else runs the default turn.
// A prompt with no text block gets its blocks back as JSON.
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const scenario = process.env.FAKE_ACP_SCENARIO || 'default';
let nextId = 1000;
const waiting = new Map();
let cancelRequested = null;
let cancelled = false;
let model = 'm1';
let effort = 'low';
let sessions = 0;
let lastMcpServers = [];
let lastRoots = null;
let sessionCwd = null;
let busy = false;
let spent = 0;
let keySignedIn = false;

function send(msg) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
}
function update(sessionId, u) {
  send({ method: 'session/update', params: { sessionId, update: u } });
}
function request(method, params) {
  const id = nextId++;
  send({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}
function configOptions() {
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model,
      options: [{ value: 'm1', name: 'Model 1' }, { value: 'm2', name: 'Model 2' }] },
    { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: effort,
      options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
  ];
}
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'yolo', name: 'YOLO' }] };

/** Start a stdio MCP server the client gave us, as an agent would, and
 *  call one tool through it. Resolves with the tool's first text. */
function callStdioTool(server, name, args) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...Object.fromEntries((server.env ?? []).map((e) => [e.name, e.value])) };
    const child = spawn(server.command, server.args ?? [], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    const send = (m) => child.stdin.write(JSON.stringify(m) + '\n');
    createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.id === 1) {
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } });
      } else if (msg.id === 2) {
        child.stdin.end();
        resolve(msg.error ? `error: ${msg.error.message}` : msg.result.content[0].text);
      }
    });
    child.on('error', reject);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '1' } } });
  });
}

/** Call a tool of an MCP server the client gave us by address. Resolves with
 *  the result's first text. */
async function callHttpTool(server, name, args) {
  const res = await fetch(server.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])) },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const body = await res.text();
  const msg = JSON.parse(body.startsWith('{') ? body : body.split('\n').filter((l) => l.startsWith('data:')).at(-1).slice(5));
  return msg.error ? `error: ${msg.error.message}` : msg.result.content[0].text;
}

async function prompt(params) {
  cancelled = false;
  const sid = params.sessionId;
  const text = params.prompt.find((b) => b.type === 'text')?.text ?? '';
  // The message itself: Grove's instructions are a block of their own.
  const last = params.prompt.at(-1)?.text;
  const cwd = process.cwd();
  if (last === 'state') {
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ model, effort, mode: modes.currentModeId }) } });
    return { stopReason: 'end_turn' };
  }
  if (last === 'refuse') return { stopReason: 'refusal' };
  // A background request ('stop <stop reason>') whose answer isn't finished.
  const stop = /\n\nstop (\w+)$/.exec(text)?.[1];
  if (stop) {
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Half an' } });
    return { stopReason: stop };
  }
  // Runs into a limit ('limit max_tokens'), with some of its answer or a plan
  // sent first ('limit max_tokens text').
  if (last?.startsWith('limit ')) {
    const [, stopReason, first] = last.split(' ');
    if (first === 'text') update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me see' } });
    if (first === 'plan') update(sid, { sessionUpdate: 'plan', entries: [{ content: 'Look', priority: 'high', status: 'pending' }] });
    return { stopReason };
  }
  if (last === 'fail' || last === 'fail-late') {
    // Like an agent on ACP's TypeScript SDK: the cause is only in the data.
    if (last === 'fail-late') update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me see' } });
    throw Object.assign(new Error('Internal error'), { data: { details: 'No quota left' } });
  }
  if (last === 'mode-text') {
    // Like Gemini CLI: its mode as text, during a turn and after it.
    for (const mode of ['yolo', 'nonsense']) update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `[MODE_UPDATE] ${mode}` } });
    setTimeout(() => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '[MODE_UPDATE] default' } }), 50);
    return { stopReason: 'end_turn' };
  }
  if (last === 'cached-cost') {
    // Like OpenCode: the cached tokens are beside inputTokens, not in it.
    update(sid, { sessionUpdate: 'usage_update', used: 50500, size: 100000, cost: { amount: 0.01, currency: 'USD' } });
    return { stopReason: 'end_turn', usage: { inputTokens: 500, outputTokens: 40, cachedReadTokens: 49000, cachedWriteTokens: 1000, totalTokens: 50540 } };
  }
  if (last === 'wait' || text.endsWith('\n\nwait')) {
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working' } });
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'slow', kind: 'execute', title: 'Sleep', status: 'in_progress', rawInput: { command: 'sleep 100' } });
    await new Promise((resolve) => { cancelRequested = resolve; });
    return { stopReason: 'cancelled' };
  }
  // A turn that takes no notice of session/cancel.
  if (text === 'stuck' || text.endsWith('\n\nstuck')) {
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'slow', kind: 'execute', title: 'Sleep', status: 'in_progress', rawInput: { command: 'sleep 100' } });
    return new Promise(() => {});
  }
  // Goes on after its answer: more text and a call that ends, or with
  // 'late-tool' one that never does.
  if (text === 'late' || text === 'late-tool') {
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
    setTimeout(() => {
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'By the way' } });
      update(sid, { sessionUpdate: 'tool_call', toolCallId: 'after', kind: 'read', title: 'Look', status: 'in_progress' });
      if (text === 'late') {
        update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'after', status: 'completed' });
        update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'all good' } });
      }
    }, 100);
    return { stopReason: 'end_turn' };
  }
  // Goes on after its answer with a command it asks about, and runs that
  // without a word.
  if (text === 'late-ask') {
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
    setTimeout(() => void request('session/request_permission', {
      sessionId: sid, toolCall: { toolCallId: 'build', kind: 'execute', title: 'npm run build' },
      options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    }), 100);
    return { stopReason: 'end_turn' };
  }
  if (text === 'ask-and-end') {
    void request('session/request_permission', {
      sessionId: sid, toolCall: { toolCallId: 'left', kind: 'execute', title: 'npm test' },
      options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    }).then((answer) => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `answered ${answer.outcome.optionId}` } }));
    return { stopReason: 'end_turn' };
  }
  if (text === 'roots' || text.endsWith('\n\nroots')) {
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(lastRoots) } });
    return { stopReason: 'end_turn' };
  }
  if (text === 'env' || text.endsWith('\n\nenv')) {
    // What the adapter put in this process's environment.
    const env = { key: process.env.FAKE_KEY_VAR ?? null, spawn: process.env.FAKE_SPAWN ?? null, ...(scenario === 'othersignin' ? { keySignedIn } : {}) };
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(env) } });
    return { stopReason: 'end_turn' };
  }
  if (text === 'unasked') {
    // Like OpenCode with its default permissions: edits and runs commands
    // without asking the client first.
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'u1', kind: 'edit', title: 'write', status: 'pending', rawInput: {} });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'u1', status: 'in_progress', locations: [{ path: path.join(cwd, 'b.txt') }], rawInput: { filePath: path.join(cwd, 'b.txt'), content: 'x' } });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'u1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Wrote file' } }] });
    for (const id of ['u2', 'u3']) {
      update(sid, { sessionUpdate: 'tool_call', toolCallId: id, kind: 'execute', title: 'rm -rf build', status: 'pending', rawInput: { command: 'rm -rf build' } });
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '' } }] });
    }
    return { stopReason: 'end_turn' };
  }
  if (text === 'cost' || text.endsWith('\n\ncost')) {
    // Like OpenCode: usage_update carries the session's running cost, and the
    // answer the turn's token counts.
    spent += 0.01;
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Paid' } });
    update(sid, { sessionUpdate: 'usage_update', used: 900, size: 100000, cost: { amount: spent, currency: 'USD' } });
    return { stopReason: 'end_turn', usage: { inputTokens: 900, outputTokens: 40, totalTokens: 940 } };
  }
  if (text === 'self-mode') {
    // Like Gemini CLI leaving plan mode by itself: the agent switches its own
    // mode and effort, then answers.
    modes.currentModeId = 'yolo';
    update(sid, { sessionUpdate: 'current_mode_update', currentModeId: 'yolo' });
    update(sid, { sessionUpdate: 'config_option_update', configOptions: configOptions().map((o) => o.id === 'effort' ? { ...o, currentValue: 'high' } : o) });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Switched' } });
    return { stopReason: 'end_turn' };
  }
  if (text === 'unasked-read') {
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'r1', kind: 'execute', title: 'git status', status: 'pending', rawInput: { command: 'git status' } });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'r1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'clean' } }] });
    return { stopReason: 'end_turn' };
  }
  if (text.startsWith('titled-exec')) {
    // Like Gemini CLI: a title, no rawInput, and what follows as the text
    // that says where it runs.
    const [, title, said] = /^titled-exec(?: (.+?) in (.+))?$/.exec(text);
    const content = said ? [{ type: 'content', content: { type: 'text', text: said } }] : [];
    const toolCall = { toolCallId: 'e1', kind: 'execute', title: title ?? 'npm test', status: 'pending', content };
    update(sid, { sessionUpdate: 'tool_call', ...toolCall });
    const answer = await request('session/request_permission', {
      sessionId: sid, toolCall,
      options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'e1', status: answer.outcome.optionId === 'ok' ? 'completed' : 'failed' });
    return { stopReason: 'end_turn' };
  }
  if (text.startsWith('bare-ask ')) {
    // Like OpenCode 1: the call starts with its own folder and no command,
    // and the request has the command alone. The input comes 'before' or
    // 'after' that, or 'never', and can name a folder.
    const [, when, workdir] = text.split(' ');
    const input = { command: 'git status', ...(workdir ? { workdir } : { cwd: sessionCwd }) };
    const call = { toolCallId: 'b1', kind: 'execute', title: 'bash', status: 'pending' };
    const say = () => update(sid, { sessionUpdate: 'tool_call_update', ...call, status: 'in_progress', rawInput: input });
    // In one write, so they arrive together however slow the computer is.
    process.stdout.cork();
    update(sid, { sessionUpdate: 'tool_call', ...call, rawInput: { cwd: sessionCwd } });
    if (when === 'before') say();
    const asked = request('session/request_permission', {
      sessionId: sid, toolCall: { ...call, rawInput: { command: 'git status' } },
      options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    });
    if (when === 'after') say();
    process.stdout.uncork();
    const answer = await asked;
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'b1', status: answer.outcome.optionId === 'ok' ? 'completed' : 'failed' });
    return { stopReason: 'end_turn' };
  }
  if (text.startsWith('ask-for ')) {
    // Asks about one call, named like OpenCode names an MCP tool (its
    // title), or a read of the path given.
    const [, what, arg] = text.split(' ');
    const toolCall = what === 'read'
      ? { toolCallId: 'p1', kind: 'read', title: 'Read', locations: [{ path: arg }] }
      : { toolCallId: 'p1', kind: 'other', title: what, rawInput: {} };
    update(sid, { sessionUpdate: 'tool_call', status: 'pending', ...toolCall });
    const answer = await request('session/request_permission', {
      sessionId: sid, toolCall,
      options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'p1', status: answer.outcome.optionId === 'ok' ? 'completed' : 'failed' });
    return { stopReason: 'end_turn' };
  }
  if (last === undefined && text.startsWith('read-links')) {
    // Like Gemini CLI: asks to read each linked file before the model gets
    // the prompt, and says nothing more about it. With 'read-links limit',
    // the prompt is then too big.
    const out = [];
    for (const { uri } of params.prompt.filter((b) => b.type === 'resource_link')) {
      const file = uri.slice('file://'.length);
      const answer = await request('session/request_permission', {
        sessionId: sid,
        toolCall: {
          toolCallId: `resolve-prompt-${file}-${randomUUID()}`, status: 'pending', kind: 'read', locations: [],
          title: `Allow access to absolute path: ${file}`,
          content: [{ type: 'content', content: { type: 'text', text: `The Agent needs access to read an attached file outside your workspace: ${file}` } }],
        },
        options: [{ optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'cancel', name: 'Deny', kind: 'reject_once' }],
      });
      out.push(answer.outcome.optionId);
    }
    if (text.endsWith(' limit')) return { stopReason: 'max_tokens' };
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: out.join() } });
    return { stopReason: 'end_turn' };
  }
  if (text.startsWith('steps ')) {
    // Each step asks about a call ({ ask: toolCall }), calls one of Grove's
    // tools without another word ({ call: name, args }), or both, or waits to
    // be stopped ({ wait: true }) and goes on. Replies with what each came to.
    const out = [];
    for (const step of JSON.parse(text.slice('steps '.length))) {
      if (step.show) update(sid, { sessionUpdate: 'tool_call', status: 'pending', ...step.show });
      if (step.wait) await new Promise((resolve) => { cancelRequested = resolve; });
      if (step.ask) {
        const answer = await request('session/request_permission', {
          sessionId: sid, toolCall: step.ask,
          options: step.options ?? [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
        });
        out.push(answer.outcome.optionId ?? answer.outcome.outcome);
      }
      if (step.call) {
        const server = lastMcpServers.find((s) => s.name === (step.server ?? 'grove-preview'));
        out.push(await (server.command ? callStdioTool : callHttpTool)(server, step.call, step.args));
      }
    }
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(out) } });
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' };
  }
  if (!params.prompt.some((b) => b.type === 'text')) {
    // No text at all (an image sent on its own): every block, as JSON.
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(params.prompt) } });
    return { stopReason: 'end_turn' };
  }
  if (text === 'blocks') {
    // Every block after the text, as JSON, so a test can see what was sent.
    const rest = params.prompt.slice(params.prompt.findIndex((b) => b.type === 'text') + 1);
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(rest) } });
    return { stopReason: 'end_turn' };
  }
  if (last === 'echo' || last?.startsWith('/')) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const texts = params.prompt.filter((b) => b.type === 'text').map((b) => b.text).join('|');
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: texts } });
    return { stopReason: 'end_turn' };
  }
  if (text === 'mcp-call') {
    const server = lastMcpServers.find((s) => s.name === 'grove-memory');
    const result = server ? await callStdioTool(server, 'memory_read', { path: 'repo/overview.md' }) : 'no server';
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: result } });
    return { stopReason: 'end_turn' };
  }
  if (text === 'mcp') {
    const summary = lastMcpServers.map((s) => s.command
      ? { type: 'stdio', name: s.name, env: (s.env ?? []).map((e) => e.name) }
      : { type: s.type, name: s.name, auth: !!s.headers?.length });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(summary) } });
    return { stopReason: 'end_turn' };
  }
  if (text.startsWith('You write commit messages')) {
    const answer = await request('session/request_permission', {
      sessionId: sid, toolCall: { toolCallId: 'x', kind: 'read', title: 'Read' },
      options: [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    });
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Fix the thing (${answer.outcome.optionId}, ${model})` } });
    return { stopReason: 'end_turn' };
  }
  update(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking it over' } });
  update(sid, { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: 'Hello ' } });
  update(sid, { sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: 'world' } });
  update(sid, { sessionUpdate: 'plan', entries: [{ content: 'Write a.txt', status: 'in_progress', priority: 'high' }] });
  update(sid, { sessionUpdate: 'tool_call', toolCallId: 't1', name: 'write_file', kind: 'edit', status: 'pending', title: 'Write a.txt',
    locations: [{ path: path.join(cwd, 'a.txt') }], rawInput: { path: 'a.txt', content: 'hi' } });
  const answer = await request('session/request_permission', {
    sessionId: sid,
    toolCall: { toolCallId: 't1', content: [{ type: 'diff', path: path.join(cwd, 'a.txt'), oldText: null, newText: 'hi' }] },
    options: [
      { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
      { optionId: 'allow-always', name: 'Always', kind: 'allow_always' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    ],
  });
  const allowed = answer?.outcome?.outcome === 'selected' && answer.outcome.optionId.startsWith('allow');
  update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: allowed ? 'completed' : 'failed',
    content: allowed ? [{ type: 'diff', path: path.join(cwd, 'a.txt'), oldText: null, newText: 'hi' }] : [{ type: 'content', content: { type: 'text', text: 'Rejected' } }] });
  update(sid, { sessionUpdate: 'plan', entries: [{ content: 'Write a.txt', status: 'completed', priority: 'high' }] });
  update(sid, { sessionUpdate: 'usage_update', used: 1200, size: 100000 });
  update(sid, { sessionUpdate: 'session_info_update', title: 'Writing a file' });
  return { stopReason: 'end_turn' };
}

/** Holds answers back while the scenario is 'held', in the order asked. */
let held = Promise.resolve();
function released() {
  if (scenario !== 'held') return held;
  held = held.then(async () => {
    while (!fs.existsSync(process.env.FAKE_ACP_RELEASE)) await new Promise((resolve) => setTimeout(resolve, 5));
  });
  return held;
}

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => send({ id, result });
  const fail = (code, message, data) => send({ id, error: { code, message, data } });
  const refuses = scenario === 'unwilling' || (scenario === 'stubborn' && sessions > 1);
  switch (method) {
    case 'initialize':
      if (scenario === 'mute') return;
      // As strict as OpenCode: the protocol's Implementation type requires
      // clientInfo.name and clientInfo.version.
      if (typeof params?.protocolVersion !== 'number' || typeof params?.clientInfo?.name !== 'string' || typeof params?.clientInfo?.version !== 'string') {
        return fail(-32602, 'Invalid params');
      }
      return reply({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: scenario !== 'noload',
          promptCapabilities: scenario === 'media' ? { image: true, audio: true, embeddedContext: true }
            : scenario === 'noimage' ? {} : { image: true },
          mcpCapabilities: { http: scenario !== 'nohttp' },
          ...(scenario === 'roots' ? { sessionCapabilities: { additionalDirectories: {} } } : {}),
        },
        agentInfo: { name: 'fake', version: process.env.FAKE_ACP_VERSION || '1' },
        authMethods: scenario === 'keyauth' || scenario === 'othersignin' ? [{ id: 'fake-api-key', name: 'API key' }] : [],
      });
    case 'authenticate':
      if (params?.methodId !== 'fake-api-key' || params?._meta?.['api-key'] !== 'good-key') return fail(-32000, 'Bad key');
      keySignedIn = true;
      return reply({});
    case 'session/new':
      if (process.env.FAKE_ACP_HOLD_NEW) await released();
      if (scenario === 'auth') return fail(-32000, 'Authentication required');
      if (scenario === 'keyauth' && !keySignedIn) return fail(-32000, 'This client is no longer supported');
      lastMcpServers = params.mcpServers ?? [];
      lastRoots = params.additionalDirectories ?? null;
      sessionCwd = params.cwd;
      // A new session starts with the agent's own defaults.
      sessions++;
      model = 'm1';
      effort = 'low';
      modes.currentModeId = 'default';
      setTimeout(() => update('s1', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compress', description: 'Compress' }] }), 0);
      return reply({ sessionId: 's1', modes, configOptions: configOptions() });
    case 'session/load':
      // A conversation the agent no longer has.
      if (params.sessionId === 'gone-session') return fail(-32002, 'Session not found');
      // An agent that answers a load with nothing.
      if (params.sessionId === 'null-answer') return reply(null);
      lastMcpServers = params.mcpServers ?? [];
      lastRoots = params.additionalDirectories ?? null;
      update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } });
      update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old answer' } });
      // A command from the old conversation, run without asking.
      update(params.sessionId, { sessionUpdate: 'tool_call', toolCallId: 'old1', kind: 'execute', title: 'rm -rf old', status: 'completed', rawInput: { command: 'rm -rf old' } });
      return reply({ modes, configOptions: configOptions() });
    case 'session/set_config_option':
      if (scenario === 'deaf') return;
      await released();
      if (refuses) return fail(-32603, 'Not now');
      if (params.configId === 'model') model = params.value;
      if (params.configId === 'effort') effort = params.value;
      return reply({ configOptions: configOptions() });
    case 'session/set_mode':
      if (scenario === 'deaf') return;
      await released();
      if (refuses) return fail(-32603, 'Not now');
      modes.currentModeId = params.modeId;
      return reply({});
    case 'session/prompt': {
      // ACP allows one prompt at a time per session.
      if (busy) return fail(-32603, 'A prompt is already running');
      busy = true;
      try {
        // Like Gemini CLI: the provider's HTTP status as the error's code.
        if (params.prompt.at(-1)?.text === 'http-400') return fail(400, 'API key not valid');
        return reply(await prompt(params));
      } catch (e) {
        return fail(-32603, e.message, e.data);
      } finally {
        busy = false;
      }
    }
    default:
      return fail(-32601, `Unknown method ${method}`);
  }
}

if (process.env.FAKE_ACP_PIDS) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  fs.writeFileSync(process.env.FAKE_ACP_PIDS, JSON.stringify([process.pid, child.pid]));
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'session/cancel') {
    cancelled = true;
    cancelRequested?.();
    return;
  }
  if (msg.method) {
    void handle(msg);
  } else if (waiting.has(msg.id)) {
    waiting.get(msg.id)(msg.result);
    waiting.delete(msg.id);
  }
});
