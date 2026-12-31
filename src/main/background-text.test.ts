import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('./background-tasks.js', () => ({ backgroundModelFor: () => 'small-model' }));

import { assertTextGeneration, generateBackgroundText, isChatter, unwrapFence } from './background-text.js';
import type { AgentAdapter } from './adapters/types.js';

function makeAdapter(generateText?: (sys: string, user: string, opts?: any) => Promise<string>): AgentAdapter {
  return { id: 'test', displayName: 'Test Agent', ...(generateText ? { generateText } : {}) } as unknown as AgentAdapter;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('assertTextGeneration', () => {
  it('throws for an agent without text generation', () => {
    expect(() => assertTextGeneration(makeAdapter())).toThrow('The Test Agent agent does not support text generation');
    expect(() => assertTextGeneration(makeAdapter(async () => ''))).not.toThrow();
  });
});

describe('generateBackgroundText', () => {
  it('asks on the background model in the given folder, naming what for in the token log', async () => {
    const generateText = vi.fn(async () => 'reply');
    expect(await generateBackgroundText(makeAdapter(generateText), 'sys', 'user', '/wt', { purpose: 'commit message' })).toBe('reply');
    expect(generateText).toHaveBeenCalledWith('sys', 'user', expect.objectContaining({ cwd: '/wt', model: 'small-model', purpose: 'commit message' }));
    // A short reply, with the project's instruction files unless left out.
    expect(generateText).toHaveBeenCalledWith('sys', 'user', expect.objectContaining({ brief: true }));
    expect(generateText).toHaveBeenCalledWith('sys', 'user', expect.not.objectContaining({ instructionFiles: false }));
  });

  it('leaves the instruction files out when the caller says so', async () => {
    const generateText = vi.fn(async () => 'reply');
    await generateBackgroundText(makeAdapter(generateText), 'sys', 'user', '/wt', { purpose: 'thread goal', instructionFiles: false });
    expect(generateText).toHaveBeenCalledWith('sys', 'user', expect.objectContaining({ brief: true, instructionFiles: false }));
  });

  it('aborts the request once the time limit passes', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const generateText = vi.fn((_s: string, _u: string, opts: { abortSignal: AbortSignal }) => {
      signal = opts.abortSignal;
      return new Promise<string>((_resolve, reject) => {
        opts.abortSignal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    });
    const pending = generateBackgroundText(makeAdapter(generateText), 's', 'u', '/wt', { purpose: 'p', timeoutMs: 1_000 });
    vi.advanceTimersByTime(1_000);
    await expect(pending).rejects.toThrow('aborted');
    expect(signal?.aborted).toBe(true);
  });

  it('waits as long as the source needs, when that is longer', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const generateText = async (_s: string, _u: string, opts: { abortSignal: AbortSignal }) => {
      signal = opts.abortSignal;
      return new Promise<string>(() => {});
    };
    void generateBackgroundText({ ...makeAdapter(generateText), textTimeoutMs: 5_000 }, 's', 'u', '/wt', { purpose: 'p', timeoutMs: 1_000 });
    vi.advanceTimersByTime(4_999);
    expect(signal?.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(signal?.aborted).toBe(true);
  });

  it('aborts the request when the caller\'s signal aborts', async () => {
    let signal: AbortSignal | undefined;
    const generateText = vi.fn((_s: string, _u: string, opts: { abortSignal: AbortSignal }) => {
      signal = opts.abortSignal;
      return new Promise<string>((_resolve, reject) => {
        opts.abortSignal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    });
    const caller = new AbortController();
    const pending = generateBackgroundText(makeAdapter(generateText), 's', 'u', '/wt', { purpose: 'p', signal: caller.signal });
    caller.abort();
    await expect(pending).rejects.toThrow('aborted');
    expect(signal?.aborted).toBe(true);
  });

  it('does not ask at all when the caller\'s signal already aborted', async () => {
    const generateText = vi.fn(async () => 'reply');
    const caller = new AbortController();
    caller.abort();
    await expect(generateBackgroundText(makeAdapter(generateText), 's', 'u', '/wt', { purpose: 'p', signal: caller.signal })).rejects.toThrow();
    expect(generateText).not.toHaveBeenCalled();
  });

  it('throws without asking an agent that cannot generate text', async () => {
    await expect(generateBackgroundText(makeAdapter(), 's', 'u', '/wt', { purpose: 'p' })).rejects.toThrow('does not support text generation');
  });
});

describe('unwrapFence', () => {
  it('returns the body of a fenced reply, and anything else as it is', () => {
    expect(unwrapFence('```\nfeat: x\n```')).toBe('feat: x');
    expect(unwrapFence('```text\nfeat: x\n\nBody\n```')).toBe('feat: x\n\nBody');
    expect(unwrapFence('feat: `x`')).toBe('feat: `x`');
  });
});

describe('isChatter', () => {
  it.each([
    "I'm sorry, but I can't help with that request.",
    'I’m unable to see the diff.',
    'I cannot do that',
    "I'd be happy to help! What is the task about?",
    'Sorry, I need more to go on.',
    'Unfortunately the diff is empty.',
    'Could you tell me what the task is about?',
    'Please provide the staged changes.',
    'There are no changes to describe.',
  ])('is what a model says instead of an answer: %s', (reply) => {
    expect(isChatter(reply)).toBe(true);
  });

  it.each([
    'Sorry page: say what went wrong',
    'Add CSV export to the reports page',
    "Don't save old turns again",
    'I18n: load the texts once',
    "Can't open a thread twice any more",
  ])('is not an answer that starts a little like it: %s', (reply) => {
    expect(isChatter(reply)).toBe(false);
  });
});
