/**
 * Grove's own tools for the agent, defined once for every way they reach it:
 * the Claude Code adapter registers them as in-process SDK MCP servers
 * (memory-mcp-server.ts, preview-mcp-server.ts), and agents that can only
 * connect to MCP servers by address get them from grove-mcp-http.ts.
 *
 * Five servers: `grove-memory` (project memory, MemoryOperations),
 * `grove-preview` (the conversation's Preview browser, PreviewOperations),
 * `grove-followups` (work for later threads, FollowUpOperations),
 * `grove-thread` (what was said before the thread's agent had it,
 * ThreadOperations) and `grove-projects` (having the thread work in another
 * of the user's projects too, ProjectOperations).
 */
import { z } from 'zod';
import type { FollowUpOperations, MemoryOperations, PreviewOperations, ProjectOperations, ThreadOperations } from './types.js';
import { DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT, type ArchivedScope as MemorySearchScope, type MemorySearchResult } from '../memory-search.js';
import { groveToolOf, type GroveServerName } from '../../shared/grove-tools.js';
import { ALL_PROJECTS, FOLLOW_UP_LIMITS, followUpEndedBranch, followUpOriginDetail, followUpPriority, isFollowUpOpen, projectName, toFollowUpPriority, type FollowUp, type FollowUpPriority } from '../../shared/follow-ups.js';
import { formatAge } from '../../shared/format-age.js';
import { withoutHidden } from '../../shared/drawn-text.js';

export { groveToolOf, type GroveServerName };

export type GroveToolResult = {
  content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
  isError?: boolean;
};

export interface GroveToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  openWorldHint?: boolean;
}

/** One tool: what the agent sees (name, description, input shape) and what
 *  runs. `args` has been validated against `shape` by the MCP layer; `signal`
 *  aborts when the agent stops waiting for the answer. */
export interface GroveTool {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  run: (args: any, signal?: AbortSignal) => Promise<GroveToolResult>;
  annotations: GroveToolAnnotations;
  /** Words for Claude Code's tool search. */
  searchHint?: string;
}

export interface GroveServer {
  name: GroveServerName;
  /** Told to the agent when it connects. */
  instructions?: string;
  /** Load the tools up front rather than behind the agent's tool search. */
  alwaysLoad?: boolean;
  tools: GroveTool[];
}

/** Grove's tools that run without a prompt in every mode: all of
 *  grove-memory and grove-followups (they only change Grove's own lists),
 *  grove-thread (it only reads what the user agreed to send the agent),
 *  grove-projects (Grove asks the user itself, once per project),
 *  and grove-preview's looking tools: hovering and the device settings only
 *  change what the agent's own page shows. Clicking, typing, pressing keys
 *  and running scripts in the page ask like other actions, since they can
 *  change the app's data. */
const AUTO_ALLOWED: Readonly<Record<GroveServerName, readonly string[]>> = {
  'grove-memory': ['memory_list', 'memory_read', 'memory_search', 'memory_write', 'memory_delete'],
  'grove-preview': ['preview_open', 'preview_screenshot', 'preview_read', 'preview_logs', 'preview_network', 'preview_hover', 'preview_emulate'],
  'grove-followups': ['followup_add', 'followup_list', 'followup_done', 'followup_close'],
  'grove-thread': ['thread_read'],
  'grove-projects': ['project_link'],
};

/** Whether a call is one of Grove's own tools that need no prompt
 *  (AUTO_ALLOWED), from a server Grove gave this agent (`servers`): a call
 *  named for a Grove server Grove didn't start comes from some other server
 *  that took the name, and asks like any other. */
export function isAutoAllowedGroveTool(name: string, servers: ReadonlySet<GroveServerName>): boolean {
  const tool = groveToolOf(name);
  return !!tool && servers.has(tool.server) && AUTO_ALLOWED[tool.server].includes(tool.tool);
}

function text(value: string): GroveToolResult {
  return { content: [{ type: 'text', text: value }] };
}

/** Run a tool body, turning a thrown error into a tool error the agent reads. */
async function guarded(fn: () => Promise<GroveToolResult>): Promise<GroveToolResult> {
  try {
    return await fn();
  } catch (e) {
    return { content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true };
  }
}

/** Exactly one of the given fields must be set. */
function pickOne(fields: Record<string, string | undefined>): string | null {
  const set = Object.entries(fields).filter(([, v]) => typeof v === 'string' && v.trim() !== '');
  if (set.length === 1) return null;
  const names = Object.keys(fields).join(', ');
  return set.length === 0 ? `Give one of: ${names}.` : `Give only one of: ${names}.`;
}

// ─── grove-memory ───

/** Title and description as one line, as the memory index shows them. */
function titleAndDescription(title: string, description: string): string {
  const t = title.replace(/\s+/g, ' ').trim();
  const d = description.replace(/\s+/g, ' ').trim();
  if (!d) return t;
  return `${t}${/[.!?:]$/.test(t) ? '' : '.'} ${d}`;
}

/** What memory_search tells the agent: one entry per hit, best first, an
 *  archived note labelled with where it was and that it may be out of date. */
export function formatMemorySearch(query: string, result: MemorySearchResult, scope: MemorySearchScope): string {
  const { hits } = result;
  const ignored = result.ignored?.length
    ? ` The query was too long, so these weren't searched: ${result.ignored.slice(0, 10).join(', ')}.`
    : '';
  if (hits.length === 0) {
    const where = scope === 'only' ? 'No archived thread note' : 'No memory file';
    const hint = scope === 'exclude' ? ' Archived thread notes were left out.' : '';
    return `${where} matches "${query}".${hint} memory_list shows every file.${ignored}`;
  }
  const total = Math.max(result.total, hits.length);
  const lines = [total > hits.length
    ? `${total} files match "${query}", showing the best ${hits.length}:`
    : `${total} ${total === 1 ? 'file matches' : 'files match'} "${query}":`];
  for (const hit of hits) {
    let label = hit.relativePath;
    if (hit.archived) {
      const updated = hit.updatedAt.slice(0, 10);
      const archived = hit.archived.archivedAt.slice(0, 10);
      const date = updated ? `, last updated ${updated}` : archived ? `, archived ${archived}` : '';
      label += ` (archived thread note, was ${hit.archived.originalPath}${date}, may be out of date)`;
    }
    lines.push(`- ${label}: ${titleAndDescription(hit.title, hit.description)}`);
    if (hit.snippet) lines.push(`  ${hit.snippet}`);
  }
  lines.push(`Read a file with memory_read.${ignored}`);
  return lines.join('\n');
}

export function memoryServer(ops: MemoryOperations): GroveServer {
  return {
    name: 'grove-memory',
    tools: [
      {
        name: 'memory_list',
        description: 'List all memory files for this project',
        shape: {},
        run: async () => text(JSON.stringify(ops.list(), null, 2)),
        annotations: { readOnlyHint: true },
      },
      {
        name: 'memory_read',
        description: 'Read a memory file by relative path',
        shape: {
          path: z.string().describe('Relative path within the memory directory, e.g. "repo/overview.md"'),
        },
        run: ({ path }: { path: string }) => guarded(async () => {
          const content = ops.read(path);
          if (content === null) {
            return { content: [{ type: 'text', text: `File not found: ${path}` }], isError: true };
          }
          return text(content);
        }),
        annotations: { readOnlyHint: true },
      },
      {
        name: 'memory_search',
        description: 'Search this project\'s memory files by the words in their title, description, path and text, best match first. '
          + 'Use it to find a file the memory index doesn\'t list, or a fact when you don\'t know which file holds it. '
          + 'It also searches archived thread notes (old sessions/ notes), which may be out of date: check what they say against the code. '
          + 'Read a hit with memory_read.',
        shape: {
          query: z.string().describe('Words to look for, e.g. "preload ipc timeout". Longer words that start with a word also match ("compact" finds "compaction").'),
          archived: z.enum(['include', 'exclude', 'only']).optional()
            .describe('Archived thread notes: "include" (the default) searches them too, "exclude" leaves them out, "only" searches nothing else.'),
          limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional().describe(`Most files to return: ${DEFAULT_SEARCH_LIMIT} if not given.`),
        },
        run: ({ query, archived, limit }: { query: string; archived?: MemorySearchScope; limit?: number }) => guarded(async () => {
          const result = await ops.search(query, { archived, limit });
          if (result.words.length === 0) {
            return { content: [{ type: 'text', text: `Give words to search for: "${query}" has none once one-letter and common words are left out.` }], isError: true };
          }
          return text(formatMemorySearch(query, result, archived ?? 'include'));
        }),
        annotations: { readOnlyHint: true },
        searchHint: 'find search memory notes keyword',
      },
      {
        name: 'memory_write',
        description: 'Write or update a memory file. Notes about one feature, task or bug go in sessions/, which expire; '
          + 'repo/, conventions/ and architecture/ are for knowledge that lasts. '
          + 'The content replaces the whole file. A file you haven\'t read, or that changed since you did, is left alone and you get its text to bring together with yours.',
        shape: {
          path: z.string().describe('Relative path (must end in .md), e.g. "architecture/ipc.md". '
            + 'Name a plan or thread note after this thread (its branch, say): other threads in the project write to the same folders.'),
          content: z.string().describe('Full file content including YAML frontmatter: title and description (one line, shown in the memory index). updatedAt is set for you'),
        },
        run: ({ path, content }: { path: string; content: string }) => guarded(async () => {
          ops.write(path, content);
          return text(`Written: ${path}`);
        }),
        annotations: { destructiveHint: false },
      },
      {
        name: 'memory_delete',
        description: 'Delete a memory file. One you haven\'t read, or that changed since you did, is left alone and you get its text to check first.',
        shape: {
          path: z.string().describe('Relative path of the file to delete'),
        },
        run: ({ path }: { path: string }) => guarded(async () => {
          const deleted = ops.delete(path);
          return {
            content: [{ type: 'text', text: deleted ? `Deleted: ${path}` : `Not found: ${path}` }],
            isError: !deleted,
          };
        }),
        annotations: { destructiveHint: true },
      },
    ],
  };
}

// ─── grove-followups ───

const PRIORITY_TEXT: Record<FollowUpPriority, string> = {
  high: 'High priority',
  normal: 'Normal priority',
  low: 'Low priority',
};

/** One follow-up as followup_list shows it: its details in full, or cut to
 *  FOLLOW_UP_LIMITS.detailsInList when it lists several. `withProject`
 *  names its project, for a list that isn't only the thread's own. */
function describeFollowUp(f: FollowUp, now: number, full: boolean, withProject = false): string {
  const from = f.fromLabel ? ` in "${f.fromLabel}"${followUpOriginDetail(f)}`
    : f.fromRepoPath ? ` from project ${projectName(f.fromRepoPath)}` : '';
  const project = withProject ? ` Project ${projectName(f.repoPath)}.` : '';
  const lines = [`## ${f.id}: ${f.title}`, `${PRIORITY_TEXT[followUpPriority(f)]}.${project} Added ${formatAge(f.createdAt, { now, long: true })}${from}.`];
  if (f.startedSessionIds?.length) lines.push(`A thread was started from it ${f.startedSessionIds.length === 1 ? 'once' : `${f.startedSessionIds.length} times`}.`);
  const endedBranch = followUpEndedBranch(f);
  const onBranch = endedBranch ? ` on branch ${endedBranch}` : '';
  if (f.doneAt !== undefined) lines.push(`Done ${formatAge(f.doneAt, { now, long: true })}${onBranch}${f.doneNote ? `: ${f.doneNote}` : '.'}`);
  if (f.closedAt !== undefined) lines.push(`Closed without being done ${formatAge(f.closedAt, { now, long: true })}${onBranch}${f.closeReason ? `: ${f.closeReason}` : '.'}`);
  if (f.details) {
    const cut = !full && f.details.length > FOLLOW_UP_LIMITS.detailsInList;
    lines.push('', cut ? `${f.details.slice(0, FOLLOW_UP_LIMITS.detailsInList).trimEnd()}…` : f.details);
  }
  return lines.join('\n');
}

/** `list` with only the latest done and closed ones of each project: a list of
 *  all that are kept could fill an agent's context. */
function withoutOldEnded(list: readonly FollowUp[]): FollowUp[] {
  const ended = new Map<string, number>();
  return list.filter((f) => {
    if (isFollowUpOpen(f)) return true;
    const count = (ended.get(f.repoPath) ?? 0) + 1;
    ended.set(f.repoPath, count);
    return count <= FOLLOW_UP_LIMITS.endedPerProject;
  });
}

/** Whether the store cuts what an agent wrote at `max` (follow-ups.ts). */
const isCut = (written: string | undefined, max: number) => withoutHidden(written ?? '').trim().length > max;

/** What to tell an agent about a note or a reason that was cut. */
function noteCut(written: string | undefined, what: string): string {
  return isCut(written, FOLLOW_UP_LIMITS.note) ? `. Only the first ${FOLLOW_UP_LIMITS.note} characters of your ${what} were kept.` : '';
}

/** Tool bodies, separate from the tool definitions so they can be tested alone. */
export function followUpToolHandlers(ops: FollowUpOperations, now: () => number = Date.now) {
  return {
    add: ({ title, details, priority, project }: { title: string; details?: string; priority?: string; project?: string }) => guarded(async () => {
      const { followUp, existing, raised, sameBranch } = await ops.add({ title, details: details ?? '', priority: toFollowUpPriority(priority), project });
      const level = `${followUpPriority(followUp)} priority`;
      const where = project?.trim() ? ` in project ${projectName(followUp.repoPath)}` : '';
      const titleCut = isCut(title.replace(/\s+/g, ' '), FOLLOW_UP_LIMITS.title);
      // Compared as they are saved, so another that only starts the same counts.
      const sameStart = titleCut
        ? ` Titles are cut to ${FOLLOW_UP_LIMITS.title} characters, and yours is the same up to there: if it is other work, add it with a shorter title.` : '';
      if (raised) return text(`An open follow-up with that title is already listed${where}: ${followUp.id}. It is now ${level}; nothing else was changed.${sameStart}`);
      // Done or closed lately (addFollowUp returns those to an agent too).
      if (existing && !isFollowUpOpen(followUp)) {
        const branchName = followUpEndedBranch(followUp);
        const branch = !branchName ? '' : sameBranch ? ` on this branch (${branchName})` : ` on branch ${branchName}`;
        if (followUp.doneAt !== undefined) {
          const head = `Follow-up ${followUp.id} has that title and was done ${formatAge(followUp.doneAt, { now: now(), long: true })}${branch}${where}. Nothing was added. `;
          if (sameBranch) return text(`${head}If the problem is still there, add a follow-up whose title says what is still wrong, and name ${followUp.id} in its details.${sameStart}`);
          return text(head + `Its work may not be merged into your branch yet, which would leave the problem in your code: tell the user it was done${branchName ? ' there' : ''} instead of adding it again. `
            + `If that work is already in your branch and the problem is still there, add a follow-up whose title says what is still wrong, and name ${followUp.id} in its details.${sameStart}`);
        }
        return text(`Follow-up ${followUp.id} has that title and was closed without being done ${formatAge(followUp.closedAt ?? 0, { now: now(), long: true })}${branch}${where}`
          + `${followUp.closeReason ? ` (${followUp.closeReason})` : ''}. Nothing was added. `
          + (branchName && !sameBranch ? 'If it was closed because it was fixed on that branch, the fix may not be merged into yours yet: tell the user. ' : '')
          + 'Don\'t add it again; if the user wants it back, they can reopen it in Grove Bench\'s Follow-ups drawer.' + sameStart);
      }
      return text(existing
        ? `An open follow-up with that title is already listed${where}: ${followUp.id} (${level}). Nothing was added.${sameStart}`
        : `Added follow-up ${followUp.id} (${level})${where}: ${followUp.title}. `
          + 'The user can start a thread from it in Grove Bench\'s Follow-ups drawer.'
          + (titleCut ? ` The title was cut to ${FOLLOW_UP_LIMITS.title} characters.` : '')
          + (isCut(details, FOLLOW_UP_LIMITS.details) ? ` Only the first ${FOLLOW_UP_LIMITS.details} characters of the details were kept: `
            + 'if the rest matters, add it as another follow-up that names this one.' : ''));
    }),

    list: ({ includeDone, id, project }: { includeDone?: boolean; id?: string; project?: string }) => guarded(async () => {
      const at = now();
      if (id?.trim()) {
        const key = id.trim().toLowerCase();
        // Any project's: ids are unique across them.
        const one = (await ops.list({ includeDone: true, project: ALL_PROJECTS })).find((f) => f.id === key);
        if (!one) throw new Error(`There is no follow-up ${id.trim()}.`);
        return text(describeFollowUp(one, at, true, true));
      }
      const named = project?.trim();
      const found = await ops.list({ includeDone, project: named });
      const list = withoutOldEnded(found);
      if (list.length === 0) {
        const what = includeDone ? 'follow-ups' : 'open follow-ups';
        if (!named) return text(`This project has no ${what}.`);
        return text(named.toLowerCase() === ALL_PROJECTS ? `No project has ${what}.` : `Project ${named} has no ${what}.`);
      }
      const listed = list.map((f) => describeFollowUp(f, at, false, !!named)).join('\n\n');
      const cut = list.some((f) => f.details.length > FOLLOW_UP_LIMITS.detailsInList);
      const older = found.length - list.length;
      return text(listed
        + (older > 0 ? `\n\n${older} more, done or closed before these, not listed.` : '')
        + (cut ? `\n\nDetails longer than ${FOLLOW_UP_LIMITS.detailsInList} characters are cut here; `
          + 'call followup_list with an id to read one in full.' : ''));
    }),

    done: ({ id, note }: { id: string; note?: string }) => guarded(async () => {
      const f = ops.done(id, note);
      if (f.already) return text(`Follow-up ${f.id} was already marked done ${formatAge(f.doneAt ?? 0, { now: now(), long: true })}, so nothing was changed: ${f.title}`);
      return text(`Marked follow-up ${f.id} done: ${f.title}${noteCut(note, 'note')}`);
    }),

    close: ({ id, reason }: { id: string; reason?: string }) => guarded(async () => {
      const f = ops.close(id, reason);
      if (f.doneAt !== undefined) return text(`Follow-up ${f.id} is already done, so it was left as it is: ${f.title}`);
      if (f.already) return text(`Follow-up ${f.id} was already closed ${formatAge(f.closedAt ?? 0, { now: now(), long: true })}, so nothing was changed: ${f.title}`);
      return text(`Closed follow-up ${f.id} without doing it: ${f.title}${noteCut(reason, 'reason')}`);
    }),
  };
}

/** No server instructions: the appended system prompt every agent gets
 *  (followUpsForSystemPrompt) says what follow-ups are and when to add one,
 *  and saying it twice costs tokens on every turn. The limits aren't in the
 *  schema either: a longer title, details or note is cut, not refused. */
export function followUpsServer(ops: FollowUpOperations): GroveServer {
  const run = followUpToolHandlers(ops);
  return {
    name: 'grove-followups',
    tools: [
      {
        name: 'followup_add',
        description: 'Add a follow-up: work for a later thread in this project (or another one, with project), which the user can start from Grove Bench\'s '
          + 'Follow-ups drawer. Use it for work outside what this thread is for that shouldn\'t be lost: a bug you noticed, '
          + 'a refactor or test you left out, something the user said to do later. Not for work you are about to do here. '
          + 'The new thread starts with none of this thread\'s context, so the details must stand alone.',
        shape: {
          title: z.string().min(1).describe(`One line saying what to do, e.g. "Handle an expired token in refreshSession". Cut to ${FOLLOW_UP_LIMITS.title} characters.`),
          details: z.string().optional().describe('What a new thread needs to start: what and why, where (files, functions), what you found, '
            + `and what done looks like. Cut to ${FOLLOW_UP_LIMITS.details} characters.`),
          // Any text, not an enum: a word the store doesn't know makes it
          // normal rather than refusing the whole call and losing the work.
          priority: z.string().optional().describe(
            'How soon it should be picked up: "high", "normal" or "low"; the user can change it. Most follow-ups are "normal" '
            + '(the default, and what any other word means): a bug with a workaround, a missing test, a refactor that would help. '
            + '"high" only for something broken that people will hit, a security or data-loss risk, or something that blocks other '
            + 'work. "low" for tidying and nice-to-haves. Adding one already listed with a higher priority raises its priority.'),
          project: z.string().optional().describe('Add it to another project in Grove Bench instead of this thread\'s: the project\'s name '
            + '(its folder\'s name) or its path. Leave it out for this project.'),
        },
        run: run.add,
        searchHint: 'follow-up later task todo backlog next thread',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      {
        name: 'followup_list',
        description: 'List this project\'s follow-ups (work for later threads), or another project\'s, highest priority first, then oldest first, with the start of their details. '
          + 'Give an id to read one in full, from any project.',
        shape: {
          includeDone: z.boolean().optional().describe('Also list the ones that are done or closed (the most recent ones are kept).'),
          id: z.string().optional().describe('Show only this follow-up, with its details in full, open or not, whatever its project.'),
          project: z.string().optional().describe('List another project\'s instead: its name (its folder\'s name) or its path, '
            + 'or "all" for every project\'s. Leave it out for this project.'),
        },
        run: run.list,
        searchHint: 'list follow-ups later tasks backlog',
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      {
        name: 'followup_done',
        description: 'Mark a follow-up done once this thread has finished its work. Works on any project\'s follow-up.',
        shape: {
          id: z.string().min(1).describe('The follow-up\'s id, e.g. "3fa2c1".'),
          note: z.string().optional().describe(`One or two sentences on what was done, shown to the user. Cut to ${FOLLOW_UP_LIMITS.note} characters.`),
        },
        run: run.done,
        searchHint: 'mark follow-up done complete',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      {
        name: 'followup_close',
        description: 'Close a follow-up that won\'t be done: it isn\'t needed any more (already fixed, or no longer applies), '
          + 'or the user said to drop it. Works on any project\'s follow-up, but close another project\'s only when the user asks. '
          + 'The user can reopen it. For one whose work is finished, use followup_done instead.',
        shape: {
          id: z.string().min(1).describe('The follow-up\'s id, e.g. "3fa2c1".'),
          reason: z.string().optional().describe(`One or two sentences on why it is closed, shown to the user. Cut to ${FOLLOW_UP_LIMITS.note} characters.`),
        },
        run: run.close,
        searchHint: 'close dismiss drop follow-up not needed wont do',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
    ],
  };
}

// ─── grove-preview ───

/** Tool bodies, separate from the tool definitions so they can be tested alone. */
export function previewToolHandlers(ops: PreviewOperations) {
  return {
    open: ({ url, width, height }: { url?: string; width?: number; height?: number }, signal?: AbortSignal) =>
      guarded(async () => text(await ops.open({ url, width, height }, signal))),

    screenshot: (signal?: AbortSignal) => guarded(async () => {
      const shot = await ops.screenshot(signal);
      return {
        content: [
          { type: 'text', text: `Screenshot of ${shot.url} (${shot.width}×${shot.height})` },
          { type: 'image', data: shot.data.toString('base64'), mimeType: shot.mimeType },
        ],
      };
    }),

    read: ({ selector, maxChars }: { selector?: string; maxChars?: number }, signal?: AbortSignal) =>
      guarded(async () => text(await ops.read({ selector, maxChars }, signal))),

    logs: ({ errorsOnly, all }: { errorsOnly?: boolean; all?: boolean }, signal?: AbortSignal) =>
      guarded(async () => text(await ops.logs({ errorsOnly, all }, signal))),

    click: ({ selector, text: label, dialogs }: { selector?: string; text?: string; dialogs?: 'accept' | 'dismiss' }, signal?: AbortSignal) => guarded(async () => {
      const problem = pickOne({ selector, text: label });
      if (problem) throw new Error(problem);
      return text(await ops.click({ selector, text: label }, { dialogs }, signal));
    }),

    type: ({ selector, label, text: value, clear, submit, dialogs }: { selector?: string; label?: string; text: string; clear?: boolean; submit?: boolean; dialogs?: 'accept' | 'dismiss' }, signal?: AbortSignal) =>
      guarded(async () => {
        const problem = pickOne({ selector, label });
        if (problem) throw new Error(problem);
        return text(await ops.type({ selector, label }, value, { clear, submit, dialogs }, signal));
      }),

    hover: ({ selector, text: label }: { selector?: string; text?: string }, signal?: AbortSignal) => guarded(async () => {
      const problem = pickOne({ selector, text: label });
      if (problem) throw new Error(problem);
      return text(await ops.hover({ selector, text: label }, signal));
    }),

    pressKey: ({ key, dialogs }: { key: string; dialogs?: 'accept' | 'dismiss' }, signal?: AbortSignal) =>
      guarded(async () => text(await ops.pressKey(key, { dialogs }, signal))),

    evaluate: ({ script }: { script: string }, signal?: AbortSignal) => guarded(async () => text(await ops.evaluate(script, signal))),

    network: ({ id, filter, include, limit }: { id?: string; filter?: string; include?: 'api' | 'all'; limit?: number }, signal?: AbortSignal) =>
      guarded(async () => text(await ops.network({ id, filter, include, limit }, signal))),

    emulate: ({ colorScheme, reducedMotion, network, cpuSlowdown }: { colorScheme?: 'light' | 'dark' | 'default'; reducedMotion?: boolean; network?: 'none' | 'fast-4g' | 'slow-4g' | '3g' | 'offline'; cpuSlowdown?: number }, signal?: AbortSignal) =>
      guarded(async () => text(await ops.emulate({ colorScheme, reducedMotion, network, cpuSlowdown }, signal))),
  };
}

// ─── grove-thread ───

export function threadServer(ops: ThreadOperations): GroveServer {
  return {
    name: 'grove-thread',
    // The transcript names the tool, so have it there rather than behind
    // tool search. It is one small one, and only after a switch.
    alwaysLoad: true,
    tools: [
      {
        name: 'thread_read',
        description: 'Read messages of this conversation from before the user switched it to you: theirs, and the replies of the agent that had it. '
          + 'You were given a transcript of them, which leaves out the oldest when it is long. Use this for those, by the numbers in the transcript.',
        shape: {
          from: z.number().int().min(1).optional().describe('The first message to read, by its number. Leave it out to start at the first.'),
          to: z.number().int().min(1).optional().describe('The last message to read. Leave it out for as many as fit.'),
          offset: z.number().int().min(0).optional().describe('Where to go on inside message `from`, in characters, when it was too long for one call.'),
        },
        run: (args: { from?: number; to?: number; offset?: number }) => guarded(async () => text(ops.read(args))),
        searchHint: 'earlier messages conversation history transcript before switch',
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
    ],
  };
}

// ─── grove-projects ───

export function projectsServer(ops: ProjectOperations): GroveServer {
  return {
    name: 'grove-projects',
    // The prompt names the tool, so have it there rather than behind tool
    // search. It is one small one.
    alwaysLoad: true,
    tools: [
      {
        name: 'project_link',
        description: 'Have this conversation also work in another project: any git repository on this computer. Call it before you change files in one, '
          + 'when what the user asked for needs that. Reading files there doesn\'t need it. The user is asked, once for each project. If they agree, '
          + 'you get a git worktree of the project made for this conversation, on the same branch name as this one: '
          + 'make every change to the project there, never in its own folder. It can take a few minutes, as dependencies may be installed. '
          + 'For a project you already work in, it says where its worktree is.',
        shape: {
          project: z.string().min(1).describe('The project\'s name, if Grove Bench lists it, or else the full path of its folder.'),
          reason: z.string().max(500).optional().describe('What you need to change there and why, in one short sentence. The user sees it.'),
        },
        run: (args: { project: string; reason?: string }, signal?: AbortSignal) => guarded(async () => text(await ops.link(args.project, args.reason, signal))),
        searchHint: 'work in edit another project repository repo worktree link',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
    ],
  };
}

export function previewServer(ops: PreviewOperations): GroveServer {
  const run = previewToolHandlers(ops);
  return {
    name: 'grove-preview',
    instructions: 'A browser for checking web UI work. It opens local pages only, in this conversation\'s Preview tab in '
      + 'Grove Bench, where the user can watch. After changing a web UI, start its dev server, open the URL with '
      + 'preview_open, then check it with preview_screenshot, preview_read and preview_logs, and try flows with '
      + 'preview_click, preview_type, preview_press_key and preview_hover. To dig deeper: preview_network shows the '
      + 'page\'s requests with their headers and bodies, preview_eval runs JavaScript in the page, and preview_emulate '
      + 'switches dark mode, reduced motion, a slow network or a slow CPU. To look at a local page or an .html file in this worktree, use these tools '
      + 'rather than any other browser: not other browser tools you may have (such as a Playwright or Chrome DevTools '
      + 'MCP server), and not a headless browser started from the shell (a Playwright or Puppeteer script, or npx '
      + 'playwright screenshot). Those run a separate browser outside Grove Bench that the user can\'t see. Running the '
      + 'project\'s own browser tests (such as npx playwright test) is still fine.',
    // Load the tools up front rather than behind tool search, so the agent
    // sees them next to any other browser tools the user has set up (a
    // Playwright MCP server, say) and doesn't reach for those first.
    alwaysLoad: true,
    tools: [
      {
        name: 'preview_open',
        description: 'Open a page in your browser in this conversation\'s Preview tab in Grove Bench, to check UI work in the running app. '
          + 'The user can watch it there. Use this to look at local pages, not other browser tools (such as Playwright\'s browser_navigate) '
          + 'or a headless browser script: those run a separate browser outside Grove Bench that the user can\'t see. '
          + 'Start the dev server first (for example as a background Bash command), then open its URL '
          + 'and use preview_screenshot, preview_read, preview_click, preview_type and preview_logs. '
          + 'Only local pages open: localhost, 127.0.0.1, [::1], or .html files inside this worktree. '
          + 'A path like "/settings" opens on the current page\'s server. Call with no url to reload. '
          + 'The viewport is 1280×800 unless you set width and height (for example 390×844 for a phone).',
        shape: {
          url: z.string().optional().describe('URL to open, e.g. "http://localhost:5173/" or "localhost:3000/login". Omit to reload the current page.'),
          width: z.number().int().min(320).max(2560).optional().describe('Viewport width in CSS pixels.'),
          height: z.number().int().min(240).max(1600).optional().describe('Viewport height in CSS pixels.'),
        },
        run: run.open,
        searchHint: 'open navigate local web page dev server url in browser preview',
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      {
        name: 'preview_screenshot',
        description: 'Take a screenshot of the page open in your Preview browser (see preview_open). Shows the viewport, not the whole scrollable page.',
        shape: {},
        run: (_args, signal) => run.screenshot(signal),
        searchHint: 'screenshot browser preview page ui',
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      {
        name: 'preview_read',
        description: 'Read the visible text of the page open in your Preview browser, plus a list of its links, buttons and form fields '
          + 'with their labels and current values. Cheaper than a screenshot for checking content or finding what to click. '
          + 'Pass a CSS selector to read one part of the page. Includes web components and frames of the page\'s own site, and says what it left out.',
        shape: {
          selector: z.string().optional().describe('CSS selector of the element to read. Omit for the whole page.'),
          maxChars: z.number().int().min(500).max(100000).optional().describe('Maximum characters of text to return (default 20000).'),
        },
        run: run.read,
        searchHint: 'read text of browser preview page',
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      {
        name: 'preview_logs',
        description: 'Console messages, uncaught errors and failed network requests (4xx/5xx responses and connection errors) '
          + 'from the page open in your Preview browser, since you last called this tool.',
        shape: {
          errorsOnly: z.boolean().optional().describe('Only return errors.'),
          all: z.boolean().optional().describe('Return everything kept (the last 300 entries), not just what is new.'),
        },
        run: run.logs,
        searchHint: 'browser console errors network failures',
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      {
        name: 'preview_click',
        description: 'Click an element in the page open in your Preview browser with a real mouse click. Target it with a CSS selector, '
          + 'or with the visible text of a button, link or other clickable element (exact match preferred, then partial). '
          + 'Fails if the element is hidden, disabled or covered by something else, and says so when what is around it got the click. Returns the page URL afterwards and any new errors. '
          + 'An alert or confirm dialog it opens is answered OK unless dialogs is "dismiss"; the result says what it showed.',
        shape: {
          selector: z.string().optional().describe('CSS selector of the element.'),
          text: z.string().optional().describe('Visible text of the element, e.g. "Save".'),
          dialogs: z.enum(['accept', 'dismiss']).optional().describe('How to answer an alert or confirm the click opens: accept (OK, default) or dismiss (Cancel).'),
        },
        run: run.click,
        searchHint: 'click button link in browser preview',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      {
        name: 'preview_type',
        description: 'Type into a form field in the page open in your Preview browser: an input, textarea or editable element, '
          + 'or choose an option in a <select> by its text. Target the field with a CSS selector, or with its label, '
          + 'placeholder, aria-label or name. Replaces the current value unless clear is false. Dates, times, colours and sliders take their value '
          + 'as an input holds it (2024-05-31, 14:30, #ff8800, 40). Says what the field holds when that isn\'t what you typed.',
        shape: {
          selector: z.string().optional().describe('CSS selector of the field.'),
          label: z.string().optional().describe('Label, placeholder, aria-label or name of the field, e.g. "Email".'),
          text: z.string().describe('Text to type, or the option to choose in a <select>. Empty clears the field.'),
          clear: z.boolean().optional().describe('Replace the current value (default true). False adds to the end.'),
          submit: z.boolean().optional().describe('Press Enter afterwards, e.g. to submit a form.'),
          dialogs: z.enum(['accept', 'dismiss']).optional().describe('How to answer an alert or confirm this opens: accept (OK, default) or dismiss (Cancel).'),
        },
        run: run.type,
        searchHint: 'type fill form field in browser preview',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      {
        name: 'preview_press_key',
        description: 'Press a key or key combination in the page open in your Preview browser. It goes to whatever has focus, '
          + 'so click or type into a field first to aim it there. For example Escape to close a dialog, Tab or Shift+Tab to move focus, '
          + 'ArrowDown in a menu, Enter, or Control+A. Put modifiers first, joined by "+": Control, Shift, Alt, Meta. '
          + 'Returns the page URL afterwards and any new errors. An alert or confirm dialog it opens is answered OK unless dialogs is "dismiss".',
        shape: {
          key: z.string().min(1).describe('The key, e.g. "Escape", "Tab", "Shift+Tab", "ArrowDown", "Control+A" or "a".'),
          dialogs: z.enum(['accept', 'dismiss']).optional().describe('How to answer an alert or confirm the key opens: accept (OK, default) or dismiss (Cancel).'),
        },
        run: run.pressKey,
        searchHint: 'press key keyboard shortcut escape tab enter in browser preview',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      {
        name: 'preview_hover',
        description: 'Move the mouse over an element in the page open in your Preview browser, to bring up its tooltip, hover style or hover menu. '
          + 'Then look with preview_screenshot. Target it with a CSS selector, or the visible text of a button, link or other clickable element. '
          + 'The mouse stays there until your next hover or click.',
        shape: {
          selector: z.string().optional().describe('CSS selector of the element.'),
          text: z.string().optional().describe('Visible text of the element, e.g. "Settings".'),
        },
        run: run.hover,
        searchHint: 'hover mouse over tooltip menu in browser preview',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      {
        name: 'preview_network',
        description: 'The network requests of the page open in your Preview browser, oldest first: method, URL, status, type, size and time. '
          + 'Lists page loads, fetch/XHR, WebSocket and EventSource requests and anything that failed; include "all" adds scripts, styles, images and fonts. '
          + 'Pass id to see one request in full: request and response headers and bodies (sign-in, key and token headers and cookie values are hidden). '
          + 'Use it to check what the app sent to its API and what came back. It keeps the last 300 requests. Ones that web workers and service workers make themselves aren\'t listed.',
        shape: {
          id: z.string().optional().describe('A request\'s number from the list, e.g. "12", to see it in full.'),
          filter: z.string().optional().describe('Only requests whose URL contains this, e.g. "/api/".'),
          include: z.enum(['api', 'all']).optional().describe('api (default): pages, fetch/XHR, sockets and failures. all: every request.'),
          limit: z.number().int().min(1).max(300).optional().describe('How many of the newest matching requests to list (default 50).'),
        },
        run: run.network,
        searchHint: 'network requests api fetch xhr response body headers status in browser preview',
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      {
        name: 'preview_eval',
        description: 'Run JavaScript in the page open in your Preview browser, as in the DevTools console, and get the value back. '
          + 'The last expression is the result, await works, a promise it returns is awaited and the console\'s $, $$ and $x are there. '
          + 'Objects come back as JSON, DOM elements as a short tag, and a large result is cut short. Use it to read app state, the DOM '
          + 'or computed styles (getComputedStyle), or to call the page\'s own code. For what they cover, preview_read, preview_click and '
          + 'preview_type are simpler. A script still running or waiting after 30s is stopped or left.',
        shape: {
          script: z.string().min(1).describe('JavaScript to run, e.g. "document.title" or "getComputedStyle(document.querySelector(\'h1\')).fontSize".'),
        },
        run: run.evaluate,
        searchHint: 'run javascript evaluate script console in browser preview page',
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      },
      {
        name: 'preview_emulate',
        description: 'Change how the page open in your Preview browser sees its device: light or dark colour scheme, reduced motion, '
          + 'a slower network (Chrome DevTools\' presets) or offline, and a slower CPU. Only the settings you pass change. They stay until you change '
          + 'them or the page closes. Returns all the current settings; call with nothing to just read them.',
        shape: {
          colorScheme: z.enum(['light', 'dark', 'default']).optional().describe('prefers-color-scheme. default follows Grove Bench\'s theme.'),
          reducedMotion: z.boolean().optional().describe('prefers-reduced-motion: reduce.'),
          network: z.enum(['none', 'fast-4g', 'slow-4g', '3g', 'offline']).optional().describe('Network speed. none removes throttling.'),
          cpuSlowdown: z.number().int().min(1).max(20).optional().describe('Run the page this many times slower, e.g. 4. 1 is normal speed.'),
        },
        run: run.emulate,
        searchHint: 'emulate dark mode color scheme reduced motion slow network offline throttle cpu in browser preview',
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
    ],
  };
}
