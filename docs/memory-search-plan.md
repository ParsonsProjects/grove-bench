# Memory search: Plan

> **Status: plan.** Nothing is built yet. The idea comes from comparing Grove's memory with [icm](https://github.com/rtk-ai/icm), a memory tool for coding agents. The open questions are at the end.

## What it is

A new tool, `memory_search`, on the `grove-memory` server. The agent gives it a few words and gets back the memory files that match best: path, title, description and a short snippet for each. It doesn't return whole files: the agent reads the ones it wants with `memory_read`, as it does today.

It searches the project's memory files and the archived thread notes in `_pruned-sessions/`, which agents can't see today.

## Why

Today an agent finds memory in two ways (`src/main/memory.ts`):

- **The index** in its system prompt: one line per file (path, title, description), up to 16 KB with conventions/. Files past the budget are left out, and the prompt only says how many (`memory.ts:408`).
- **`memory_list`**: every file's path, title and description, with no ranking.

Both only show titles and descriptions. A fact in the body of a file whose description doesn't mention it can only be found by reading files one by one. And expired thread notes go to `_pruned-sessions/`, which `listMemoryFiles` skips (it skips every name starting with `_`), so no agent can find them.

Search fixes both, but it only pays off if one of those things happens in real projects. See open question 1.

## Not in scope

- **Embeddings or vector search.** icm's semantic search downloads a model of about 2 GB on first use ([icm README](https://github.com/rtk-ai/icm)), and it would mean native modules to package for Windows. icm itself reports that keyword recall alone puts a right session in the top 5 for 88.6% of LoCoMo questions (same README, self-reported). Start with keywords and measure.
- **Recalling memory on every prompt.** icm's prompt hook adds up to 5 memories to every prompt, and its docs describe no minimum score ([architecture.md](https://github.com/rtk-ai/icm/blob/main/docs/architecture.md), [default.toml](https://github.com/rtk-ai/icm/blob/main/config/default.toml)). That risks filling prompts with notes that don't help. The agent calls search when it wants to.
- **Other projects' memory**, including linked projects: memory stays the thread's own project's (`docs/linked-projects-plan.md`).
- **A search box in the Memory panel.** Easy to add later on the same function.

## The tool

```
memory_search({ query: string, archived?: 'include' | 'exclude' | 'only', limit?: number })
```

- `query`: words to look for. Punctuation is ignored. No phrase or boolean syntax in v1.
- `archived`: `include` by default. `only` is for "what did we do on X a few months ago".
- `limit`: 8 by default, at most 20.

It runs without a prompt in every mode, like the other memory tools (`AUTO_ALLOWED` in `adapters/grove-tools.ts`), with `readOnlyHint: true`.

What the agent gets back, as text:

```
3 files match "preload ipc":
- architecture/ipc.md: IPC bridge. How preload exposes the API to the renderer.
  …preload.ts exposes window.api through contextBridge, and every handler…
- conventions/ipc-naming.md: IPC channel names. session:* for threads, memory:* for memory.
  …channels are named <area>:<verb>, so the preload…
- _pruned-sessions/1775001600000-sessions__fix-ipc-timeout.md (archived thread note, last updated 2026-03-02, may be out of date): Fix IPC timeout.
  …the timeout came from the preload waiting on…
Read a file with memory_read.
```

With no match: `No memory file matches "…". memory_list shows every file.`

## How it ranks

A small BM25 search written for this, in a new `src/main/memory-search.ts`, with no new dependency.

**BM25** scores a file for each query word by how often the word appears in it, how rare the word is across all files, and the file's length ([Wikipedia: Okapi BM25](https://en.wikipedia.org/wiki/Okapi_BM25)):

- score = Σ IDF(word) × tf × (k1 + 1) / (tf + k1 × (1 − b + b × length / average length))
- IDF(word) = ln((N − n + 0.5) / (n + 0.5) + 1), where N is the number of files and n the number that contain the word. The `+ 1` keeps it above zero.
- k1 = 1.2 and b = 0.75, inside the usual ranges (k1 from 1.2 to 2.0, b = 0.75, same page).

**Fields count differently**, the idea behind BM25F (same page): a word in the title counts 3 times, in the description or path 2 times, in the body once. The weighted counts are added before scoring.

**Words**: lower case, camelCase split (`listMemoryFiles` gives `list`, `memory`, `files`), split on anything that isn't a letter or digit (Unicode-aware, so notes in other languages work), words under 2 letters dropped, and a short list of common English words dropped. `topicWords` in `memory-autosave.ts` does most of this already. It moves to the new file and both use it. It keeps its 4-letter minimum for autosave, because short words like `ipc`, `git` and `pty` matter for search.

**Prefixes**: a query word of 4 letters or more also matches longer words that start with it (`compact` finds `compaction`), at 0.8 of the score of an exact match. No stemming: a simple stemmer gets English wrong often enough to confuse ranking.

**Archived notes** score at 0.7 of a live file's score, so a current file wins a close call. Ties go to the newer file.

**Snippets**: the line with the most query words, cut to about 200 characters around the first match, markdown stripped.

The weights (3, 2, 1, 0.8, 0.7) are starting values to tune against the test set below, not measured.

## Reading archived notes, and keeping them safe

Archived notes are the only copy: they aren't in compaction backups, and the help page says they "stay until you delete them" (`docs/help/memory.md`). Each is named `<archive time in ms>-<old path with / as __>`, for example `1775001600000-sessions__fix-ipc-timeout.md` (`archivePrunedNote` in `memory-compact.ts`).

`validateAndResolvePath` in `memory.ts` only refuses `_index.json`. So, from reading the code, `memory_write` and `memory_delete` already accept paths in `_pruned-sessions/` and `_compact-backup/`. Nothing points agents there today. Search would show them archive paths, so this gets fixed first:

- `memory_write` and `memory_delete` refuse any path with a folder or file name starting with `_`.
- `memory_read` allows `_pruned-sessions/` (search hits must be readable), and still refuses other `_` names.

That change is worth making whether or not search ships.

## Speed

The archive is never trimmed. A busy project starts several threads a day, each of which may leave a thread note, so the archive could reach thousands of files in a year. That's an estimate, not a measurement. Reading and splitting several megabytes on each call in the main process could stall the window.

So the search keeps a cache per project: each file's words and counts, keyed by path, modified time and size. Each call lists the folders and checks the files without blocking, and only reads files that changed. Archived notes never change, so after the first search they are almost free.

Each search writes a line to the performance log (`perfLine`): time, files read, files from cache, hits. If the first search on a large archive takes over about 50 ms, the build moves to a worker thread, as `turn-files` does.

## What changes

| Where | Change |
|---|---|
| `src/main/memory.ts` | `_` paths refused for write and delete; `_pruned-sessions/` readable |
| `src/main/memory-search.ts` (new) | Words, cache, BM25, snippets |
| `src/main/memory-autosave.ts` | `topicWords` moves to `memory-search.ts` |
| `src/main/adapters/types.ts` | `MemoryOperations.search` |
| `src/main/agent-session.ts` | `search` in `memoryOperations` |
| `src/main/adapters/grove-tools.ts` | The tool, and `memory_search` in `AUTO_ALLOWED` |
| `src/shared/grove-tools.ts` | `memory_search` in `GROVE_TOOL_NAMES` (a test keeps the two in step) |
| `src/main/memory.ts` (system prompt) | READING says search finds files left out of the index and archived notes, which may be out of date. The unlisted line names `memory_search` |
| `src/renderer/components/MemoryPanel.svelte` | The unlisted files' tooltip names `memory_search` |
| `docs/help/memory.md` | A short section on search and the archive |

## Tests

- `memory-search.test.ts`: splitting words (camelCase, Unicode, short and common words), title beating body, prefixes, archived notes labelled and scored lower, `archived: 'exclude' | 'only'`, limit, empty or all-common-word query, snippets, the cache reading only changed files, `_compact-backup/` and `_index.json` never searched.
- `memory.test.ts`: write and delete refuse `_` paths; read allows `_pruned-sessions/` and nothing else starting with `_`.
- A speed test on 3,000 generated notes that fails if a cached search takes too long. Generous limit, so it doesn't fail on slow CI.

## How we'll know it helps

1. **Before building**: look at the Memory panel's meter in real projects for files left out of the index, and count the files in `_pruned-sessions/`. If neither is large, ship only the `_` path fix and stop here.
2. **A test set**: about 20 questions written against a fixture memory folder, each with the file that answers it, checked in as a test. Pass mark: the right file in the top 3 for most of them. This is also where the weights get tuned.
3. **In use**: the performance log line, plus how often a `memory_search` is followed by a `memory_read` of one of its hits (`memoryFilesTouched` in `memory-autosave.ts` already finds the reads).

## Steps

1. Refuse `_` paths for write and delete, allow reading `_pruned-sessions/`, with tests. Ships alone.
2. `memory-search.ts` with the cache and its tests.
3. The tool, the names and the auto-allow list.
4. System prompt, panel tooltip, help page.
5. Speed test and the performance log line.
6. The test set, then tune the weights.

## Open questions

1. **Is the problem real?** Step 1 of "How we'll know it helps" answers this. If nothing overflows and the archive is small, search is code without a payoff.
2. **Should the Memory panel show the archive?** Agents will be able to find archived notes that the panel doesn't show, so a person can't see or remove what the agent finds. A read-only "Archived" folder in the panel with Delete would close that gap.
3. **Should the archive have a cap for search**, for example the newest 2,000 notes, or is the cache enough? Decide after the speed test.
4. **Own code or a library?** `fuse.js` is already a dependency, but the renderer uses it to fuzzy-match short strings (file picker, finder, settings), not to rank long notes by word. A search library such as MiniSearch is the other option. I haven't evaluated it, and it would be a new dependency under the 7-day release-age rule. About 150 lines of BM25 we own and test seems simpler.

## Sources

- icm: [README](https://github.com/rtk-ai/icm), [architecture.md](https://github.com/rtk-ai/icm/blob/main/docs/architecture.md), [default.toml](https://github.com/rtk-ai/icm/blob/main/config/default.toml), read 2026-12-06. Its benchmark figures are its own.
- BM25 and BM25F: [Wikipedia: Okapi BM25](https://en.wikipedia.org/wiki/Okapi_BM25), read 2026-12-06.
