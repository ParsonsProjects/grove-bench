import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkFileRequest, checkNavigation } from './preview-policy.js';

const worktree = path.resolve('/tmp/grove/wt-abc');
const inside = pathToFileURL(path.join(worktree, 'dist', 'index.html')).href;
const outside = pathToFileURL(path.resolve('/tmp/grove/other/secret.html')).href;
const sibling = pathToFileURL(path.resolve('/tmp/grove/wt-abc-evil/index.html')).href;

describe('checkNavigation', () => {
  it('lets both pages open about:blank', () => {
    expect(checkNavigation('about:blank', 'user', worktree).ok).toBe(true);
    expect(checkNavigation('about:blank', 'agent', worktree).ok).toBe(true);
  });

  it('lets your page open any http(s) site', () => {
    expect(checkNavigation('https://example.com/docs', 'user', worktree).ok).toBe(true);
    expect(checkNavigation('http://localhost:3000/', 'user', worktree).ok).toBe(true);
  });

  it("keeps the agent's page on local hosts", () => {
    expect(checkNavigation('http://localhost:5173/', 'agent', worktree).ok).toBe(true);
    expect(checkNavigation('https://127.0.0.1:8443/', 'agent', worktree).ok).toBe(true);
    const external = checkNavigation('https://example.com/', 'agent', worktree);
    expect(external.ok).toBe(false);
    if (!external.ok) expect(external.reason).toContain('example.com');
    expect(checkNavigation('http://localhost@evil.com/', 'agent', worktree).ok).toBe(false);
  });

  it('allows files inside the worktree only', () => {
    for (const who of ['user', 'agent'] as const) {
      expect(checkNavigation(inside, who, worktree).ok).toBe(true);
      expect(checkNavigation(outside, who, worktree).ok).toBe(false);
      expect(checkNavigation(sibling, who, worktree).ok).toBe(false);
    }
  });

  it("keeps the agent's page to HTML files, so it can't read other files", () => {
    const env = pathToFileURL(path.join(worktree, '.env')).href;
    const upper = pathToFileURL(path.join(worktree, 'docs', 'INDEX.HTM')).href;
    expect(checkNavigation(env, 'agent', worktree)).toMatchObject({ ok: false, reason: expect.stringContaining('.html') });
    expect(checkNavigation(upper, 'agent', worktree).ok).toBe(true);
    expect(checkNavigation(env, 'user', worktree).ok).toBe(true);
  });

  it('refuses file URLs when the worktree is unknown', () => {
    expect(checkNavigation(inside, 'user', '').ok).toBe(false);
  });

  it('refuses other schemes', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,hi', 'vscode://file/x', 'chrome://settings', 'devtools://devtools/x']) {
      expect(checkNavigation(url, 'user', worktree).ok).toBe(false);
      expect(checkNavigation(url, 'agent', worktree).ok).toBe(false);
    }
  });

  it('refuses junk', () => {
    expect(checkNavigation('not a url', 'user', worktree).ok).toBe(false);
  });
});

describe('checkFileRequest', () => {
  let base: string;
  let root: string;
  const file = (...parts: string[]) => pathToFileURL(path.join(root, ...parts)).href;
  const write = (at: string) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, 'x'); };
  const both = ['user', 'agent'] as const;
  /** What a page asks for itself, by Electron's resourceType. */
  const own = ['subFrame', 'xhr', 'object', 'script', 'stylesheet', 'image', 'font', 'media', 'other'];

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-policy-'));
    root = path.join(base, 'wt');
    for (const f of ['index.html', 'app.js', 'style.css', 'img/logo.PNG', 'fonts/a.woff2', 'lib.wasm', 'app.js.map', '.env', 'config/keys.json', 'notes.txt', 'data.csv', 'report.pdf', 'id_rsa']) write(path.join(root, f));
    for (const f of ['page.html', 'lib.js', 'lib.css', 'logo.png', 'a.woff2']) write(path.join(base, 'elsewhere', f));
    // Junctions on Windows, which need no rights; symlinks elsewhere.
    fs.symlinkSync(path.join(base, 'elsewhere'), path.join(root, 'node_modules'), 'junction');
    fs.symlinkSync(path.join(root, 'config'), path.join(root, 'link.html'), 'junction');
    fs.symlinkSync(root, path.join(base, 'wt-link'), 'junction');
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

  it('lets both pages load web files from the worktree', async () => {
    for (const who of both) {
      for (const type of ['mainFrame', ...own]) {
        for (const f of [file('index.html'), file('app.js'), file('style.css'), file('img', 'logo.PNG'), file('fonts', 'a.woff2'), file('lib.wasm'), file('app.js.map')]) {
          expect(await checkFileRequest(f, who, root, type), `${who} ${type} ${f}`).toEqual({ ok: true });
        }
      }
    }
  });

  it('lets both pages load the media and captions a browser plays', async () => {
    for (const ext of ['mp4', 'm4v', 'mov', 'webm', 'ogv', 'ogg', 'opus', 'mp3', 'm4a', 'aac', 'flac', 'wav', 'vtt', 'apng', 'jfif']) {
      for (const who of both) expect(await checkFileRequest(file(`clip.${ext}`), who, root, 'media'), `${who} .${ext}`).toEqual({ ok: true });
    }
  });

  it('blocks files outside the worktree for both pages, e.g. an iframe to ../../.aws/credentials', async () => {
    const secret = pathToFileURL(path.resolve('/home/me/.aws/credentials')).href;
    for (const who of both) {
      for (const type of ['mainFrame', ...own]) {
        expect(await checkFileRequest(secret, who, root, type)).toMatchObject({ ok: false, reason: expect.stringContaining('outside') });
        expect((await checkFileRequest(pathToFileURL(path.join(base, 'wt-evil', 'x.js')).href, who, root, type)).ok).toBe(false);
      }
    }
  });

  it('keeps other files in the worktree from what a page loads itself, in both pages', async () => {
    for (const f of [file('.env'), file('config', 'keys.json'), file('notes.txt'), file('data.csv'), file('report.pdf'), file('id_rsa')]) {
      for (const who of both) {
        for (const type of own) {
          expect(await checkFileRequest(f, who, root, type), `${who} ${type} ${f}`).toMatchObject({ ok: false, reason: expect.stringContaining('needs a dev server') });
        }
      }
      // You can still open one yourself. The agent can't.
      expect((await checkFileRequest(f, 'user', root, 'mainFrame')).ok).toBe(true);
      expect((await checkFileRequest(f, 'agent', root, 'mainFrame')).ok).toBe(false);
    }
  });

  it('goes by the real file for pages, frames and fetches, not the name of a link to it', async () => {
    for (const who of both) {
      for (const type of ['mainFrame', 'subFrame', 'xhr', 'object', 'other']) {
        const outside = await checkFileRequest(file('node_modules', 'page.html'), who, root, type);
        expect(outside, `${who} ${type}`).toMatchObject({ ok: false, reason: expect.stringContaining('link to a file outside') });
        // A page's console may show the reason: it doesn't say where the link leads.
        expect(outside).not.toMatchObject({ reason: expect.stringContaining('elsewhere') });
        // A web name on something that isn't a web file.
        expect((await checkFileRequest(file('link.html'), who, root, type)).ok, `${who} ${type}`).toBe(who === 'user' && type === 'mainFrame');
      }
    }
  });

  it("still loads scripts, styles, images and fonts from a linked node_modules", async () => {
    for (const who of both) {
      for (const [name, type] of [['lib.js', 'script'], ['lib.css', 'stylesheet'], ['logo.png', 'image'], ['a.woff2', 'font']]) {
        expect(await checkFileRequest(file('node_modules', name), who, root, type)).toEqual({ ok: true });
      }
    }
  });

  it('works when the path to the worktree itself goes through a link', async () => {
    const through = path.join(base, 'wt-link');
    expect(await checkFileRequest(pathToFileURL(path.join(through, 'index.html')).href, 'agent', through, 'mainFrame')).toEqual({ ok: true });
  });

  it("blocks a file whose real path can't be read", async () => {
    for (const who of both) {
      expect(await checkFileRequest(file('gone.html'), who, root, 'mainFrame')).toMatchObject({ ok: false, reason: expect.stringContaining("doesn't exist") });
      expect((await checkFileRequest(file('gone.html'), who, path.join(base, 'no-worktree'), 'mainFrame')).ok).toBe(false);
    }
  });

  it('blocks UNC paths (file://server/share)', async () => {
    for (const who of both) {
      expect((await checkFileRequest('file://evil-server/share/x.html', who, root, 'image')).ok).toBe(false);
    }
  });

  it('ignores non-file URLs', async () => {
    expect((await checkFileRequest('http://localhost:5173/app.js', 'agent', root, 'script')).ok).toBe(true);
    expect((await checkFileRequest('https://cdn.example.com/x.js', 'agent', root, 'script')).ok).toBe(true);
  });
});
