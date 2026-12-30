/**
 * Which top-level URLs each Preview page may load.
 *
 * - Your page (the one you drive in the Preview tab): any http(s) site.
 * - The agent's page (driven by its browser tools): local http(s) only
 *   (localhost, 127.x, [::1]), so a prompt-injected page can't send the agent
 *   off to another site.
 * - Both: about:blank, and file:// URLs inside the conversation's worktree.
 *   The agent's page only opens .html/.htm files, so preview_read can't be used
 *   to read files (like .env) that the user's read rules keep from the agent.
 *
 * checkNavigation covers top-level navigations. A local app can still load
 * scripts, fonts and API calls from anywhere, like a normal browser. File
 * loads are the exception (checkFileRequest): a page, frame, image or script
 * from file:// must come from inside the worktree, and whatever a page loads
 * itself must be a web file type, so an HTML file can't read a .env or a key
 * file and send it off. Your page opens any worktree file you ask for.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLocalHttpUrl } from '../shared/preview-url.js';
import { isPathInside } from './agent-utils.js';

export type PreviewAudience = 'user' | 'agent';

export type NavigationCheck = { ok: true } | { ok: false; reason: string };

export function checkNavigation(url: string, audience: PreviewAudience, worktreePath: string): NavigationCheck {
  let u: URL;
  try { u = new URL(url); } catch { return { ok: false, reason: `Not a valid URL: ${url}` }; }

  if (u.href === 'about:blank') return { ok: true };

  if (u.protocol === 'http:' || u.protocol === 'https:') {
    if (audience === 'user' || isLocalHttpUrl(u.href)) return { ok: true };
    return {
      ok: false,
      reason: `The agent's browser only opens local pages (localhost, 127.0.0.1, [::1]) or .html files in this thread's worktree, not ${u.host}.`,
    };
  }

  if (u.protocol === 'file:') {
    const filePath = worktreeFile(u, worktreePath);
    if (!filePath) {
      return { ok: false, reason: `Only files inside this thread's worktree can be opened (${worktreePath}).` };
    }
    if (audience === 'agent' && !/\.html?$/i.test(filePath)) {
      return { ok: false, reason: "The agent's browser only opens .html files from the worktree. Read other files with your file tools." };
    }
    return { ok: true };
  }

  return { ok: false, reason: `${u.protocol.replace(/:$/, '')}: links can't be opened in the preview.` };
}

/** The file a file:// URL points to, if it's inside the worktree. */
function worktreeFile(u: URL, worktreePath: string): string | null {
  let filePath: string;
  try { filePath = fileURLToPath(u); } catch { return null; }
  if (!worktreePath || !isPathInside(path.resolve(worktreePath), path.resolve(filePath))) return null;
  return filePath;
}

/** File types a static page needs: markup, styles, scripts (with their
 *  source maps), WebAssembly, images, fonts, media with its captions. Not .json, .csv or .txt,
 *  which hold keys and data as often as anything a page needs. */
const WEB_FILE = /\.(?:html?|css|m?js|map|wasm|png|jpe?g|gif|svg|webp|avif|apng|jfif|ico|bmp|woff2?|ttf|otf|eot|mp4|m4v|mov|webm|ogv|ogg|opus|mp3|m4a|aac|flac|wav|vtt)$/i;

/** Requests whose content the page can't read as text (Electron's
 *  resourceType). They may follow a link out of the worktree: node_modules
 *  or dist is often linked to the main checkout's. */
const FOLLOWS_LINKS: ReadonlySet<string> = new Set(['stylesheet', 'script', 'image', 'font', 'media']);

/**
 * Whether a file:// request (page, frame, image, script, fetch...) may load.
 * Only files inside the worktree, and only web file types, except the page
 * itself in your page. Pages, frames and fetches go by the real file, so a
 * link with a web name can't stand in for a .env or a file elsewhere.
 * Non-file URLs are not this check's business and pass. `type` is Electron's
 * resourceType. The reasons name the URL only, never where a link leads: a
 * page's console may show them.
 */
export async function checkFileRequest(url: string, audience: PreviewAudience, worktreePath: string, type: string): Promise<NavigationCheck> {
  let u: URL;
  try { u = new URL(url); } catch { return { ok: false, reason: `Not a valid URL: ${url}` }; }
  if (u.protocol !== 'file:') return { ok: true };
  // By name first: a path outside (a UNC share, say) is never touched.
  const filePath = worktreeFile(u, worktreePath);
  if (!filePath) return { ok: false, reason: `Blocked a file outside this thread's worktree: ${url}` };
  const anyType = audience === 'user' && type === 'mainFrame';
  const notWeb: NavigationCheck = {
    ok: false,
    reason: `Blocked a file that isn't a web file (HTML, CSS, scripts, images, fonts, media): ${url}. A page that loads other files, such as .json, needs a dev server.`,
  };
  if (!anyType && !WEB_FILE.test(filePath)) return notWeb;
  if (FOLLOWS_LINKS.has(type)) return { ok: true };
  let root: string;
  let real: string;
  try {
    [root, real] = await Promise.all([fs.promises.realpath(worktreePath), fs.promises.realpath(filePath)]);
  } catch {
    // Not let through for Chromium to report: on Windows it can open names
    // Node can't find (a folder with a trailing dot).
    return { ok: false, reason: `Blocked a file that doesn't exist or can't be read: ${url}` };
  }
  if (!isPathInside(root, real)) return { ok: false, reason: `Blocked a link to a file outside this thread's worktree: ${url}` };
  if (!anyType && !WEB_FILE.test(real)) return notWeb;
  return { ok: true };
}
