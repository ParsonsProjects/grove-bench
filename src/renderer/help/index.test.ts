import { describe, it, expect } from 'vitest';
import { marked } from 'marked';
import { topics } from './index.js';
import { headingSlugs, readPageLink, withPageLinks } from './links.js';

describe('help topics', () => {
  it('exports a non-empty array of topics', () => {
    expect(topics.length).toBeGreaterThan(0);
  });

  it('every topic has required fields', () => {
    for (const topic of topics) {
      expect(topic.id).toBeTruthy();
      expect(topic.title).toBeTruthy();
      expect(topic.section).toBeTruthy();
      expect(topic.content).toBeTruthy();
    }
  });

  it('every topic id is unique', () => {
    const ids = topics.map(t => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every topic content contains markdown heading', () => {
    for (const topic of topics) {
      expect(topic.content).toMatch(/^# .+/m);
    }
  });

  it('has expected sections', () => {
    const sections = [...new Set(topics.map(t => t.section))];
    expect(sections).toContain('Getting Started');
    expect(sections).toContain('Interface');
    expect(sections).toContain('Features');
  });

  it('contains the session states topic', () => {
    const sessionStates = topics.find(t => t.id === 'session-states');
    expect(sessionStates).toBeDefined();
    expect(sessionStates!.content).toContain('Ready');
    expect(sessionStates!.content).toContain('Working');
    expect(sessionStates!.content).toContain('Error');
    expect(sessionStates!.content).toContain('Closed');
  });

  it('contains the keyboard shortcuts topic', () => {
    const shortcuts = topics.find(t => t.id === 'keyboard-shortcuts');
    expect(shortcuts).toBeDefined();
    expect(shortcuts!.content).toContain('Alt+1');
    expect(shortcuts!.content).toContain('Ctrl+F');
    expect(shortcuts!.content).toContain('Alt+M');
    expect(shortcuts!.content).toContain('Cycle agent mode');
    expect(shortcuts!.content).toContain('Alt+T');
    expect(shortcuts!.content).toContain('Toggle thinking');
    expect(shortcuts!.content).toContain('Alt+E');
    expect(shortcuts!.content).toContain('Cycle effort level');
  });

  it('session states shows green for ready state', () => {
    const sessionStates = topics.find(t => t.id === 'session-states');
    expect(sessionStates!.content).toContain('Green');
    expect(sessionStates!.content).toContain('Ready');
  });

  it('first topic is getting-started', () => {
    expect(topics[0].id).toBe('getting-started');
  });
});

describe('links in the help pages', () => {
  const drawn = (markdown: string) => new DOMParser().parseFromString(marked.parse(markdown, { async: false }), 'text/html').body;
  const slugsOf = (id: string) => {
    const page = drawn(topics.find((t) => t.id === id)!.content);
    return headingSlugs([...page.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => h.textContent ?? ''));
  };

  it.each(topics.map((t) => t.id))('each one in %s leads to a page and a heading there', (id) => {
    const links = [...drawn(withPageLinks(topics.find((t) => t.id === id)!.content)).querySelectorAll('a')].map((a) => a.getAttribute('href')!);
    const dead = links.filter((href) => {
      if (/^https?:\/\//.test(href)) return false;
      if (!href.startsWith('#')) return true;
      const { page = id, heading } = readPageLink(href);
      return !topics.some((t) => t.id === page) || (heading !== '' && !slugsOf(page).includes(heading));
    });
    expect(dead).toEqual([]);
  });

  it('names headings as GitHub does', () => {
    expect(headingSlugs(['The Queue', 'Steering (alpha, Claude only)', 'Field notes & diagnostics', "What's `new_in` 2.0?", 'The Queue', 'The queue-1', 'the queue', 'Größe']))
      .toEqual(['the-queue', 'steering-alpha-claude-only', 'field-notes--diagnostics', 'whats-new_in-20', 'the-queue-1', 'the-queue-1-1', 'the-queue-2', 'größe']);
  });

  it('leaves links that are not to a page as they are', () => {
    expect(withPageLinks('[a](settings.md#model-api) [b](memory.md) [c](#x) [d](other.md) [e](https://x.example/settings.md)'))
      .toBe('[a](#settings/model-api) [b](#memory/) [c](#x) [d](other.md) [e](https://x.example/settings.md)');
  });
});
