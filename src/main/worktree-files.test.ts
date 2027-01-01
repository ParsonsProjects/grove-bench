import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { shell } from 'electron';
import { folderHolding, locateChangedFile, normalizeAgentPath, openWorktreeFile, showWorktreeFileInFolder, resolveWorktreeFile, worktreeImageResponse } from './worktree-files.js';

// A 1×1 transparent PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

let base: string;
let worktree: string;
let outside: string;

function write(dir: string, rel: string, data: Buffer | string): string {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
}

/** Reported as skipped, not passed, where these checks can't run. */
const NO_SYMLINKS = 'this machine cannot make symlinks';

/** A symlink, or false where the OS won't make one (Windows without rights).
 *  Any other error is a broken fixture, so it fails the test. */
function trySymlink(target: string, at: string): boolean {
  try {
    fs.symlinkSync(target, at);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') return false;
    throw e;
  }
}

beforeEach(() => {
  // .native, like the fs.promises.realpath the code uses: on Windows it also
  // expands short names (RUNNER~1) that the JS realpathSync keeps.
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'grove-wtf-')));
  worktree = path.join(base, 'wt');
  outside = path.join(base, 'elsewhere');
  fs.mkdirSync(worktree);
  fs.mkdirSync(outside);
  vi.mocked(shell.openPath).mockClear().mockResolvedValue('');
  vi.mocked(shell.showItemInFolder).mockClear();
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe('resolveWorktreeFile', () => {
  it('finds a file by a path relative to the worktree, an absolute one, or a file:// URL', async () => {
    const shot = write(worktree, 'shots/home.png', PNG);
    expect(await resolveWorktreeFile(worktree, 'shots/home.png')).toBe(shot);
    expect(await resolveWorktreeFile(worktree, './shots/../shots/home.png')).toBe(shot);
    expect(await resolveWorktreeFile(worktree, shot)).toBe(shot);
    expect(await resolveWorktreeFile(worktree, pathToFileURL(shot).href)).toBe(shot);
  });

  it('refuses a path outside the worktree', async () => {
    const secret = write(outside, 'secret.png', PNG);
    expect(await resolveWorktreeFile(worktree, secret)).toBeNull();
    expect(await resolveWorktreeFile(worktree, '../elsewhere/secret.png')).toBeNull();
    expect(await resolveWorktreeFile(worktree, pathToFileURL(secret).href)).toBeNull();
  });

  it('refuses a link inside the worktree that leads out of it', async ({ skip }) => {
    const secret = write(outside, 'secret.png', PNG);
    if (!trySymlink(secret, path.join(worktree, 'innocent.png'))) skip(NO_SYMLINKS);
    expect(await resolveWorktreeFile(worktree, 'innocent.png')).toBeNull();
  });

  it('is null for a missing file, an empty path or no worktree', async () => {
    expect(await resolveWorktreeFile(worktree, 'nope.png')).toBeNull();
    expect(await resolveWorktreeFile(worktree, '  ')).toBeNull();
    expect(await resolveWorktreeFile('', 'shots/home.png')).toBeNull();
  });

});

describe('locateChangedFile', () => {
  const checkout = {
    path: 'C:\\Users\\me\\.grove\\wt\\ab12',
    linked: [{ repoPath: 'C:\\code\\api', path: 'C:\\Users\\me\\.grove\\wt\\9f3e\\ab12' }],
  };
  const locate = (filePath: string, c: Parameters<typeof locateChangedFile>[0] = checkout) => locateChangedFile(c, filePath, 'win32');

  it("gives a file in the thread's worktree relative to it", () => {
    expect(locate('C:\\Users\\me\\.grove\\wt\\ab12\\src\\app.ts')).toEqual({ path: 'src/app.ts' });
  });

  it('ignores case, as Windows does, and reads Git Bash and relative paths', () => {
    expect(locate('c:\\users\\ME\\.grove\\WT\\ab12\\src\\app.ts')).toEqual({ path: 'src/app.ts' });
    expect(locate('/c/Users/me/.grove/wt/ab12/src/app.ts')).toEqual({ path: 'src/app.ts' });
    expect(locate('src\\app.ts')).toEqual({ path: 'src/app.ts' });
  });

  it("names the linked project for a file in its worktree", () => {
    expect(locate('C:\\Users\\me\\.grove\\wt\\9f3e\\ab12\\package.json')).toEqual({ linkedRepo: 'C:\\code\\api', path: 'package.json' });
  });

  it('gives null outside them all, or for the folder itself', () => {
    expect(locate('C:\\code\\api\\package.json')).toBeNull();
    expect(locate('C:\\Users\\me\\.grove\\wt\\ab12-other\\app.ts')).toBeNull();
    expect(locate('..\\elsewhere\\app.ts')).toBeNull();
    expect(locate('D:\\src\\app.ts')).toBeNull();
    expect(locate('C:\\Users\\me\\.grove\\wt\\ab12')).toBeNull();
    expect(locate('')).toBeNull();
  });

  it('gives null without git, where there is no Changes tab', () => {
    expect(locate('C:\\notes\\todo.md', { path: 'C:\\notes', noGit: true })).toBeNull();
  });

  it('works with POSIX paths too', () => {
    expect(locateChangedFile({ path: '/home/me/wt/ab12' }, '/home/me/wt/ab12/src/app.ts', 'linux')).toEqual({ path: 'src/app.ts' });
    expect(locateChangedFile({ path: '/home/me/wt/ab12' }, '/home/me/wt/AB12/src/app.ts', 'linux')).toBeNull();
  });
});

describe('folderHolding', () => {
  const thread = { path: 'C:\\wt\\a', linked: [{ repoPath: 'C:\\code\\b', path: 'C:\\wt\\b' }] };
  it("is the linked project's worktree for a full path into it, else the thread's own", () => {
    expect(folderHolding(thread, 'c:/WT/b/out/chart.png', 'win32')).toEqual({ path: 'C:\\wt\\b', linkedRepo: 'C:\\code\\b' });
    for (const file of ['out/chart.png', '../b/../../x.png', 'C:\\wt\\a\\x.png', 'C:\\wt\\b-old\\x.png', 'C:\\code\\b\\x.png']) {
      expect(folderHolding(thread, file, 'win32'), file).toEqual({ path: 'C:\\wt\\a' });
    }
  });
});

describe('normalizeAgentPath', () => {
  it('reads a Git Bash drive path (/c/...) as a Windows one, on Windows only', () => {
    expect(normalizeAgentPath('/c/Users/me/wt/shot.png', 'win32')).toBe('c:/Users/me/wt/shot.png');
    expect(normalizeAgentPath('/c/Users/me/wt/shot.png', 'linux')).toBe('/c/Users/me/wt/shot.png');
    expect(normalizeAgentPath('/opt/wt/shot.png', 'win32')).toBe('/opt/wt/shot.png');
  });

  it('turns a file:// URL into a path, and refuses a bad one or an empty path', () => {
    const abs = path.resolve('a b.png');
    expect(normalizeAgentPath(pathToFileURL(abs).href, 'linux')).toBe(abs);
    // An encoded slash can't be a path on any OS.
    expect(normalizeAgentPath('file:///a%2Fb.png', 'linux')).toBeNull();
    expect(normalizeAgentPath('   ', 'linux')).toBeNull();
  });
});

describe('worktreeImageResponse', () => {
  it('serves an image with its type, checked again on every load', async () => {
    write(worktree, 'chart.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    write(worktree, 'shot.png', PNG);

    const png = await worktreeImageResponse(worktree, 'shot.png');
    expect(png.status).toBe(200);
    expect(png.headers.get('Content-Type')).toBe('image/png');
    expect(png.headers.get('Cache-Control')).toBe('no-cache');
    expect(Buffer.from(await png.arrayBuffer()).equals(PNG)).toBe(true);

    const svg = await worktreeImageResponse(worktree, 'chart.svg');
    expect(svg.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(svg.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
  });

  it('serves only images', async () => {
    write(worktree, '.env', 'KEY=secret');
    write(worktree, 'notes.txt', 'hi');
    expect((await worktreeImageResponse(worktree, '.env')).status).toBe(404);
    expect((await worktreeImageResponse(worktree, 'notes.txt')).status).toBe(404);
  });

  it('refuses a link named like an image that leads to another file', async ({ skip }) => {
    write(worktree, '.env', 'KEY=secret');
    if (!trySymlink(path.join(worktree, '.env'), path.join(worktree, 'env.png'))) skip(NO_SYMLINKS);
    expect((await worktreeImageResponse(worktree, 'env.png')).status).toBe(404);
  });

  it('is not found for a folder, a missing file or one outside the worktree', async () => {
    fs.mkdirSync(path.join(worktree, 'dir.png'));
    write(outside, 'secret.png', PNG);
    expect((await worktreeImageResponse(worktree, 'dir.png')).status).toBe(404);
    expect((await worktreeImageResponse(worktree, 'gone.png')).status).toBe(404);
    expect((await worktreeImageResponse(worktree, '../elsewhere/secret.png')).status).toBe(404);
  });
});

describe('openWorktreeFile', () => {
  it('hands a web page back to open in the Preview tab', async () => {
    const page = write(worktree, 'report/index.html', '<h1>hi</h1>');
    expect(await openWorktreeFile(worktree, 'report/index.html')).toEqual({ kind: 'preview', url: pathToFileURL(page).href });
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it('hands a Markdown file\'s text back to read in the Focus panel', async () => {
    write(worktree, 'docs/plan.md', '# Plan\n\n1. Fix');
    expect(await openWorktreeFile(worktree, 'docs/plan.md')).toEqual({ kind: 'markdown', content: '# Plan\n\n1. Fix' });
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  it('shows a Markdown file too large to draw in its folder instead', async () => {
    const p = write(worktree, 'huge.md', 'x'.repeat(1024 * 1024 + 1));
    expect(await openWorktreeFile(worktree, 'huge.md')).toEqual({ kind: 'shown' });
    expect(shell.showItemInFolder).toHaveBeenLastCalledWith(p);
  });

  it('opens viewers’ types in their default app', async () => {
    for (const rel of ['r.pdf', 'demo.mp4', 'data.csv', 'deck.pptx', 'shot.png']) {
      const p = write(worktree, rel, 'x');
      expect(await openWorktreeFile(worktree, rel)).toEqual({ kind: 'opened' });
      expect(shell.openPath).toHaveBeenLastCalledWith(p);
    }
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  it('hands another text file\'s text back to read in the Focus panel, so a click never runs it', async () => {
    for (const rel of ['src/index.ts', 'run.bat', 'Makefile']) {
      write(worktree, rel, 'echo hi\n');
      expect(await openWorktreeFile(worktree, rel)).toEqual({ kind: 'text', content: 'echo hi\n' });
    }
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  it('shows a text file it cannot read in its folder, rather than calling it missing', async () => {
    const p = write(worktree, 'server.log', 'locked');
    const read = vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));
    expect(await openWorktreeFile(worktree, 'server.log')).toEqual({ kind: 'shown' });
    expect(shell.showItemInFolder).toHaveBeenLastCalledWith(p);
    read.mockRestore();
  });

  it('shows a text file too large to draw in its folder instead', async () => {
    const p = write(worktree, 'big.log', 'x'.repeat(256 * 1024 + 1));
    expect(await openWorktreeFile(worktree, 'big.log')).toEqual({ kind: 'shown' });
    expect(shell.showItemInFolder).toHaveBeenLastCalledWith(p);
  });

  it('only shows anything else in its folder, so a click never runs it', async () => {
    // Binary files (an .exe, a zipped .xlsm) aren't read as text.
    const binary = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
    for (const [rel, data] of [['tool.exe', binary], ['macro.xlsm', binary], ['chart.svg', '<svg/>']] as const) {
      const p = write(worktree, rel, data);
      expect(await openWorktreeFile(worktree, rel)).toEqual({ kind: 'shown' });
      expect(shell.showItemInFolder).toHaveBeenLastCalledWith(p);
    }
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it('shows the file in its folder when no app opens it', async () => {
    vi.mocked(shell.openPath).mockResolvedValue('No application is associated');
    const p = write(worktree, 'r.pdf', 'x');
    expect(await openWorktreeFile(worktree, 'r.pdf')).toEqual({ kind: 'shown' });
    expect(shell.showItemInFolder).toHaveBeenCalledWith(p);
  });

  it('opens a folder', async () => {
    fs.mkdirSync(path.join(worktree, 'test-results'));
    expect(await openWorktreeFile(worktree, 'test-results')).toEqual({ kind: 'opened' });
    expect(shell.openPath).toHaveBeenCalledWith(path.join(worktree, 'test-results'));
  });

  it('is missing for a file that is gone or outside the worktree', async () => {
    write(outside, 'r.pdf', 'x');
    expect(await openWorktreeFile(worktree, 'gone.pdf')).toEqual({ kind: 'missing' });
    expect(await openWorktreeFile(worktree, '../elsewhere/r.pdf')).toEqual({ kind: 'missing' });
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });
});

describe('showWorktreeFileInFolder', () => {
  beforeEach(() => { vi.mocked(shell.showItemInFolder).mockClear(); });

  it('shows a file in the worktree, whatever its type', async () => {
    for (const rel of ['r.pdf', 'out/data.csv', 'report/index.html']) {
      const p = write(worktree, rel, 'x');
      expect(await showWorktreeFileInFolder(worktree, rel)).toBe(true);
      expect(shell.showItemInFolder).toHaveBeenLastCalledWith(p);
    }
  });

  it('is false for a file that is gone or outside the worktree', async () => {
    write(outside, 'r.pdf', 'x');
    expect(await showWorktreeFileInFolder(worktree, 'gone.pdf')).toBe(false);
    expect(await showWorktreeFileInFolder(worktree, '../elsewhere/r.pdf')).toBe(false);
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });
});
