import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, protocol, shell } from 'electron';
import type { AgentEvent } from '../shared/types.js';
import { attachmentImageUrl, worktreeFileUrl } from '../shared/attachments.js';

vi.mock('./logger.js', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import {
  attachmentResponse,
  attachmentsFolder,
  downloadImage,
  downloadName,
  getAttachmentsDir,
  handleAttachmentProtocol,
  openAttachedFile,
  showAttachedFileInFolder,
  parseImageSource,
  pruneAttachments,
  readAttachedFile,
  registerAttachmentScheme,
  removeDeletedFolders,
  removeAttachments,
  saveFiles,
  saveImages,
  showImageInFolder,
  storeMadeFiles,
  storeToolImages,
} from './attachments.js';

// A 1×1 transparent PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const GIF = 'R0lGODlhAQABAAAAACw=';

let userData: string;

function folder(id: string): string {
  return path.join(getAttachmentsDir(), id);
}

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-attachments-'));
  vi.mocked(app.getPath).mockReturnValue(userData);
});

afterEach(() => {
  vi.mocked(app.getPath).mockImplementation((name: string) => `/mock/${name}`);
  fs.rmSync(userData, { recursive: true, force: true });
});

describe('getAttachmentsDir', () => {
  it('is outside the worktrees folder, which the worktree sweep clears of folders it does not know', () => {
    expect(getAttachmentsDir()).toBe(path.join(userData, 'attachments'));
  });
});

describe('saveImages', () => {
  it('saves each image under a content-hash name in the conversation folder', async () => {
    const [stored] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/png', name: 'shot.png' }]);

    expect(stored.name).toBe('shot.png');
    expect(stored.file).toMatch(/^[0-9a-f]{32}\.png$/);
    const saved = fs.readFileSync(path.join(folder('abc123'), stored.file));
    expect(saved.equals(Buffer.from(PNG, 'base64'))).toBe(true);
  });

  it('stores the same image once', async () => {
    const [a] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/png', name: 'a.png' }]);
    const [b, c] = await saveImages('abc123', [
      { data: PNG, mediaType: 'image/png', name: 'b.png' },
      { data: PNG, mediaType: 'image/png', name: 'c.png' },
    ]);

    expect(b.file).toBe(a.file);
    expect(c.file).toBe(a.file);
    expect(fs.readdirSync(folder('abc123'))).toEqual([a.file]);
  });

  it('keeps the order of the images it saved and leaves out ones it could not', async () => {
    const stored = await saveImages('abc123', [
      { data: PNG, mediaType: 'image/png', name: 'a.png' },
      { data: 42 as unknown as string, mediaType: 'image/png', name: 'broken.png' },
      { data: GIF, mediaType: 'image/tiff' as never, name: 'tiff.tif' },
      { data: GIF, mediaType: 'image/gif', name: 'b.gif' },
    ]);

    expect(stored.map((s) => s.name)).toEqual(['a.png', 'b.gif']);
  });

  it('leaves out the name for images that had none', async () => {
    const [stored] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/jpeg' }]);
    expect(stored).toEqual({ file: expect.stringMatching(/\.jpg$/) });
  });

  it('refuses a conversation id that could be a path', async () => {
    expect(await saveImages('../escape', [{ data: PNG, mediaType: 'image/png' }])).toEqual([]);
    expect(fs.existsSync(path.join(getAttachmentsDir(), '..', 'escape'))).toBe(false);
  });
});

describe('attachmentsFolder', () => {
  it("is the conversation's folder, without creating it", () => {
    expect(attachmentsFolder('abc123')).toBe(folder('abc123'));
    expect(fs.existsSync(folder('abc123'))).toBe(false);
  });

  it('refuses a conversation id that could be a path', () => {
    expect(attachmentsFolder('../escape')).toBeNull();
  });
});

describe('saveFiles', () => {
  const PDF = Buffer.from('%PDF-1.4 fake').toString('base64');

  it('saves each file under a content-hash name that keeps its extension', async () => {
    const [saved] = await saveFiles('abc123', [{ data: PDF, mediaType: 'application/pdf', name: 'Spec.PDF' }]);

    expect(saved.stored).toEqual({ file: expect.stringMatching(/^[0-9a-f]{32}\.pdf$/), name: 'Spec.PDF', mediaType: 'application/pdf', size: 13 });
    expect(saved.path).toBe(path.join(folder('abc123'), saved.stored.file));
    expect(saved.data).toBe(PDF);
    expect(fs.readFileSync(saved.path).toString()).toBe('%PDF-1.4 fake');
  });

  it('names a file by the SHA-256 of its bytes', async () => {
    const [saved] = await saveFiles('abc123', [{ data: PDF, mediaType: 'application/pdf', name: 'a.pdf' }]);
    const hash = crypto.createHash('sha256').update(Buffer.from(PDF, 'base64')).digest('hex').slice(0, 32);
    expect(saved.stored.file).toBe(`${hash}.pdf`);
  });

  it('leaves a file out when an edited copy of it is locked and cannot be replaced', async () => {
    const [first] = await saveFiles('abc123', [{ data: PDF, mediaType: 'application/pdf', name: 'a.pdf' }]);
    fs.writeFileSync(first.path, 'edited by the agent');
    const locked = Object.assign(new Error('locked'), { code: 'EPERM' });
    const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValue(locked);
    try {
      expect(await saveFiles('abc123', [{ data: PDF, mediaType: 'application/pdf', name: 'a.pdf' }])).toEqual([]);
      // Retried before giving up.
      expect(rename.mock.calls.length).toBeGreaterThan(1);
    } finally {
      rename.mockRestore();
    }
    expect(fs.readFileSync(first.path).toString()).toBe('edited by the agent');
  });

  it('drops an extension that is not plain letters and digits', async () => {
    const [noExt, odd] = await saveFiles('abc123', [
      { data: 'AAAA', mediaType: '', name: 'README' },
      { data: 'BBBB', mediaType: '', name: 'notes.my file' },
    ]);
    expect(noExt.stored.file).toMatch(/^[0-9a-f]{32}$/);
    expect(odd.stored.file).toMatch(/^[0-9a-f]{32}$/);
  });

  it('writes over a saved copy whose content changed, so a reattached file is the original', async () => {
    const [first] = await saveFiles('abc123', [{ data: PDF, mediaType: 'application/pdf', name: 'a.pdf' }]);
    fs.writeFileSync(first.path, 'edited by the agent');

    const [again] = await saveFiles('abc123', [{ data: PDF, mediaType: 'application/pdf', name: 'a.pdf' }]);

    expect(again.path).toBe(first.path);
    expect(fs.readFileSync(again.path).toString()).toBe('%PDF-1.4 fake');
  });

  it('stores the same file once', async () => {
    const [a, b] = await saveFiles('abc123', [
      { data: PDF, mediaType: 'application/pdf', name: 'a.pdf' },
      { data: PDF, mediaType: 'application/pdf', name: 'b.pdf' },
    ]);
    expect(b.stored.file).toBe(a.stored.file);
    expect(fs.readdirSync(folder('abc123'))).toEqual([a.stored.file]);
  });

  it('leaves out a file it could not save and keeps the rest in order', async () => {
    const saved = await saveFiles('abc123', [
      { data: 'AAAA', mediaType: '', name: 'one.bin' },
      { data: 42 as unknown as string, mediaType: '', name: 'broken.bin' },
      { data: 'BBBB', mediaType: '', name: 'two.bin' },
    ]);
    expect(saved.map((f) => f.stored.name)).toEqual(['one.bin', 'two.bin']);
  });

  it('refuses a conversation id that could be a path', async () => {
    expect(await saveFiles('../escape', [{ data: PDF, mediaType: 'application/pdf', name: 'a.pdf' }])).toEqual([]);
  });
});

describe('openAttachedFile', () => {
  beforeEach(() => {
    vi.mocked(shell.openPath).mockClear().mockResolvedValue('');
    vi.mocked(shell.showItemInFolder).mockClear();
  });

  it('opens a PDF or audio file in its default app', async () => {
    const [pdf] = await saveFiles('abc123', [{ data: 'JVBERi0=', mediaType: 'application/pdf', name: 'a.pdf' }]);

    expect(await openAttachedFile('abc123', pdf.stored.file)).toBe(true);
    expect(shell.openPath).toHaveBeenCalledWith(pdf.path);
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  it('only shows other types in their folder, so a click never runs one', async () => {
    const [exe] = await saveFiles('abc123', [{ data: 'TVqQ', mediaType: 'application/x-msdownload', name: 'setup.exe' }]);

    expect(await openAttachedFile('abc123', exe.stored.file)).toBe(true);
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).toHaveBeenCalledWith(exe.path);
  });

  it('shows the file in its folder when no app opens it', async () => {
    vi.mocked(shell.openPath).mockResolvedValue('No application is associated');
    const [pdf] = await saveFiles('abc123', [{ data: 'JVBERi0=', mediaType: 'application/pdf', name: 'a.pdf' }]);

    expect(await openAttachedFile('abc123', pdf.stored.file)).toBe(true);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(pdf.path);
  });

  it('is false for a missing file or a name that is not a stored one', async () => {
    expect(await openAttachedFile('abc123', `${'0'.repeat(32)}.pdf`)).toBe(false);
    expect(await openAttachedFile('abc123', '../../secrets.pdf')).toBe(false);
    expect(await openAttachedFile('../x', `${'0'.repeat(32)}.pdf`)).toBe(false);
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });
});

describe('showAttachedFileInFolder', () => {
  beforeEach(() => {
    vi.mocked(shell.openPath).mockClear();
    vi.mocked(shell.showItemInFolder).mockClear();
  });

  it('shows the saved copy, without opening it', async () => {
    const [pdf] = await saveFiles('abc123', [{ data: 'JVBERi0=', mediaType: 'application/pdf', name: 'a.pdf' }]);
    expect(showAttachedFileInFolder('abc123', pdf.stored.file)).toBe(true);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(pdf.path);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it('is false for a missing file or a name that is not a stored one', () => {
    expect(showAttachedFileInFolder('abc123', `${'0'.repeat(32)}.pdf`)).toBe(false);
    expect(showAttachedFileInFolder('abc123', '../../secrets.pdf')).toBe(false);
    expect(showAttachedFileInFolder('../x', `${'0'.repeat(32)}.pdf`)).toBe(false);
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });
});

describe('readAttachedFile', () => {
  it('gives a saved file back as it was attached', async () => {
    const [pdf] = await saveFiles('abc123', [{ data: 'JVBERi0=', mediaType: 'application/pdf', name: 'a.pdf' }]);
    const [png] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/png' }]);

    expect(await readAttachedFile('abc123', pdf.stored.file)).toBe('JVBERi0=');
    expect(await readAttachedFile('abc123', png.file)).toBe(PNG);
  });

  it('is null for a missing file or a name that is not a stored one', async () => {
    expect(await readAttachedFile('abc123', `${'0'.repeat(32)}.pdf`)).toBeNull();
    expect(await readAttachedFile('abc123', '../../secrets.pdf')).toBeNull();
    expect(await readAttachedFile('../x', `${'0'.repeat(32)}.pdf`)).toBeNull();
  });
});

describe('storeToolImages', () => {
  it("swaps a tool result's image data for references to the saved images", async () => {
    const event = await storeToolImages('abc123', {
      type: 'tool_result', toolUseId: 'tu1', content: 'ok', imageData: [{ data: PNG, mediaType: 'image/png' }],
    });

    expect(event).toEqual({
      type: 'tool_result', toolUseId: 'tu1', content: 'ok', images: [{ file: expect.stringMatching(/\.png$/) }],
    });
  });

  it('passes the result on without images when none could be saved', async () => {
    const event = await storeToolImages('../bad', {
      type: 'tool_result', toolUseId: 'tu1', content: 'ok', imageData: [{ data: PNG, mediaType: 'image/png' }],
    });
    expect(event).toEqual({ type: 'tool_result', toolUseId: 'tu1', content: 'ok' });
  });
});

describe('attachmentResponse', () => {
  it('serves a saved image with its type', async () => {
    const [stored] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/png' }]);

    const res = await attachmentResponse(attachmentImageUrl('abc123', stored.file));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(PNG, 'base64'))).toBe(true);
  });

  it('is not found for a missing image', async () => {
    const res = await attachmentResponse(attachmentImageUrl('abc123', `${'0'.repeat(32)}.png`));
    expect(res.status).toBe(404);
  });

  it('refuses anything that is not a stored image name', async () => {
    fs.mkdirSync(folder('abc123'), { recursive: true });
    fs.writeFileSync(path.join(getAttachmentsDir(), 'secret.txt'), 'secret');

    for (const url of [
      attachmentImageUrl('abc123', '../secret.txt'),
      attachmentImageUrl('..', 'secret.txt'),
      'grove-attachment://image/abc123/..%2F..%2Fsecret.txt',
      'grove-attachment://image/abc123/x/y.png',
      'grove-attachment://other/abc123/secret.txt',
      'grove-attachment://image/abc123/%E0%A4%A',
    ]) {
      expect((await attachmentResponse(url)).status).toBe(404);
    }
  });
});

describe('protocol registration', () => {
  it('registers the scheme and serves it from the attachments folder', async () => {
    registerAttachmentScheme();
    expect(protocol.registerSchemesAsPrivileged).toHaveBeenCalledWith([
      { scheme: 'grove-attachment', privileges: { standard: true, secure: true } },
    ]);

    handleAttachmentProtocol(() => undefined);
    const [scheme, handler] = vi.mocked(protocol.handle).mock.calls.at(-1)!;
    expect(scheme).toBe('grove-attachment');
    const [stored] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/png' }]);
    const res = await handler(new Request(attachmentImageUrl('abc123', stored.file)));
    expect(res.status).toBe(200);
  });

  it("serves an image from a conversation's worktree, looked up by its id", async () => {
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-wt-'));
    try {
      fs.mkdirSync(path.join(worktree, 'shots'));
      fs.writeFileSync(path.join(worktree, 'shots', 'home.png'), Buffer.from(PNG, 'base64'));
      handleAttachmentProtocol((id) => (id === 'abc123' ? worktree : undefined));
      const [, handler] = vi.mocked(protocol.handle).mock.calls.at(-1)!;

      const res = await handler(new Request(worktreeFileUrl('abc123', 'shots/home.png')));
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('image/png');
      expect(Buffer.from(await res.arrayBuffer()).toString('base64')).toBe(PNG);
      // Which of the thread's worktrees to look in goes by the path.
      handleAttachmentProtocol((_id, filePath) => (filePath.startsWith(worktree) ? worktree : undefined));
      const byPath = vi.mocked(protocol.handle).mock.calls.at(-1)![1];
      expect((await byPath(new Request(worktreeFileUrl('abc123', path.join(worktree, 'shots', 'home.png'))))).status).toBe(200);
      // Another conversation has no such worktree.
      expect((await handler(new Request(worktreeFileUrl('other', 'shots/home.png')))).status).toBe(404);
    } finally {
      fs.rmSync(worktree, { recursive: true, force: true });
    }
  });
});

describe('storeMadeFiles', () => {
  let worktree: string;
  beforeEach(() => {
    worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-wt-'));
  });
  afterEach(() => {
    fs.rmSync(worktree, { recursive: true, force: true });
  });

  function made(rel: string, data: Buffer) {
    const absPath = path.join(worktree, rel);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, data);
    return { path: rel, absPath, kind: rel.endsWith('.pdf') ? 'pdf' as const : 'image' as const, size: data.length };
  }

  it('copies the PNG, JPEG, GIF and WebP images, so the thread shows them as they were', async () => {
    const shot = made('shots/home.png', Buffer.from(PNG, 'base64'));
    const [stored] = await storeMadeFiles('abc123', [shot]);

    expect(stored).toMatchObject({ path: 'shots/home.png', kind: 'image', size: shot.size });
    // Named by a hash of its bytes, like an attached file.
    const sha = crypto.createHash('sha256').update(Buffer.from(PNG, 'base64')).digest('hex').slice(0, 32);
    expect(stored.image?.file).toBe(`${sha}.png`);
    // The copy stays when the agent writes the file again.
    fs.writeFileSync(shot.absPath, Buffer.from(GIF, 'base64'));
    expect(fs.readFileSync(path.join(folder('abc123'), stored.image!.file)).toString('base64')).toBe(PNG);
  });

  it('lists an SVG and other files without a copy', async () => {
    const svg = made('chart.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    const pdf = made('report.pdf', Buffer.from('%PDF-1.4'));
    const stored = await storeMadeFiles('abc123', [svg, pdf]);

    expect(stored).toEqual([
      { path: 'chart.svg', kind: 'image', size: svg.size },
      { path: 'report.pdf', kind: 'pdf', size: pdf.size },
    ]);
    // Nothing to copy, so no folder either.
    expect(fs.existsSync(folder('abc123'))).toBe(false);
  });

  it('lists an image over 5 MB without a copy', async () => {
    const big = { ...made('big.png', Buffer.from(PNG, 'base64')), size: 5 * 1024 * 1024 + 1 };
    expect(await storeMadeFiles('abc123', [big])).toEqual([{ path: 'big.png', kind: 'image', size: big.size }]);
  });

  it('lists an image that is gone by now without a copy', async () => {
    const shot = made('gone.png', Buffer.from(PNG, 'base64'));
    fs.rmSync(shot.absPath);
    expect(await storeMadeFiles('abc123', [shot])).toEqual([{ path: 'gone.png', kind: 'image', size: shot.size }]);
  });

  it('copies at most twelve images a turn', async () => {
    // Each a different image, so none is stored as another's copy.
    const shots = Array.from({ length: 14 }, (_, i) => made(`s${i}.png`, Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.from([i])])));
    const stored = await storeMadeFiles('abc123', shots);
    expect(stored.filter((s) => s.image)).toHaveLength(12);
    expect(stored.map((s) => s.path)).toEqual(shots.map((s) => s.path));
  });
});

describe('removeAttachments', () => {
  it("moves the conversation's folder aside at once, then deletes it", async () => {
    await saveImages('one', [{ data: PNG, mediaType: 'image/png' }]);
    const [other] = await saveImages('two', [{ data: PNG, mediaType: 'image/png' }]);

    const done = removeAttachments('one');
    // Gone before the delete finishes, so a new image lands in a fresh folder.
    expect(fs.existsSync(folder('one'))).toBe(false);
    await done;

    expect(fs.readdirSync(getAttachmentsDir())).toEqual(['two']);
    expect((await attachmentResponse(attachmentImageUrl('two', other.file))).status).toBe(200);
  });

  it('does nothing for a conversation without images', async () => {
    await expect(removeAttachments('none')).resolves.toBe(true);
  });

  it("deletes what's in a folder it can't move, and nothing saved after", async () => {
    const [old] = await saveFiles('busy', [{ data: 'AAAA', mediaType: '', name: 'old.bin' }]);
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('a file in it is open'), { code: 'EBUSY' });
    });
    try {
      const done = removeAttachments('busy');
      // The next message's file lands while the delete runs.
      const [next] = await saveFiles('busy', [{ data: 'BBBB', mediaType: '', name: 'next.bin' }]);
      await expect(done).resolves.toBe(true);

      expect(rename).toHaveBeenCalledTimes(1);
      expect(fs.readdirSync(getAttachmentsDir())).toEqual(['busy']); // not moved aside
      expect(fs.existsSync(old.path)).toBe(false);
      expect(fs.existsSync(next.path)).toBe(true);
    } finally {
      rename.mockRestore();
    }
  });

  it('says when a file is still held open', async () => {
    const [open] = await saveFiles('busy', [{ data: 'AAAA', mediaType: '', name: 'open.pdf' }]);
    const busy = Object.assign(new Error('a file in it is open'), { code: 'EBUSY' });
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw busy; });
    const rm = vi.spyOn(fs.promises, 'rm').mockRejectedValueOnce(busy);
    try {
      await expect(removeAttachments('busy')).resolves.toBe(false);
      expect(fs.existsSync(open.path)).toBe(true);
    } finally {
      rename.mockRestore();
      rm.mockRestore();
    }
  });

  it('finishes deletions a quit interrupted', async () => {
    await saveImages('keep', [{ data: PNG, mediaType: 'image/png' }]);
    fs.mkdirSync(path.join(getAttachmentsDir(), '.deleted-1234', 'x'), { recursive: true });

    await removeDeletedFolders();

    expect(fs.readdirSync(getAttachmentsDir())).toEqual(['keep']);
  });
});

describe('pruneAttachments', () => {
  /** Make a saved file look like it was written a while ago. */
  function age(filePath: string): void {
    const then = new Date(Date.now() - 60_000);
    fs.utimesSync(filePath, then, then);
  }
  const ageAll = (id: string) => {
    for (const f of fs.readdirSync(folder(id))) age(path.join(folder(id), f));
  };

  it('deletes the images no event refers to any more and keeps the rest', async () => {
    const [kept, dropped, fromTool] = await saveImages('abc123', [
      { data: PNG, mediaType: 'image/png', name: 'kept.png' },
      { data: GIF, mediaType: 'image/gif', name: 'dropped.gif' },
      { data: PNG, mediaType: 'image/jpeg' },
    ]);
    const events: AgentEvent[] = [
      { type: 'user_message', text: 'look', uuid: 'u1', images: [kept] },
      { type: 'tool_result', toolUseId: 't1', content: '', images: [{ file: fromTool.file }] },
    ];
    ageAll('abc123');

    await pruneAttachments('abc123', events);

    expect(fs.readdirSync(folder('abc123')).sort()).toEqual([kept.file, fromTool.file].sort());
    expect(fs.existsSync(path.join(folder('abc123'), dropped.file))).toBe(false);
  });

  it('keeps what was attached to an answer', async () => {
    const [image] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/png' }]);
    const [file] = await saveFiles('abc123', [{ data: 'YWJj', mediaType: '', name: 'a.log' }]);
    ageAll('abc123');
    await pruneAttachments('abc123', [{ type: 'permission_resolved', requestId: 'r', toolUseId: 't', decision: 'deny', images: [image], files: [file.stored] }]);
    expect(fs.readdirSync(folder('abc123')).sort()).toEqual([image.file, file.stored.file].sort());
  });

  it("keeps the copies of images a turn made that its list still shows", async () => {
    const [kept, dropped] = await saveImages('abc123', [
      { data: PNG, mediaType: 'image/png' },
      { data: GIF, mediaType: 'image/gif' },
    ]);
    const events: AgentEvent[] = [
      { type: 'files_made', files: [{ path: 'shot.png', kind: 'image', size: 70, image: kept }, { path: 'r.pdf', kind: 'pdf', size: 8 }] },
    ];
    ageAll('abc123');

    await pruneAttachments('abc123', events);

    expect(fs.readdirSync(folder('abc123'))).toEqual([kept.file]);
    expect(fs.existsSync(path.join(folder('abc123'), dropped.file))).toBe(false);
  });

  it('keeps the files a message still refers to and deletes the rest', async () => {
    const [kept, dropped] = await saveFiles('abc123', [
      { data: 'AAAA', mediaType: 'application/pdf', name: 'kept.pdf' },
      { data: 'BBBB', mediaType: 'application/zip', name: 'dropped.zip' },
    ]);
    const events: AgentEvent[] = [{ type: 'user_message', text: 'read this', uuid: 'u1', files: [kept.stored] }];
    ageAll('abc123');

    await pruneAttachments('abc123', events);

    expect(fs.readdirSync(folder('abc123'))).toEqual([kept.stored.file]);
    expect(fs.existsSync(dropped.path)).toBe(false);
  });

  it('keeps a file saved while it runs, whose message may not be in the history yet', async () => {
    const [old] = await saveFiles('abc123', [{ data: 'AAAA', mediaType: '', name: 'old.bin' }]);
    age(old.path);

    const pruning = pruneAttachments('abc123', []);
    const [justSaved] = await saveFiles('abc123', [{ data: 'CCCC', mediaType: '', name: 'new.bin' }]);
    await pruning;

    expect(fs.existsSync(old.path)).toBe(false);
    expect(fs.existsSync(justSaved.path)).toBe(true);
  });

  it('counts a reattached copy as just saved', async () => {
    const [first] = await saveFiles('abc123', [{ data: 'DDDD', mediaType: '', name: 'a.bin' }]);
    age(first.path);
    await saveFiles('abc123', [{ data: 'DDDD', mediaType: '', name: 'again.bin' }]);

    await pruneAttachments('abc123', []);
    expect(fs.existsSync(first.path)).toBe(true);
  });

  it('reads the history after listing the folder, so a message added meanwhile counts', async () => {
    const [file] = await saveFiles('abc123', [{ data: 'EEEE', mediaType: '', name: 'a.bin' }]);
    age(file.path);
    const events: AgentEvent[] = [];

    const pruning = pruneAttachments('abc123', events);
    events.push({ type: 'user_message', text: 'x', files: [file.stored] });
    await pruning;

    expect(fs.existsSync(file.path)).toBe(true);
  });

  it('leaves files that are not stored images alone', async () => {
    fs.mkdirSync(folder('abc123'), { recursive: true });
    fs.writeFileSync(path.join(folder('abc123'), 'saving.png.1234.tmp'), '');

    await pruneAttachments('abc123', []);

    expect(fs.readdirSync(folder('abc123'))).toEqual(['saving.png.1234.tmp']);
  });
});

describe('downloadName', () => {
  it('keeps the last part of a name or path, ending in the image type', () => {
    expect(downloadName('shot.png', 'png', 'image')).toBe('shot.png');
    expect(downloadName('out/shots/home.png', 'png', 'image')).toBe('home.png');
    expect(downloadName('C:\\Users\\me\\Pictures\\mock.png', 'png', 'image')).toBe('mock.png');
    expect(downloadName('mock', 'jpg', 'image')).toBe('mock.jpg');
  });

  it("keeps the name's own extension for the same type, and adds the real one otherwise", () => {
    expect(downloadName('photo.jpeg', 'jpg', 'image')).toBe('photo.jpeg');
    expect(downloadName('Shot.PNG', 'png', 'image')).toBe('Shot.PNG');
    expect(downloadName('chart.png', 'webp', 'image')).toBe('chart.png.webp');
  });

  it('takes out what Windows does not allow, and its device names', () => {
    expect(downloadName('a:b*c?"<d>|e.png', 'png', 'image')).toBe('a b c d e.png');
    expect(downloadName('tab\there.png', 'png', 'image')).toBe('tab here.png');
    expect(downloadName('CON.png', 'png', 'image')).toBe('_CON.png');
    expect(downloadName('lpt1.tar.png', 'png', 'image')).toBe('_lpt1.tar.png');
    expect(downloadName('CONIN$.png', 'png', 'image')).toBe('_CONIN$.png');
    expect(downloadName('com¹.png', 'png', 'image')).toBe('_com¹.png');
    expect(downloadName('dots... .png', 'png', 'image')).toBe('dots.png');
  });

  it('falls back when no name is left, made safe the same way', () => {
    expect(downloadName(undefined, 'png', 'image-0a1b2c3d')).toBe('image-0a1b2c3d.png');
    expect(downloadName('', 'gif', 'image')).toBe('image.gif');
    expect(downloadName('..', 'png', 'image')).toBe('image.png');
    expect(downloadName('out/', 'png', 'image')).toBe('image.png');
    expect(downloadName('', 'png', '/../../x')).toBe('.. .. x.png');
    expect(downloadName('', 'png', 'con')).toBe('_con.png');
    expect(downloadName('', 'png', '...')).toBe('image.png');
  });

  it('keeps a long name short', () => {
    expect(downloadName(`${'a'.repeat(300)}.png`, 'png', 'image')).toBe(`${'a'.repeat(120)}.png`);
  });
});

describe('parseImageSource', () => {
  it('takes the three kinds as sent', () => {
    expect(parseImageSource({ kind: 'stored', file: 'a.png' })).toEqual({ kind: 'stored', file: 'a.png' });
    expect(parseImageSource({ kind: 'stored', file: 'a.png', path: 'out/a.png' })).toEqual({ kind: 'stored', file: 'a.png', path: 'out/a.png' });
    expect(parseImageSource({ kind: 'worktree', path: 'out/a.png' })).toEqual({ kind: 'worktree', path: 'out/a.png' });
    expect(parseImageSource({ kind: 'inline', data: PNG, mediaType: 'image/png', extra: 1 })).toEqual({ kind: 'inline', data: PNG, mediaType: 'image/png' });
  });

  it('refuses anything else', () => {
    for (const bad of [null, 'a.png', {}, { kind: 'stored' }, { kind: 'stored', file: 1 }, { kind: 'worktree' }, { kind: 'inline', data: PNG }, { kind: 'file', path: '/etc/passwd' }]) {
      expect(parseImageSource(bad)).toBeNull();
    }
  });
});

describe('downloadImage and showImageInFolder', () => {
  let downloads: string;
  let worktree: string;
  const worktreeOf = (id: string) => (id === 'abc123' ? worktree : undefined);

  beforeEach(() => {
    downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-downloads-'));
    // The real path, as resolveWorktreeFile reads it: only the native realpath
    // expands short names (RUNNER~1) that the JS realpathSync keeps.
    worktree = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-wt-')));
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'downloads' ? downloads : userData));
    vi.mocked(shell.showItemInFolder).mockClear();
  });

  afterEach(() => {
    fs.rmSync(downloads, { recursive: true, force: true });
    fs.rmSync(worktree, { recursive: true, force: true });
  });

  function inWorktree(rel: string, data: string): string {
    const abs = path.join(worktree, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, Buffer.from(data, 'base64'));
    return abs;
  }

  it('saves a copy of an attached image under the name it was attached as, numbering ones taken', async () => {
    const [stored] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/png', name: 'shot.png' }]);
    const source = { kind: 'stored' as const, file: stored.file };

    expect(await downloadImage('abc123', source, 'shot.png', worktreeOf)).toBe('shot.png');
    expect(await downloadImage('abc123', source, 'shot.png', worktreeOf)).toBe('shot (1).png');
    expect(await downloadImage('abc123', source, 'shot.png', worktreeOf)).toBe('shot (2).png');
    expect(fs.readFileSync(path.join(downloads, 'shot (1).png')).toString('base64')).toBe(PNG);
  });

  it("names a tool's image, which has no name, after its content", async () => {
    const [stored] = await saveImages('abc123', [{ data: GIF, mediaType: 'image/gif' }]);

    expect(await downloadImage('abc123', { kind: 'stored', file: stored.file }, undefined, worktreeOf))
      .toBe(`image-${stored.file.slice(0, 8)}.gif`);
  });

  it('saves an image just sent from its data, before main has saved its copy', async () => {
    const saved = await downloadImage('abc123', { kind: 'inline', data: GIF, mediaType: 'image/gif' }, 'pasted.gif', worktreeOf);

    expect(saved).toBe('pasted.gif');
    expect(fs.readFileSync(path.join(downloads, 'pasted.gif')).toString('base64')).toBe(GIF);
    expect(await downloadImage('abc123', { kind: 'inline', data: GIF, mediaType: 'image/svg+xml' }, 'x.svg', worktreeOf)).toBeNull();
  });

  it("saves the copy an agent's image had that turn, not the file it wrote again since", async () => {
    const abs = inWorktree('out/chart.png', PNG);
    const [made] = await storeMadeFiles('abc123', [{ path: 'out/chart.png', absPath: abs, kind: 'image', size: 70 }]);
    fs.writeFileSync(abs, Buffer.from(GIF, 'base64'));

    const saved = await downloadImage('abc123', { kind: 'stored', file: made.image!.file, path: 'out/chart.png' }, 'out/chart.png', worktreeOf);
    expect(saved).toBe('chart.png');
    expect(fs.readFileSync(path.join(downloads, 'chart.png')).toString('base64')).toBe(PNG);
  });

  it('saves an image in the worktree, but only an image inside it', async () => {
    inWorktree('docs/logo.webp', PNG);
    fs.writeFileSync(path.join(worktree, 'secret.txt'), 'token');

    expect(await downloadImage('abc123', { kind: 'worktree', path: 'docs/logo.webp' }, 'docs/logo.webp', worktreeOf)).toBe('logo.webp');
    expect(await downloadImage('abc123', { kind: 'worktree', path: 'secret.txt' }, 'secret.png', worktreeOf)).toBeNull();
    expect(await downloadImage('abc123', { kind: 'worktree', path: '../outside.png' }, 'x.png', worktreeOf)).toBeNull();
    expect(await downloadImage('other', { kind: 'worktree', path: 'docs/logo.webp' }, 'x.png', worktreeOf)).toBeNull();
  });

  it("names an image with no name after the file found, never after the renderer's file name", async () => {
    inWorktree('out/chart.png', PNG);
    // Not a stored name, so the worktree file is used; the bad name mustn't
    // reach the path either.
    const saved = await downloadImage('abc123', { kind: 'stored', file: '/../../x', path: 'out/chart.png' }, '', worktreeOf);

    expect(saved).toBe('chart.png');
    expect(fs.readdirSync(downloads)).toEqual(['chart.png']);
    expect(fs.existsSync(path.join(downloads, '..', 'x.png'))).toBe(false);
  });

  it('is null for an image that is gone or a name that is not a stored one', async () => {
    expect(await downloadImage('abc123', { kind: 'stored', file: `${'0'.repeat(32)}.png` }, 'a.png', worktreeOf)).toBeNull();
    expect(await downloadImage('abc123', { kind: 'stored', file: '../../evil.png' }, 'a.png', worktreeOf)).toBeNull();
    expect(fs.readdirSync(downloads)).toEqual([]);
  });

  it("shows an attached image's saved copy in its folder", async () => {
    const [stored] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/png', name: 'shot.png' }]);

    expect(await showImageInFolder('abc123', { kind: 'stored', file: stored.file }, worktreeOf)).toBe(true);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(path.join(folder('abc123'), stored.file));
  });

  it('finds the saved copy of an image just sent by its content', async () => {
    const [stored] = await saveImages('abc123', [{ data: PNG, mediaType: 'image/png', name: 'shot.png' }]);

    expect(await showImageInFolder('abc123', { kind: 'inline', data: PNG, mediaType: 'image/png' }, worktreeOf)).toBe(true);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(path.join(folder('abc123'), stored.file));
    // Not saved yet (or never): nothing to show.
    expect(await showImageInFolder('abc123', { kind: 'inline', data: GIF, mediaType: 'image/gif' }, worktreeOf)).toBe(false);
  });

  it("shows the agent's own file for an image it made, and the copy once that's gone", async () => {
    const abs = inWorktree('out/chart.png', PNG);
    const [made] = await storeMadeFiles('abc123', [{ path: 'out/chart.png', absPath: abs, kind: 'image', size: 70 }]);
    const source = { kind: 'stored' as const, file: made.image!.file, path: 'out/chart.png' };

    expect(await showImageInFolder('abc123', source, worktreeOf)).toBe(true);
    expect(shell.showItemInFolder).toHaveBeenLastCalledWith(abs);

    fs.rmSync(abs);
    expect(await showImageInFolder('abc123', source, worktreeOf)).toBe(true);
    expect(shell.showItemInFolder).toHaveBeenLastCalledWith(path.join(folder('abc123'), made.image!.file));
  });

  it('is false when the image is gone', async () => {
    expect(await showImageInFolder('abc123', { kind: 'worktree', path: 'out/gone.png' }, worktreeOf)).toBe(false);
    expect(await showImageInFolder('abc123', { kind: 'stored', file: `${'0'.repeat(32)}.png` }, worktreeOf)).toBe(false);
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });
});
