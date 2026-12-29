import { describe, it, expect } from 'vitest';
import { activityMenuEntries, readActivityTarget, wholeMessageTarget } from './activity-menu.js';
import type { ChatMessage } from '../stores/messages.svelte.js';

const labels = (entries: ReturnType<typeof activityMenuEntries>) => entries.map((e) => e.label);
const range = document.createRange();

function toolCall(toolName: string, toolInput: unknown, result?: string): ChatMessage {
  return { kind: 'tool_call', id: 't', toolName, toolInput, toolUseId: 'u', uuid: '', pending: false, result };
}

describe('activityMenuEntries', () => {
  it('is empty when nothing under the pointer has an action', () => {
    expect(activityMenuEntries({})).toEqual([]);
    expect(activityMenuEntries({ message: { kind: 'result', id: 'r' } as ChatMessage })).toEqual([]);
  });

  it('lists the selection first, then the element, then the row, with a divider between groups', () => {
    const entries = activityMenuEntries({
      selection: { text: 'picked', msgId: 'm1', links: [], range },
      code: 'const a = 1;',
      message: { kind: 'user', id: 'm1', text: 'prompt', uuid: 'uuid-1' },
    });
    expect(labels(entries)).toEqual([
      'Copy', 'Bookmark selection', 'Copy to prompt', 'Comment on selection',
      'Copy code',
      'Copy message', 'Rewind to this message',
    ]);
    expect(entries.filter((e) => e.separator).map((e) => e.label)).toEqual(['Copy code', 'Copy message']);
    expect(entries[1].action).toEqual({ kind: 'bookmark', text: 'picked', msgId: 'm1', links: [], range });
    expect(entries[3].action).toEqual({ kind: 'comment', text: 'picked', msgId: 'm1', links: [], range });
    expect(entries[6].action).toEqual({ kind: 'rewind', uuid: 'uuid-1' });
  });

  it('offers no comment on a selection outside a message of the thread', () => {
    const entries = activityMenuEntries({ selection: { text: 'picked', msgId: null, links: [], range } });
    expect(labels(entries)).toEqual(['Copy', 'Bookmark selection', 'Copy to prompt']);
  });

  it("puts a selection's links in what Copy and Copy to prompt give", () => {
    const links = [
      { kind: 'web' as const, href: 'https://x.dev/docs', text: 'the docs', shown: 'the docs' },
      { kind: 'file' as const, href: 'src/app.ts', text: 'app', shown: 'app' },
    ];
    const entries = activityMenuEntries({ selection: { text: 'See the docs and app', msgId: null, links, range } });
    expect(entries[0].action).toEqual({
      kind: 'copy-rich',
      text: 'See the docs and app',
      html: 'See <a href="https://x.dev/docs">the docs</a> and app',
    });
    expect(entries[2].action).toEqual({ kind: 'to-prompt', text: 'See [the docs](https://x.dev/docs) and [app](src/app.ts)' });
  });

  it('copies a selection with only file links as plain text', () => {
    const links = [{ kind: 'file' as const, href: 'src/app.ts', text: 'app', shown: 'app' }];
    expect(activityMenuEntries({ selection: { text: 'open app', msgId: null, links, range } })[0].action)
      .toEqual({ kind: 'copy', text: 'open app' });
  });

  it('copies a table as tab-separated text plus HTML, or as Markdown', () => {
    const entries = activityMenuEntries({ table: { markdown: '| a | b |', tsv: 'a\tb', html: '<table></table>' } });
    expect(entries).toEqual([
      { label: 'Copy table', action: { kind: 'copy-rich', text: 'a\tb', html: '<table></table>' } },
      { label: 'Copy table as Markdown', action: { kind: 'copy', text: '| a | b |' } },
    ]);
  });

  it('copies a link under the pointer', () => {
    expect(activityMenuEntries({ link: 'https://example.com' })[0])
      .toEqual({ label: 'Copy link', action: { kind: 'copy', text: 'https://example.com' } });
  });

  it('only offers Rewind for a user message with a checkpoint', () => {
    expect(labels(activityMenuEntries({ message: { kind: 'user', id: 'u', text: 'hi' } }))).toEqual(['Copy message']);
    // Only an image: nothing to copy, but it can still be rewound to.
    const imageOnly = { kind: 'user' as const, id: 'u', text: '', uuid: 'u1', images: [{ name: 'shot.png', dataUrl: 'data:image/png;base64,AA' }] };
    expect(labels(activityMenuEntries({ message: imageOnly }))).toEqual(['Rewind to this message']);
  });

  it('offers no Rewind for a steer, which has no checkpoint', () => {
    const steer = { kind: 'user' as const, id: 's', text: 'use date-fns', uuid: 's1', steer: true };
    expect(labels(activityMenuEntries({ message: steer }))).toEqual(['Copy message']);
  });

  it('offers the Focus panel only for document-like replies', () => {
    const short: ChatMessage = { kind: 'text', id: 'a', text: 'Done.', uuid: '' };
    const doc: ChatMessage = { kind: 'text', id: 'b', text: '## One\n\ntext\n\n## Two\n\ntext\n\n## Three\n\ntext', uuid: '' };
    expect(labels(activityMenuEntries({ message: short }))).toEqual(['Copy message']);
    const entries = activityMenuEntries({ message: doc });
    expect(labels(entries)).toEqual(['Copy message', 'Read in the Focus panel']);
    expect(entries[1].action).toEqual({ kind: 'focus', content: doc.text });
  });

  it('copies thinking, system and error text', () => {
    expect(activityMenuEntries({ message: { kind: 'thinking', id: 't', thinking: 'hmm' } })[0])
      .toEqual({ label: 'Copy thinking', action: { kind: 'copy', text: 'hmm' } });
    expect(labels(activityMenuEntries({ message: { kind: 'error', id: 'e', text: 'boom' } }))).toEqual(['Copy message']);
  });

  describe('tool calls', () => {
    it('copies a command and its output', () => {
      const entries = activityMenuEntries({ message: toolCall('Bash', { command: 'npm test' }, 'ok') });
      expect(entries.map((e) => [e.label, e.action])).toEqual([
        ['Copy command', { kind: 'copy', text: 'npm test' }],
        ['Copy output', { kind: 'copy', text: 'ok' }],
      ]);
    });

    it('copies the path of file tools and the pattern of searches', () => {
      expect(labels(activityMenuEntries({ message: toolCall('Edit', { file_path: 'a.ts' }) }))).toEqual(['Copy path']);
      expect(labels(activityMenuEntries({ message: toolCall('Read', { file_path: 'a.ts' }, 'line') })))
        .toEqual(['Copy path', 'Copy output']);
      expect(activityMenuEntries({ message: toolCall('Grep', { pattern: 'foo' }) })[0].action)
        .toEqual({ kind: 'copy', text: 'foo' });
    });

    it('copies other tools\' input as JSON, and skips an empty one', () => {
      expect(activityMenuEntries({ message: toolCall('WebFetch', { url: 'https://x.dev' }) })[0].action)
        .toEqual({ kind: 'copy', text: '{\n  "url": "https://x.dev"\n}' });
      expect(activityMenuEntries({ message: toolCall('TodoWrite', {}) })).toEqual([]);
    });

    it('leaves out a copy whose text is missing', () => {
      expect(activityMenuEntries({ message: toolCall('Bash', {}) })).toEqual([]);
    });
  });
});

describe('readActivityTarget selection', () => {
  it("reads the selection's links, which its text leaves out, for a bookmark", () => {
    const container = document.createElement('div');
    container.innerHTML = '<div data-msg-id="m1">See <a href="https://example.com/docs">the docs</a></div>';
    document.body.appendChild(container);
    const range = document.createRange();
    range.selectNodeContents(container.querySelector('[data-msg-id]')!);
    window.getSelection()!.addRange(range);
    try {
      const target = readActivityTarget(container.querySelector('a')!, container, []);
      expect(target.selection).toMatchObject({
        text: 'See the docs',
        msgId: 'm1',
        links: [{ kind: 'web', href: 'https://example.com/docs', text: 'the docs', shown: 'the docs' }],
      });
      // A copy of the selection's range, which changes with the selection.
      expect(target.selection!.range).not.toBe(range);
      expect(target.selection!.range.toString()).toBe('See the docs');
      expect(activityMenuEntries(target).find((e) => e.label === 'Bookmark selection')?.action)
        .toEqual({ kind: 'bookmark', text: 'See the docs', msgId: 'm1', links: target.selection!.links, range: target.selection!.range });
    } finally {
      window.getSelection()!.removeAllRanges();
      container.remove();
    }
  });
});

describe('readActivityTarget links', () => {
  it("copies a worktree file link's path as written, not the # that stands in for it", () => {
    const container = document.createElement('div');
    container.innerHTML = '<a href="#" data-local-href="C:\\wt\\report.pdf">report</a> <a href="https://example.com">site</a>';
    const [local, web] = container.querySelectorAll('a');
    expect(readActivityTarget(local, container, []).link).toBe('C:\\wt\\report.pdf');
    expect(readActivityTarget(web, container, []).link).toBe('https://example.com');
  });
});

describe('wholeMessageTarget', () => {
  const message: ChatMessage = { kind: 'text', id: 'm1', text: 'Use [Redis](https://redis.io)', uuid: 'a1' };

  it('comments on and bookmarks all of a message, whatever is selected', () => {
    const container = document.createElement('div');
    container.innerHTML = '<div data-msg-id="m1"><div class="markdown-content"><p>Use <a href="https://redis.io">Redis</a></p></div><time>12:00</time></div>';
    const target = wholeMessageTarget('m1', container, [message]);
    expect(target.whole!.toString()).toBe('Use Redis');
    const entries = activityMenuEntries(target);
    expect(labels(entries)).toEqual(['Copy message', 'Comment on this message', 'Bookmark this message']);
    expect(entries[1].action).toEqual({ kind: 'comment', text: message.text, msgId: 'm1', links: [], range: target.whole });
  });

  it('is left out of a right-click, which has the selection', () => {
    expect(labels(activityMenuEntries({ message }))).toEqual(['Copy message']);
  });
});
