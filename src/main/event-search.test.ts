import { describe, it, expect, vi } from 'vitest';
import { searchEvents, searchableEventText, eventKind, findEventIndexByUuid, extractSessionPreview, firstUserPrompt, EventSearchIndex, SearchIndexCache, togetherFirst } from './event-search.js';
import type { AgentEvent } from '../shared/types.js';

describe('searchableEventText', () => {
  it('extracts content-bearing text per event kind', () => {
    expect(searchableEventText({ type: 'user_message', text: 'fix the parser' })).toContain('fix the parser');
    expect(searchableEventText({ type: 'assistant_text', text: 'done', uuid: '' })).toContain('done');
    expect(searchableEventText({ type: 'thinking', thinking: 'let me reason', uuid: '' })).toContain('let me reason');
    expect(searchableEventText({ type: 'tool_result', toolUseId: 't', content: 'file1.ts' })).toContain('file1.ts');
    expect(searchableEventText({ type: 'result', subtype: 'success', isError: false, result: 'all done' })).toContain('all done');
  });

  it('includes tool name and input args for tool_use', () => {
    const text = searchableEventText({
      type: 'assistant_tool_use', toolName: 'Edit', toolUseId: 't', uuid: '',
      toolInput: { file_path: '/src/widget.ts', old_string: 'a', new_string: 'b' },
    });
    expect(text).toContain('Edit');
    expect(text).toContain('/src/widget.ts');
  });

  it('leaves out a subagent\'s events, which the thread shows in its own panel', () => {
    expect(searchableEventText({ type: 'assistant_text', text: 'report', uuid: '', parentToolUseId: 'tu1' })).toBe('');
    expect(searchableEventText({ type: 'tool_result', toolUseId: 't', content: 'match', parentToolUseId: 'tu1' })).toBe('');
  });

  it("finds the files a turn made by their paths", () => {
    expect(searchableEventText({
      type: 'files_made',
      files: [{ path: 'shots/home.png', kind: 'image', size: 70 }, { path: 'report.pdf', kind: 'pdf', size: 9 }],
    })).toBe('shots/home.png report.pdf');
  });

  it('reads what a call shows from its view, when the agent sent no input', () => {
    const base = { type: 'assistant_tool_use', toolUseId: 't', uuid: '' } as const;
    const edit = searchableEventText({ ...base, toolName: 'edit', toolInput: undefined, toolView: { kind: 'edit', path: 'src/widget.ts', edits: [{ oldText: 'const old = 1', newText: 'const fresh = 1' }] } });
    for (const part of ['src/widget.ts', 'const old = 1', 'const fresh = 1']) expect(edit).toContain(part);
    expect(searchableEventText({ ...base, toolName: 'other', toolInput: {}, toolView: { kind: 'other', summary: 'Look up the weather' } })).toBe('other Look up the weather');
    expect(searchableEventText({ type: 'tool_update', toolUseId: 't', toolView: { kind: 'shell', command: 'npm test' } })).toBe('npm test');
    expect(searchableEventText({ type: 'permission_request', toolName: 'execute', toolInput: null, toolUseId: 't', requestId: 'r', toolView: { kind: 'shell', command: 'npm publish' } })).toContain('npm publish');
    // Said once when the input has it.
    expect(searchableEventText({ ...base, toolName: 'execute', toolInput: { command: 'npm test' }, toolView: { kind: 'shell', command: 'npm test' } })).toBe('execute npm test');
  });

  it("includes a question's options", () => {
    const questions = [{ question: 'Which database?', header: 'DB', options: [{ label: 'Postgres', description: 'One more service' }, { label: 'SQLite' }] }];
    const ask = { type: 'assistant_tool_use', toolName: 'AskUserQuestion', toolUseId: 't', uuid: '' } as const;
    for (const event of [{ ...ask, toolInput: { questions } }, { ...ask, toolInput: undefined, toolView: { kind: 'question' as const, questions } }]) {
      const text = searchableEventText(event);
      for (const part of ['Which database?', 'Postgres', 'One more service', 'SQLite']) expect(text).toContain(part);
    }
  });

  it('includes plan text for permission requests', () => {
    const text = searchableEventText({
      type: 'permission_request', toolName: 'Bash', toolUseId: 't', requestId: 'r',
      toolInput: { command: 'rm -rf node_modules' }, planText: 'delete the cache',
    });
    expect(text).toContain('rm -rf node_modules');
    expect(text).toContain('delete the cache');
  });

  it('returns empty string for transient/noise events', () => {
    expect(searchableEventText({ type: 'partial_text', text: 'streaming' })).toBe('');
    expect(searchableEventText({ type: 'activity', activity: 'thinking' })).toBe('');
    expect(searchableEventText({ type: 'usage', inputTokens: 1, outputTokens: 2 })).toBe('');
    expect(searchableEventText({ type: 'tool_progress', toolName: 'Bash', toolUseId: 't', elapsedSeconds: 1 })).toBe('');
  });
});

describe('eventKind', () => {
  it('labels events for display', () => {
    expect(eventKind({ type: 'user_message', text: 'x' })).toBe('user');
    expect(eventKind({ type: 'assistant_text', text: 'x', uuid: '' })).toBe('assistant');
    expect(eventKind({ type: 'thinking', thinking: 'x', uuid: '' })).toBe('thinking');
    expect(eventKind({ type: 'assistant_tool_use', toolName: 'Edit', toolInput: {}, toolUseId: 't', uuid: '' })).toBe('tool');
    expect(eventKind({ type: 'tool_result', toolUseId: 't', content: 'x' })).toBe('tool');
    expect(eventKind({ type: 'permission_request', toolName: 'Bash', toolInput: {}, toolUseId: 't', requestId: 'r' })).toBe('permission');
    expect(eventKind({ type: 'result', subtype: 'success', isError: false })).toBe('result');
    expect(eventKind({ type: 'status', message: 'x' })).toBe('system');
  });
});

describe('searchEvents', () => {
  const events: AgentEvent[] = [
    { type: 'user_message', text: 'investigate the parser bug' },
    { type: 'partial_text', text: 'parser streaming noise' }, // transient — never matched
    { type: 'thinking', thinking: 'the parser is recursive', uuid: '' },
    { type: 'assistant_tool_use', toolName: 'Edit', toolUseId: 't1', uuid: '', toolInput: { file_path: '/src/parser.ts' } },
    { type: 'assistant_text', text: 'unrelated answer', uuid: '' },
  ];

  it('returns empty for a blank query', () => {
    expect(searchEvents(events, '')).toEqual([]);
    expect(searchEvents(events, '   ')).toEqual([]);
  });

  it('is case-insensitive and matches across event kinds, skipping transient', () => {
    const hits = searchEvents(events, 'PARSER');
    // newest-first: tool_use(3), thinking(2), user(0); partial_text(1) skipped
    expect(hits.map((h) => h.eventIndex)).toEqual([3, 2, 0]);
  });

  it('reports the absolute event index and kind', () => {
    const hits = searchEvents(events, 'parser.ts');
    expect(hits).toHaveLength(1);
    expect(hits[0].eventIndex).toBe(3);
    expect(hits[0].kind).toBe('tool');
  });

  it('produces a snippet containing the match', () => {
    const hits = searchEvents(events, 'recursive');
    expect(hits[0].snippet).toContain('recursive');
  });

  it('truncates long text with an ellipsis around the match', () => {
    const long = 'x'.repeat(200) + ' NEEDLE ' + 'y'.repeat(200);
    const hits = searchEvents([{ type: 'user_message', text: long }], 'needle');
    expect(hits[0].snippet).toContain('NEEDLE');
    expect(hits[0].snippet.length).toBeLessThan(120);
    expect(hits[0].snippet.startsWith('…')).toBe(true);
    expect(hits[0].snippet.endsWith('…')).toBe(true);
  });

  it('caps results at the limit, keeping the most recent matches', () => {
    const many: AgentEvent[] = Array.from({ length: 10 }, (_, i) => ({ type: 'user_message', text: `match ${i}` }));
    const hits = searchEvents(many, 'match', 3);
    expect(hits).toHaveLength(3);
    // newest-first → indices 9, 8, 7
    expect(hits.map((h) => h.eventIndex)).toEqual([9, 8, 7]);
  });

  it('matches across line breaks and whitespace runs, in text and query', () => {
    const multiline: AgentEvent[] = [{ type: 'assistant_text', text: 'fixed the\n\n   parser bug', uuid: '' }];
    expect(searchEvents(multiline, 'the parser')[0]?.snippet).toBe('fixed the parser bug');
    expect(searchEvents(multiline, 'the   parser')).toHaveLength(1);
  });

  describe('in formatted text', () => {
    const reply = 'Run `npm test` first, then **read** the [docs page](https://x.example/docs).\n\n- fix *the* parser';
    const events: AgentEvent[] = [{ type: 'user_message', text: 'Use `foo` **only** here' }, { type: 'assistant_text', text: reply, uuid: 'u' }];

    it('finds the words as the thread shows them, with a snippet that has them', () => {
      for (const query of ['Run npm test first', 'then read the docs page.', 'fix the parser']) {
        const hits = searchEvents(events, query);
        expect(hits.map((h) => h.eventIndex)).toEqual([1]);
        expect(hits[0].snippet).toContain(query);
      }
      expect(searchEvents(events, 'use foo only here').map((h) => h.eventIndex)).toEqual([0]);
    });

    it('finds words between underscores, and names with an escaped one', () => {
      const events = ['This is a _very_ **important** thing', 'Rename foo\\_bar in `a\\_b`', 'Run __init__ and snake_case_name']
        .map((text, i): AgentEvent => ({ type: 'assistant_text', text, uuid: `a${i}` }));
      expect(searchEvents(events, 'a very important')[0]?.snippet).toBe('This is a very important thing');
      expect(searchEvents(events, 'foo_bar')).toHaveLength(1);
      for (const query of ['_very_', 'a\\_b', '__init__', 'snake_case_name']) expect(searchEvents(events, query)).toHaveLength(1);
      expect(searchEvents(events, 'a_b')).toHaveLength(0);
    });

    it('still finds the Markdown itself, and nothing twice', () => {
      for (const query of ['Run `npm test` first', '**read**', '](https://x.example/docs)', 'parser', 'npm']) {
        expect(searchEvents(events, query)).toHaveLength(1);
      }
    });

    it('takes words found so for the query as typed, in a words search', () => {
      expect(searchEvents(events, 'run npm test first', 10, { mode: 'words' })[0].wordsApart).toBeUndefined();
    });

    it('finds the words of a plan', () => {
      const plan: AgentEvent = { type: 'permission_request', toolName: 'ExitPlanMode', toolInput: {}, toolUseId: 't', requestId: 'r', planText: '1. Move `a.ts` to **src**' };
      expect(searchEvents([plan], 'move a.ts to src')).toHaveLength(1);
    });

    it('leaves output and code as written', () => {
      expect(searchEvents([{ type: 'tool_result', toolUseId: 't', content: 'a `b` c' }], 'a b c')).toEqual([]);
      expect(searchEvents([{ type: 'assistant_text', text: 'In `src/**/*.ts` and\n```\na `b` c\n```', uuid: '' }], 'a b c')).toEqual([]);
    });

    it('finds the words after a code block with a very long line', () => {
      const text = `See:\n\`\`\`json\n${'x'.repeat(5000)}\n\`\`\`\nThen run \`npm test\` first`;
      expect(searchEvents([{ type: 'assistant_text', text, uuid: '' }], 'run npm test first')).toHaveLength(1);
    });

    it('stays fast on a long line that makes the emphasis rules backtrack', () => {
      const index = new EventSearchIndex();
      const start = performance.now();
      index.append(['call(**kwargs) '.repeat(16_000), '~~x '.repeat(64_000)].map((text) => ({ type: 'assistant_text', text, uuid: '' })));
      expect(performance.now() - start).toBeLessThan(100);
    });
  });

  it('takes no account of accents or the kind of quote mark', () => {
    const events: AgentEvent[] = ['the café terrace', 'the cafe\u0301 terrace', 'it\u2019s done'].map((text, i) => ({ type: 'assistant_text', text, uuid: `a${i}` }));
    for (const query of ['cafe terrace', 'CAFÉ TERRACE', 'cafe\u0301 terrace']) {
      expect(searchEvents(events, query).map((h) => h.eventIndex)).toEqual([1, 0]);
      expect(searchEvents(events, query.split(' ').toReversed().join(' '), 10, { mode: 'words' })).toHaveLength(2);
    }
    expect(searchEvents(events, "it's done")[0]?.snippet).toBe('it\u2019s done');
  });

  it('finds İ and accents that compose with no letter, typed or left out', () => {
    const events: AgentEvent[] = ['Go to İstanbul', 'ọ́bẹ̀ tútù', 'бе́лый'].map((text, i) => ({ type: 'assistant_text', text, uuid: `a${i}` }));
    for (const [query, index] of [['İstanbul', 0], ['istanbul', 0], ['ọ́bẹ̀', 1], ['obe tutu', 1], ['бе́лый', 2], ['белый', 2]] as const) {
      expect(searchEvents(events, query).map((h) => h.eventIndex)).toEqual([index]);
    }
  });

  it('treats regex characters in the query literally', () => {
    const code: AgentEvent[] = [{ type: 'tool_result', toolUseId: 't', content: 'call foo(bar) in a.ts' }];
    expect(searchEvents(code, 'foo(bar)')).toHaveLength(1);
    expect(searchEvents(code, 'a.ts')).toHaveLength(1);
    expect(searchEvents(code, 'a*ts')).toHaveLength(0);
  });
});

describe('searchEvents in words mode', () => {
  const words = { mode: 'words' } as const;
  const msg = (text: string): AgentEvent => ({ type: 'assistant_text', text, uuid: '' });

  it('finds the words in any order, where the phrase search does not', () => {
    const events = [msg('the bug in the login form')];
    expect(searchEvents(events, 'login bug', 10)).toEqual([]);
    expect(searchEvents(events, 'login bug', 10, words)).toEqual([
      { eventIndex: 0, kind: 'assistant', snippet: 'the bug in the login form', wordsApart: true },
    ]);
  });

  it('needs every word in the same event', () => {
    expect(searchEvents([msg('the login form'), msg('a bug')], 'login bug', 10, words)).toEqual([]);
  });

  it('ranks events holding the query as typed first, even older ones', () => {
    const events = [msg('a login bug'), msg('bug in login'), msg('login bug again'), msg('bug, then login')];
    const hits = searchEvents(events, 'login bug', 10, words);
    expect(hits.map((h) => [h.eventIndex, !!h.wordsApart])).toEqual([[2, false], [0, false], [3, true], [1, true]]);
    // The limit keeps the ones holding the phrase, though newer ones hold the words.
    expect(searchEvents(events, 'login bug', 2, words).map((h) => h.eventIndex)).toEqual([2, 0]);
  });

  it('marks nothing apart for a one-word query, as phrase search', () => {
    const events = [msg('parser'), msg('the parser again')];
    expect(searchEvents(events, 'parser', 10, words)).toEqual(searchEvents(events, 'parser', 10));
  });

  it('shows the words together in the snippet when they are close', () => {
    const text = 'a'.repeat(100) + ' fixed the login form, the bug was in validation ' + 'b'.repeat(100);
    const [hit] = searchEvents([msg(text)], 'bug login', 10, words);
    expect(hit.snippet).toContain('login');
    expect(hit.snippet).toContain('bug');
    expect(hit.snippet.startsWith('…')).toBe(true);
    expect(hit.snippet.endsWith('…')).toBe(true);
  });

  it('keeps less text before words spread wide, so the last one shows on a short line', () => {
    const text = 'x'.repeat(100) + ' fixed the login form validation and the error handling, the bug was there ' + 'y'.repeat(100);
    const [hit] = searchEvents([msg(text)], 'login bug', 10, words);
    expect(hit.snippet.indexOf('bug')).toBeLessThan(70);
    // A phrase hit keeps the full lead, as the in-thread search shows it.
    const [phrase] = searchEvents([msg(text)], 'login form', 10, words);
    expect(phrase.snippet.indexOf('login')).toBe(41);
  });

  it('centres a snippet on the longest word when they are far apart', () => {
    const text = 'the ' + 'x '.repeat(200) + 'websocket reconnect';
    const [hit] = searchEvents([msg(text)], 'the websocket', 10, words);
    expect(hit.snippet).toContain('websocket');
    expect(hit.snippet).not.toContain('the');
  });
});

describe('togetherFirst', () => {
  it('puts hits holding the query as typed first, keeping the order within each', () => {
    const hit = (eventIndex: number, wordsApart?: boolean) => ({ eventIndex, kind: 'user', snippet: '', ...(wordsApart ? { wordsApart } : {}) });
    expect(togetherFirst([hit(5, true), hit(4), hit(3, true), hit(2)]).map((h) => h.eventIndex)).toEqual([4, 2, 5, 3]);
  });
});

describe('EventSearchIndex', () => {
  const events: AgentEvent[] = [
    { type: 'user_message', text: 'investigate the parser bug' },
    { type: 'partial_text', text: 'parser streaming noise' },
    { type: 'thinking', thinking: 'the Parser is\n\trecursive', uuid: '' },
    { type: 'assistant_tool_use', toolName: 'Edit', toolUseId: 't1', uuid: '', toolInput: { file_path: '/src/parser.ts' } },
    { type: 'assistant_text', text: 'unrelated answer', uuid: '' },
    { type: 'tool_result', toolUseId: 't1', content: 'x'.repeat(200) + ' PARSER ' + 'y'.repeat(200) },
  ];

  it('returns the same hits as searchEvents', () => {
    const index = new EventSearchIndex();
    index.append(events);
    for (const q of ['parser', 'PARSER', 'is recursive', 'parser.ts', 'answer', 'nothing', '', 'x', 'bug parser', 'recursive parser x']) {
      for (const limit of [1, 2, 100]) {
        for (const mode of ['phrase', 'words'] as const) {
          expect(index.search(q, limit, { mode })).toEqual(searchEvents(events, q, limit, { mode }));
        }
      }
    }
  });

  describe("a turn's result", () => {
    const ask: AgentEvent = { type: 'user_message', text: 'fix it' };
    const reply = (text: string, over = {}): AgentEvent => ({ type: 'assistant_text', text, uuid: 'a', ...over });
    const end = (over = {}): AgentEvent => ({ type: 'result', subtype: 'success', isError: false, result: 'Fixed the parser.', ...over });
    /** Hits for "parser", oldest first: the same from both searches, however the index grew. */
    const found = (events: AgentEvent[]) => {
      const index = new EventSearchIndex();
      for (let n = 1; n <= events.length; n++) index.append(events.slice(0, n));
      const hits = index.search('parser');
      expect(searchEvents(events, 'parser')).toEqual(hits);
      return hits.map((h) => h.eventIndex).reverse();
    };

    it('is not found again when it is the reply before it', () => {
      expect(found([ask, reply('Fixed the parser.\n'), end()])).toEqual([1]);
      expect(found([ask, reply('Fixed the parser.'), { type: 'status', message: 'Saved' }, reply('sub', { parentToolUseId: 't' }), end()])).toEqual([1]);
    });

    it('is found when it says something else, or has no reply before it', () => {
      expect(found([ask, reply('The parser works.'), end()])).toEqual([1, 2]);
      expect(found([ask, end()])).toEqual([1]);
      expect(found([ask, reply('Fixed the parser.'), end(), ask, end()])).toEqual([1, 4]);
      expect(found([ask, reply('Fixed the parser.', { parentToolUseId: 't' }), end()])).toEqual([2]);
    });

    it('is found when the turn ended with an error', () => {
      expect(found([ask, reply('Fixed the parser.'), end({ isError: true })])).toEqual([1, 2]);
      expect(found([ask, reply('Done.'), end({ result: 'Done.', errors: ['parser crashed'] })])).toEqual([2]);
    });
  });

  it('finds a call by what the agent filled in later, once', () => {
    const events: AgentEvent[] = [
      { type: 'assistant_tool_use', toolName: 'execute', toolInput: {}, toolUseId: 't1', uuid: 'c1' },
      { type: 'assistant_tool_use', toolName: 'execute', toolInput: {}, toolUseId: 't2', uuid: 'c2' },
      { type: 'tool_update', toolUseId: 't1', toolName: 'bash', toolInput: { command: 'npm run migrate' } },
      { type: 'tool_update', toolUseId: 't2', toolInput: { command: 'npm run migrate' } },
      { type: 'tool_update', toolUseId: 't1', toolName: 'bash', toolInput: { command: 'npm run migrate' } },
      { type: 'tool_update', toolUseId: 't2', toolView: { kind: 'shell' } },
    ];
    const index = new EventSearchIndex();
    for (let n = 1; n <= events.length; n++) index.append(events.slice(0, n));

    const hits = index.search('migrate');
    expect(hits.map((h) => [h.eventIndex, h.kind])).toEqual([[3, 'tool'], [2, 'tool']]);
    expect(searchEvents(events, 'migrate')).toEqual(hits);
  });

  describe('a call whose input changes', () => {
    const plan = (id: string, ...entries: string[]): AgentEvent => ({ type: 'tool_update', toolUseId: id, toolInput: { entries } });
    const start = (id: string): AgentEvent => ({ type: 'assistant_tool_use', toolName: 'plan', toolInput: {}, toolUseId: id, uuid: id });
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'the parser is broken' },
      start('p'),
      plan('p', 'fix the parser: pending', 'old step'),
      plan('p', 'fix the parser: working'),
      plan('p', 'fix the parser: done', 'new step'),
      { type: 'tool_result', toolUseId: 'p', content: 'parser done' },
    ];
    const found = (query: string, of = events, limit = 100) =>
      searchEvents(of, query, limit, { mode: 'words' }).map((h) => (h.wordsApart ? [h.eventIndex, 'apart'] : h.eventIndex));

    it('is found once, in its newest version, and its result by itself', () => {
      expect(found('parser')).toEqual([5, 4, 0]);
      expect(found('parser', events, 3)).toEqual([5, 4, 0]);
    });

    it('is found by what only one version says', () => {
      expect(found('old step')).toEqual([2]);
      expect(found('working')).toEqual([3]);
      expect(found('new step')).toEqual([4]);
    });

    it('is found by the version holding the words as typed, over a newer one holding them apart', () => {
      const versions = [start('p'), plan('p', 'run the tests'), plan('p', 'tests: run')];
      expect(found('run the tests', versions)).toEqual([1]);
      expect(found('run tests', versions)).toEqual([[2, 'apart']]);
    });

    it('is another call when the agent uses its id again', () => {
      expect(found('parser', [start('p'), plan('p', 'the parser'), start('p'), plan('p', 'the parser')])).toEqual([3, 1]);
    });
  });

  it('indexes only events appended since the last call, keeping absolute indices', () => {
    const index = new EventSearchIndex();
    index.append(events.slice(0, 2));
    expect(index.indexedCount).toBe(2);
    const grown = [...events.slice(0, 2), { type: 'user_message', text: 'parser again' } as AgentEvent];
    index.append(grown);
    expect(index.indexedCount).toBe(3);
    expect(index.search('parser').map((h) => h.eventIndex)).toEqual([2, 0]);
  });
});

describe('SearchIndexCache', () => {
  const history = (text: string): AgentEvent[] => [{ type: 'user_message', text }];

  it('builds a snapshot once per version', () => {
    const cache = new SearchIndexCache(1000);
    const load = vi.fn(() => history('parser'));
    cache.beginPass();
    cache.snapshot('a', 'v1', load);
    cache.snapshot('a', 'v1', load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.snapshot('a', 'v2', load)?.search('parser')).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('caches nothing when a snapshot cannot be read', () => {
    const cache = new SearchIndexCache(1000);
    expect(cache.snapshot('a', 'v1', () => null)).toBeNull();
    const load = vi.fn(() => history('parser'));
    expect(cache.snapshot('a', 'v1', load)?.search('parser')).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('extends a live index in place and rebuilds when the array is replaced', () => {
    const cache = new SearchIndexCache(1000);
    const events = history('first parser');
    const index = cache.live('a', events);
    events.push({ type: 'user_message', text: 'second parser' });
    expect(cache.live('a', events)).toBe(index);
    expect(index.search('parser').map((h) => h.eventIndex)).toEqual([1, 0]);

    const rewound = events.slice(0, 1);
    const rebuilt = cache.live('a', rewound);
    expect(rebuilt).not.toBe(index);
    expect(rebuilt.search('parser').map((h) => h.eventIndex)).toEqual([0]);
  });

  it('keeps what fits when a pass sweeps more than the budget', () => {
    // Each history is 10 chars; the budget fits two of three. Plain LRU would
    // evict on every lookup of a repeated sweep; this rebuilds only the overflow.
    const cache = new SearchIndexCache(25);
    const loads = { a: 0, b: 0, c: 0 };
    const sweep = () => {
      cache.beginPass();
      for (const id of ['a', 'b', 'c'] as const) {
        cache.snapshot(id, 'v1', () => { loads[id]++; return history(`${id}-parser-1`); });
      }
    };
    sweep();
    sweep();
    sweep();
    expect(loads).toEqual({ a: 1, b: 1, c: 3 });
    expect(cache.size).toBeLessThanOrEqual(25);
  });

  it('evicts entries from earlier passes to make room', () => {
    const cache = new SearchIndexCache(25);
    const load = (id: string) => () => history(`${id}-parser-1`);
    cache.beginPass();
    cache.snapshot('a', 'v1', load('a'));
    cache.snapshot('b', 'v1', load('b'));
    cache.beginPass();
    cache.snapshot('c', 'v1', load('c'));
    expect(cache.size).toBe(20);
    // 'a' was the least recently used, so it went; 'b' is still cached.
    const reload = vi.fn(load('b'));
    cache.snapshot('b', 'v1', reload);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('findEventIndexByUuid', () => {
  const events: AgentEvent[] = [
    { type: 'user_message', text: 'hi' }, // 0 — no uuid
    { type: 'assistant_text', text: 'a', uuid: 'u1' }, // 1
    { type: 'assistant_tool_use', toolName: 'Edit', toolUseId: 't', uuid: 'u2', toolInput: {} }, // 2
    { type: 'assistant_text', text: 'b', uuid: '' }, // 3 — empty uuid
  ];

  it('returns the index of the event with the matching uuid', () => {
    expect(findEventIndexByUuid(events, 'u1')).toBe(1);
    expect(findEventIndexByUuid(events, 'u2')).toBe(2);
  });

  it('returns -1 when no event has the uuid', () => {
    expect(findEventIndexByUuid(events, 'nope')).toBe(-1);
  });

  it('never matches an empty/blank uuid', () => {
    expect(findEventIndexByUuid(events, '')).toBe(-1);
  });

  it('returns the first occurrence when a uuid spans multiple events', () => {
    const dup: AgentEvent[] = [
      { type: 'assistant_text', text: 'x', uuid: 'dup' },
      { type: 'assistant_tool_use', toolName: 'E', toolUseId: 't', uuid: 'dup', toolInput: {} },
    ];
    expect(findEventIndexByUuid(dup, 'dup')).toBe(0);
  });
});

describe('extractSessionPreview', () => {
  it('lists attached images with the prompt, as the thread labels it', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'fix it', images: [{ file: `${'a'.repeat(32)}.png`, name: 'shot.png' }] },
    ];
    expect(extractSessionPreview(events).firstPrompt).toBe('[shot.png] fix it');
    expect(searchableEventText(events[0])).toBe('[shot.png] fix it');
  });

  it('returns the first real user prompt and the latest text', () => {
    const events: AgentEvent[] = [
      { type: 'status', message: 'creating worktree' },
      { type: 'user_message', text: '/clear' }, // slash command — skipped
      { type: 'user_message', text: 'refactor   the\n\nsidebar layout' },
      { type: 'assistant_text', text: 'Working on it', uuid: '' },
      { type: 'user_message', text: 'also add tests' },
      { type: 'assistant_text', text: 'Done — added tests for the sidebar', uuid: '' },
    ];
    const preview = extractSessionPreview(events);
    expect(preview.firstPrompt).toBe('refactor the sidebar layout');
    expect(preview.lastText).toBe('Done — added tests for the sidebar');
  });

  it('previews the main agent\'s reply, not a subagent\'s', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'find the cause' },
      { type: 'assistant_text', text: 'The cause is the cron job', uuid: '' },
      { type: 'assistant_text', text: 'I sent the report to your caller', uuid: '', parentToolUseId: 'tu1' },
    ];
    expect(extractSessionPreview(events).lastText).toBe('The cause is the cron job');
  });

  it("says when the last turn failed, and not when a later one ran", () => {
    const failed: AgentEvent[] = [
      { type: 'user_message', text: 'Run the tests' },
      { type: 'assistant_text', text: 'Running them', uuid: '' },
      { type: 'result', subtype: 'error_during_execution', isError: true, errors: ['529 Overloaded'] },
      { type: 'process_exit' },
    ];
    expect(extractSessionPreview(failed).failed).toBe(true);
    expect(extractSessionPreview([...failed, { type: 'user_message', text: 'Again' }]).failed).toBeUndefined();
  });

  it('falls back to the latest user message when the assistant has not replied', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'first prompt' },
      { type: 'assistant_tool_use', toolName: 'Edit', toolUseId: 't', uuid: '', toolInput: {} },
    ];
    const preview = extractSessionPreview(events);
    expect(preview.firstPrompt).toBe('first prompt');
    expect(preview.lastText).toBe('first prompt');
  });

  it('shows messages as plain text, without markdown syntax', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: '## Plan\n\n- fix **the** parser' },
      { type: 'assistant_text', text: '## Investigation summary\n\n| Test | Rate |\n| --- | --- |\n| e2e | 18% |', uuid: '' },
    ];
    expect(extractSessionPreview(events)).toEqual({ firstPrompt: 'Plan fix the parser', lastText: 'Investigation summary Test · Rate e2e · 18%' });
  });

  it('skips a message that is only markdown syntax', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: '---' },
      { type: 'user_message', text: 'real prompt' },
      { type: 'assistant_text', text: 'real answer', uuid: '' },
      { type: 'assistant_text', text: '|---|---|', uuid: '' },
    ];
    expect(extractSessionPreview(events)).toEqual({ firstPrompt: 'real prompt', lastText: 'real answer' });
  });

  it('uses tool_use_summary text when it is the latest', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'do the thing' },
      { type: 'tool_use_summary', summary: 'Edited 3 files', toolUseIds: [] },
    ];
    expect(extractSessionPreview(events).lastText).toBe('Edited 3 files');
  });

  it('returns empty strings for a history with no text events', () => {
    const events: AgentEvent[] = [
      { type: 'status', message: 'installing' },
      { type: 'user_message', text: '/compact' },
    ];
    expect(extractSessionPreview(events)).toEqual({ firstPrompt: '', lastText: '' });
  });

  it('truncates long prompts with an ellipsis', () => {
    const long = 'a'.repeat(300);
    const preview = extractSessionPreview([{ type: 'user_message', text: long }]);
    expect(preview.firstPrompt.length).toBeLessThanOrEqual(161);
    expect(preview.firstPrompt.endsWith('…')).toBe(true);
  });

  it('shows user messages as the chat does, not attached file content', () => {
    const events: AgentEvent[] = [
      { type: 'user_message', text: '<file path="a.ts">\nconst secret = 1;\n</file>\n\nexplain @a.ts' },
      { type: 'assistant_text', text: 'It declares a constant', uuid: '' },
      { type: 'user_message', text: '<file path="notes.md">\nlong notes\n</file>\n\nfollow these' },
    ];
    expect(extractSessionPreview(events)).toEqual({ firstPrompt: 'explain @a.ts', lastText: '[notes.md] follow these' });
  });
});

describe('searchableEventText for user messages', () => {
  it('indexes the displayed text, not attached file content', () => {
    const event: AgentEvent = { type: 'user_message', text: '<file path="a.ts">\nconst secret = 1;\n</file>\n\nfix it' };
    expect(searchableEventText(event)).toBe('[a.ts] fix it');
    expect(searchEvents([event], 'secret')).toEqual([]);
  });
});

describe('firstUserPrompt', () => {
  it('returns the first real prompt as sent, file blocks included', () => {
    const sent = '<file path="a.ts">\nx\n</file>\n\nexplain @a.ts';
    expect(firstUserPrompt([{ type: 'user_message', text: '/clear' }, { type: 'user_message', text: `  ${sent}  ` }])).toBe(sent);
  });

  it('takes one that starts with a path, as the preview does', () => {
    const events: AgentEvent[] = [{ type: 'user_message', text: '/api/users returns 500' }, { type: 'user_message', text: 'and now?' }];
    expect(firstUserPrompt(events)).toBe('/api/users returns 500');
    expect(extractSessionPreview(events).firstPrompt).toBe('/api/users returns 500');
  });

  it('returns null when there is no real prompt', () => {
    expect(firstUserPrompt([{ type: 'user_message', text: '<file path="a.ts">\nx\n</file>\n\n' }])).toBeNull();
    expect(firstUserPrompt([])).toBeNull();
  });
});
