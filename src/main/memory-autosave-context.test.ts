import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import type { AgentEvent } from '../shared/types.js';

// What an auto-save shows the model of existing memory, and what it may
// write back. Uses real memory files in a temp folder.

const adapter = vi.hoisted(() => ({
  id: 'mock',
  generateText: vi.fn<(system: string, user: string, opts?: unknown) => Promise<string>>(),
}));

vi.mock('./settings.js', () => ({
  getSettings: () => ({ memoryAutoSave: true, backgroundModels: {}, plainModel: { provider: '', baseUrl: '', model: '', jobs: [] } }),
}));
vi.mock('./memory-compact.js', () => ({ expireSessionNotes: vi.fn(() => []) }));
vi.mock('./logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./adapters/index.js', () => ({
  adapterRegistry: { get: () => adapter, getDefault: () => adapter },
}));

import * as memory from './memory.js';
import {
  memoryFilesTouched,
  selectExtractionContext,
  appendSection,
  deleteEmptyNotes,
  triggerTurnAutoSave,
  _resetForTests,
  EXTRACTION_FULL_BYTES,
} from './memory-autosave.js';

// Real files, a hundred in one test: slow on Windows CI.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let tmpDir: string;
let REPO: string;

function write(relPath: string, title: string, body: string, description = '', updatedAt = '2026-10-01T00:00:00Z'): void {
  memory.writeMemoryFile(REPO, relPath,
    `---\ntitle: "${title}"\n${description ? `description: "${description}"\n` : ''}updatedAt: "${updatedAt}"\n---\n\n${body}\n`);
}

function toolUse(toolUseId: string, toolName: string, toolInput: unknown): AgentEvent {
  return { type: 'assistant_tool_use', toolName, toolInput, toolUseId, uuid: toolUseId };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-autosave-context-'));
  REPO = path.join(tmpDir, 'repo');
  vi.mocked(app.getPath).mockReturnValue(tmpDir);
  adapter.generateText.mockReset();
  _resetForTests();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('memoryFilesTouched', () => {
  it('finds memory files read or written, most recent first, from Claude Code and ACP calls', () => {
    const events: AgentEvent[] = [
      toolUse('1', 'mcp__grove-memory__memory_read', { path: 'repo/overview.md' }),
      toolUse('2', 'Read', { file_path: 'src/app.ts' }),
      toolUse('3', 'grove-memory_memory_write', { path: 'conventions\\naming.md' }),
      // ACP: the input arrives after the call
      toolUse('4', 'memory_read', {}),
      { type: 'tool_update', toolUseId: '4', toolInput: { path: 'architecture/flow.md' } },
      toolUse('5', 'mcp__grove-memory__memory_list', {}),
    ];

    expect(memoryFilesTouched(events)).toEqual(['architecture/flow.md', 'conventions/naming.md', 'repo/overview.md']);
  });
});

describe('selectExtractionContext', () => {
  it.each([
    ['Russian', 'Оплата заказов', 'Почему оплата падает при возврате?'],
    ['Japanese', 'メモリ検索の仕組み', '検索が遅い理由を調べて'],
    ['accents', 'Téléversement des fichiers', 'le televersement est lent'],
  ])('matches topics in any alphabet: %s', (_, title, conversation) => {
    write('architecture/match.md', title, 'BODY');
    write('architecture/other.md', 'Kubernetes', 'BODY');
    const { full } = selectExtractionContext(REPO, conversation, [], 'sessions/x.md');
    expect(Object.keys(full)).toEqual(['architecture/match.md']);
  });

  it('shows touched files, the thread note, conventions and topic matches in full; the rest as index lines', () => {
    write('architecture/touched.md', 'Touched', 'TOUCHED');
    write('sessions/feat.md', 'Feat', 'OWN NOTE');
    write('sessions/other.md', 'Other thread', 'OTHER NOTE');
    write('conventions/naming.md', 'Naming', 'NAMING');
    write('architecture/asset-library.md', 'Asset Library Multi-select', 'ASSETS');
    write('architecture/credits.md', 'AI Credits Usage Page', 'CREDITS', 'Where credit usage is shown');

    const context = selectExtractionContext(
      REPO,
      '[User]: the assetLibrary picker loses its selection',
      ['architecture/touched.md'],
      'sessions/feat.md',
    );

    expect(Object.keys(context.full).sort()).toEqual([
      'architecture/asset-library.md', 'architecture/touched.md', 'conventions/naming.md', 'sessions/feat.md',
    ]);
    expect(context.indexLines).toEqual(['- architecture/credits.md: AI Credits Usage Page. Where credit usage is shown']);
    // Other threads' notes are neither shown nor listed
    expect(JSON.stringify(context)).not.toContain('sessions/other.md');
  });

  it('shows the thread\'s own note before the files it touched', () => {
    write('sessions/feat.md', 'Feat', 'n'.repeat(6 * 1024));
    for (let i = 0; i < 5; i++) write(`architecture/t-${i}.md`, `T${i}`, 't'.repeat(4 * 1024));

    const context = selectExtractionContext(
      REPO, '', [0, 1, 2, 3, 4].map(i => `architecture/t-${i}.md`), 'sessions/feat.md',
    );

    expect(Object.keys(context.full)).toContain('sessions/feat.md');
    expect(context.sessionNoteExists).toBe(true);
  });

  it('loads conventions in subfolders', () => {
    write('conventions/frontend/naming.md', 'Frontend naming', 'RULE');
    const context = selectExtractionContext(REPO, '', [], 'sessions/feat.md');
    expect(Object.keys(context.full)).toEqual(['conventions/frontend/naming.md']);
  });

  it('keeps the full text within its budget however large memory is', () => {
    for (let i = 0; i < 100; i++) {
      write(`architecture/topic-${i}.md`, `Upload topic ${i}`, 'x'.repeat(4 * 1024));
    }

    const context = selectExtractionContext(REPO, '[User]: fix the upload', [], 'sessions/feat.md');

    const shownBytes = Object.values(context.full).reduce((sum, c) => sum + Buffer.byteLength(c), 0);
    expect(shownBytes).toBeLessThanOrEqual(EXTRACTION_FULL_BYTES);
    expect(Object.keys(context.full).length).toBeGreaterThan(0);
    expect(Object.keys(context.full).length + context.indexLines.length + context.unlisted).toBe(100);
  });
});

describe('appendSection', () => {
  it('adds a dated section and moves updatedAt, dropping frontmatter from the addition', () => {
    const existing = '---\ntitle: "Flow"\nupdatedAt: "2025-01-01T00:00:00Z"\n---\n\nOld body\n';
    const now = new Date('2026-10-12T10:00:00Z');

    const result = appendSection(existing, '---\ntitle: "x"\n---\n- New fact', now);

    expect(result).toBe(
      '---\ntitle: "Flow"\nupdatedAt: "2026-10-12T10:00:00.000Z"\n---\n\nOld body\n\n## Added 2026-10-12\n\n- New fact\n',
    );
  });

  it('stamps only the frontmatter, with Windows line endings or unquoted dates', () => {
    const existing = '---\r\ntitle: Flow\r\nupdatedAt: 2025-01-01\r\n---\r\n\r\nupdatedAt: in the body\r\n';
    const result = appendSection(existing, 'fact', new Date('2026-10-12T10:00:00Z'));

    expect(result.startsWith('---\r\ntitle: Flow\r\nupdatedAt: "2026-10-12T10:00:00.000Z"\r\n---')).toBe(true);
    expect(result).toContain('updatedAt: in the body');
  });

  it('leaves a file without frontmatter as it was, plus the section', () => {
    expect(appendSection('Body', 'fact', new Date('2026-10-12T10:00:00Z'))).toBe('Body\n\n## Added 2026-10-12\n\nfact\n');
  });

  it('caps a long addition', () => {
    const result = appendSection('Body', 'y'.repeat(10_000));
    expect(result.length).toBeLessThan(4200);
  });

  it('cuts a long addition at the end of a line, and never through an emoji', () => {
    expect(appendSection('Body', `- first\n- ${'y'.repeat(5000)}`)).toMatch(/\n\n- first\n$/);
    expect(appendSection('Body', `${'y'.repeat(3999)}\u{1F600} more`)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});

describe('applying an extraction', () => {
  function events(): AgentEvent[] {
    const list: AgentEvent[] = [];
    for (let i = 0; i < 3; i++) {
      list.push({ type: 'user_message', text: `work on the payments page ${i}` });
      list.push({ type: 'assistant_text', text: 'done', uuid: `a${i}` });
    }
    return list;
  }

  async function save(files: unknown[]): Promise<string> {
    adapter.generateText.mockResolvedValue(JSON.stringify({ files, sessionNote: { shouldSave: false, content: '' } }));
    await triggerTurnAutoSave({ sessionId: 's1', repoPath: REPO, events: events(), branchName: 'feat' });
    return adapter.generateText.mock.calls[0][0];
  }

  it('never rewrites a file the model saw only in the index, but lets it append there', async () => {
    write('architecture/payments.md', 'Payments page', 'PAYMENTS');
    write('architecture/unrelated.md', 'Search indexing', 'KEEP ME');
    write('architecture/also-unrelated.md', 'Render queue', 'APPEND HERE');

    const prompt = await save([
      { action: 'update', path: 'architecture/payments.md', content: 'PAYMENTS v2', reason: '' },
      { action: 'update', path: 'architecture/unrelated.md', content: 'partial rewrite', reason: '' },
      { action: 'append', path: 'architecture/also-unrelated.md', content: '- one more fact', reason: '' },
      { action: 'create', path: 'architecture/new-topic.md', content: 'NEW', reason: '' },
    ]);

    // Shown in full because it matches the conversation; the others are index lines
    expect(prompt).toContain('### architecture/payments.md');
    expect(prompt).toContain('- architecture/unrelated.md: Search indexing');
    expect(prompt).not.toContain('KEEP ME');

    expect(memory.readMemoryFile(REPO, 'architecture/payments.md')).toBe('PAYMENTS v2');
    expect(memory.readMemoryFile(REPO, 'architecture/unrelated.md')).toContain('KEEP ME');
    const appended = memory.readMemoryFile(REPO, 'architecture/also-unrelated.md')!;
    expect(appended).toContain('APPEND HERE');
    expect(appended).toMatch(/## Added \d{4}-\d{2}-\d{2}\n\n- one more fact\n$/);
    expect(memory.readMemoryFile(REPO, 'architecture/new-topic.md')).toBe('NEW');
  });

  it('adds to a thread note too long to show instead of replacing it', async () => {
    write('sessions/s1-feat.md', 'Feat', `EARLY DECISIONS ${'n'.repeat(30 * 1024)}`);
    adapter.generateText.mockResolvedValue(JSON.stringify({
      files: [], sessionNote: { shouldSave: true, content: '---\ntitle: "Feat"\n---\n\n- latest step' },
    }));

    await triggerTurnAutoSave({ sessionId: 's1', repoPath: REPO, events: events(), branchName: 'feat' });

    expect(adapter.generateText.mock.calls[0][0]).toContain('It exists but is too long to show here');
    const note = memory.readMemoryFile(REPO, 'sessions/s1-feat.md')!;
    expect(note).toContain('EARLY DECISIONS');
    expect(note).toMatch(/## Added \d{4}-\d{2}-\d{2}\n\n- latest step\n$/);
  });

  it('tells the model today\'s date for updatedAt', async () => {
    const prompt = await save([]);
    expect(prompt).toContain(`Today is ${new Date().toISOString().slice(0, 10)}.`);
  });

  it('accepts another spelling of a file it was shown', async () => {
    write('architecture/payments.md', 'Payments page', 'PAYMENTS');
    await save([{ action: 'update', path: './architecture/payments.md', content: 'PAYMENTS v2', reason: '' }]);
    expect(memory.readMemoryFile(REPO, 'architecture/payments.md')).toBe('PAYMENTS v2');
  });

  it('sends a fraction of a large memory', async () => {
    // Every file matches the conversation, so the full-text budget fills up
    for (let i = 0; i < 90; i++) {
      write(`architecture/payments-${i}.md`, `Payments topic ${i}`, 'x'.repeat(4 * 1024));
    }

    const prompt = await save([]);

    // About 370 KB of memory; the prompt holds what fits the budget plus the index
    const bytes = Buffer.byteLength(prompt);
    expect(bytes).toBeGreaterThan(EXTRACTION_FULL_BYTES - 5 * 1024);
    expect(bytes).toBeLessThan(EXTRACTION_FULL_BYTES + 16 * 1024 + 8 * 1024);
    expect(prompt.match(/^- architecture\/payments-\d+\.md: /gm)?.length).toBeGreaterThan(80);
  });

  const FILE = 'conventions/payments.md';

  /** A save whose reply comes after `meanwhile` has run. */
  async function saveDuring(meanwhile: () => void, reply: { files?: unknown[]; note?: string }): Promise<void> {
    adapter.generateText.mockImplementation(async () => {
      meanwhile();
      return JSON.stringify({ files: reply.files ?? [], sessionNote: { shouldSave: !!reply.note, content: reply.note ?? '' } });
    });
    await triggerTurnAutoSave({ sessionId: 's1', repoPath: REPO, events: events(), branchName: 'feat' });
  }

  it('leaves a file that changed, went or came while the model was thinking', async () => {
    write(FILE, 'Payments', 'old rule');
    write('conventions/gone.md', 'Gone', 'deleted by the user');
    await saveDuring(() => {
      memory.writeMemoryFile(REPO, FILE, 'EDITED BY THE USER');
      memory.deleteMemoryFile(REPO, 'conventions/gone.md');
      memory.writeMemoryFile(REPO, 'repo/new.md', 'FROM ANOTHER THREAD');
    }, { files: [
      { action: 'update', path: FILE, content: 'tidied', reason: '' },
      { action: 'update', path: 'conventions/gone.md', content: 'back again', reason: '' },
      { action: 'create', path: 'repo/new.md', content: 'mine', reason: '' },
    ] });

    expect(memory.readMemoryFile(REPO, FILE)).toBe('EDITED BY THE USER');
    expect(memory.readMemoryFile(REPO, 'conventions/gone.md')).toBeNull();
    expect(memory.readMemoryFile(REPO, 'repo/new.md')).toBe('FROM ANOTHER THREAD');
  });

  it("leaves the thread's own note when it changed or went meanwhile", async () => {
    write('sessions/s1-feat.md', 'Feat', 'old');
    await saveDuring(() => memory.writeMemoryFile(REPO, 'sessions/s1-feat.md', 'EDITED'), { note: 'model text' });
    expect(memory.readMemoryFile(REPO, 'sessions/s1-feat.md')).toBe('EDITED');

    _resetForTests();
    await saveDuring(() => { memory.deleteMemoryFile(REPO, 'sessions/s1-feat.md'); }, { note: 'model text' });
    expect(memory.readMemoryFile(REPO, 'sessions/s1-feat.md')).toBeNull();
  });

  it('reads the same part of the conversation again after a file changed under it', async () => {
    vi.useFakeTimers();
    try {
      write(FILE, 'Payments', 'old rule');
      const list = events();
      const opts = { sessionId: 's1', repoPath: REPO, events: list, branchName: 'feat' };
      adapter.generateText.mockImplementationOnce(async () => {
        memory.writeMemoryFile(REPO, FILE, 'edited');
        return JSON.stringify({ files: [{ action: 'update', path: FILE, content: 'x', reason: '' }] });
      }).mockResolvedValue('{"files":[]}');
      await triggerTurnAutoSave(opts);
      for (let i = 0; i < 10; i++) list.push({ type: 'assistant_text', text: 'more', uuid: `m${i}` });
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      await triggerTurnAutoSave(opts);
      expect(adapter.generateText.mock.calls[1][1]).toContain('work on the payments page 0');
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a thread's note where it is when its branch is renamed, and leaves its plan alone", async () => {
    write('sessions/plan-s1.md', 'Plan', 'THE PLAN');
    write('sessions/s1-old-name.md', 'Note', 'old');
    await saveDuring(() => {}, { note: 'new' });
    expect(memory.readMemoryFile(REPO, 'sessions/s1-old-name.md')).toBe('new');
    expect(memory.readMemoryFile(REPO, 'sessions/s1-feat.md')).toBeNull();
    expect(memory.readMemoryFile(REPO, 'sessions/plan-s1.md')).toContain('THE PLAN');
  });

  it("doesn't add a fact a file already has", async () => {
    write('architecture/render-queue.md', 'Render queue', 'X');
    const add = [{ action: 'append', path: 'architecture/render-queue.md', content: '- same fact', reason: '' }];
    await save(add);
    _resetForTests();
    await save(add);
    expect(memory.readMemoryFile(REPO, 'architecture/render-queue.md')!.match(/same fact/g)).toHaveLength(1);
  });

  it('refuses an update that drops most of a file', async () => {
    write('repo/payments.md', 'Payments', 'detail '.repeat(1000));
    await save([{ action: 'update', path: 'repo/payments.md', content: '(unchanged)', reason: '' }]);
    expect(memory.readMemoryFile(REPO, 'repo/payments.md')).toContain('detail detail');
  });
});

describe('deleteEmptyNotes', () => {
  it('deletes the notes failed saves used to leave, and no others', () => {
    const counts = '- **Turns**: 4\n- **Cost**: $0.1200\n- **Messages**: 3 user messages, 41 total events';
    write('sessions/aaaa1111-fix-login.md', 'Session: fix/login', counts);
    write('sessions/bbbb2222.md', 'Session bbbb2222', counts.replace('$0.1200', '$unknown'));
    write('sessions/cccc3333.md', 'Session cccc3333', `${counts}\n\nThe retry limit is 5.`);
    write('sessions/dddd4444.md', 'Login fix', 'Tokens expire after an hour.');
    write('repo/overview.md', 'Session: kept', counts);
    deleteEmptyNotes(REPO);
    expect(memory.listMemoryFiles(REPO).map((f) => f.relativePath).sort())
      .toEqual(['repo/overview.md', 'sessions/cccc3333.md', 'sessions/dddd4444.md']);
  });
});
