# Memory search: Plan

> **Status: built.** `memory_search` searches memory files and archived thread notes, the memory tools can no longer change or delete Grove's own files, and the Memory panel lists the archive. Not yet tried in the packaged Windows app. The idea came from comparing Grove's memory with [icm](https://github.com/rtk-ai/icm), a memory tool for coding agents. What's left is at the end.

## What it is

A tool, `memory_search`, on the `grove-memory` server. The agent gives it a few words and gets back the memory files that match best: path, title, description and a short snippet for each. It doesn't return whole files: the agent reads the ones it wants with `memory_read`.

It searches the project's memory files and the archived thread notes in `_pruned-sessions/`, which agents couldn't see before.

## Why

Before this, an agent found memory in two ways (`src/main/memory.ts`):

- **The index** in its system prompt: one line per file (path, title, description), up to 16 KB with conventions/. Files past the budget are left out, and the prompt only says how many.
- **`memory_list`**: every file's path, title and description, with no ranking.

Both only show titles and descriptions. A fact in the body of a file whose description doesn't mention it could only be found by reading files one by one. And expired thread notes go to `_pruned-sessions/`, which `listMemoryFiles` skips (it skips every name starting with `_`), so no agent could find them.

Search fixes both, but it only pays off if one of those things happens in real projects. See "Left to do".

## Not in scope

- **Embeddings or vector search.** icm's semantic search downloads a model of about 2 GB on first use ([icm README](https://github.com/rtk-ai/icm)), and it would mean native modules to package for Windows. icm itself reports that keyword recall alone puts a right session in the top 5 for 88.6% of LoCoMo questions (same README, self-reported). Start with keywords and measure.
- **Recalling memory on every prompt.** icm's prompt hook adds up to 5 memories to every prompt, and its docs describe no minimum score ([architecture.md](https://github.com/rtk-ai/icm/blob/main/docs/architecture.md), [default.toml](https://github.com/rtk-ai/icm/blob/main/config/default.toml)). That risks filling prompts with notes that don't help. The agent calls search when it wants to.
- **Other projects' memory**, including linked projects: memory stays the thread's own project's (`docs/linked-projects-plan.md`).
- **A search box in the Memory panel.** Easy to add later on the same function.

## The tool

```
memory_search({ query: string, archived?: 'include' | 'exclude' | 'only', limit?: number })
```

- `query`: words to look for. Punctuation is ignored. No phrase or boolean syntax.
- `archived`: `include` by default. `only` is for "what did we do on X a few months ago".
- `limit`: 8 by default, at most 20.

It runs without a prompt in every mode, like the other memory tools (`AUTO_ALLOWED` in `adapters/grove-tools.ts`), with `readOnlyHint: true`.

What the agent gets back, as text (`formatMemorySearch` in `adapters/grove-tools.ts`):

```
3 files match "preload ipc":
- architecture/ipc.md: IPC bridge. How preload exposes the API to the renderer.
  preload.ts exposes window.api through contextBridge, and every handler…
- conventions/ipc-naming.md: IPC channel names. session:* for threads, memory:* for memory.
  …channels are named <area>:<verb>, so the preload…
- _pruned-sessions/1775001600000-sessions__fix-ipc-timeout.md (archived thread note, was sessions/fix-ipc-timeout.md, last updated 2026-03-02, may be out of date): Fix IPC timeout.
  the timeout came from the preload waiting on…
Read a file with memory_read.
```

When more files match than it shows, the first line says so: `14 files match "preload ipc", showing the best 8:`. An archived note with no `updatedAt` is labelled with the day it was archived (`archived 2026-04-01`), not as its last update. With no match: `No memory file matches "…". memory_list shows every file.` A query with no words left once one-letter and common words are dropped is an error, so the agent tries again.

The system prompt's READING section tells the agent when to use it, and that archived notes may be out of date. The line about files left out of the index names it too.

## How it ranks

A small BM25 search written for this, `src/main/memory-search.ts`, with no new dependency.

**BM25** scores a file for each query word by how often the word appears in it, how rare the word is across all files, and the file's length ([Wikipedia: Okapi BM25](https://en.wikipedia.org/wiki/Okapi_BM25)):

- score = Σ IDF(word) × tf × (k1 + 1) / (tf + k1 × (1 − b + b × length / average length))
- IDF(word) = ln((N − n + 0.5) / (n + 0.5) + 1), where N is the number of files searched and n the number that contain the word. The `+ 1` keeps it above zero.
- k1 = 1.2 and b = 0.75, inside the usual ranges (k1 from 1.2 to 2.0, b = 0.75, same page).

**Fields count differently**, the idea behind BM25F (same page): a word in the title counts 3 times, in the description or path 2 times, in the body once. The weighted counts are added before scoring. An archived note's path is the one it had before it was archived.

**Words** (`searchWords`): accents are dropped, so "cafe" finds "café", letters Unicode doesn't take apart are written plainly (`ß` as `ss`, `ł` as `l`), compatibility forms become ordinary letters (NFKD: full-width `ＮＥＴ`), and the text is normalised to NFC, then split into runs of letters, combining marks and digits in any script (the marks keep Hindi and other scripts with vowel signs whole). Each run is a word in lower case, and so is each part of a camelCase or PascalCase run: `listMemoryFiles` gives `listmemoryfiles`, `list`, `memory`, `files`, and `GitHub` gives `github`, `git`, `hub`. The first version only kept the parts, so a search for "github" never found "GitHub" (the review of the first PR caught it). An acronym's plural also gives the singular (`APIs` gives `api`). Chinese, Japanese and Korean runs also give every pair of characters, so "検索" finds "メモリ検索の仕組み"; a single one of their characters finds every word it is in. Other scripts written without spaces, such as Thai, only match a whole run or, for 4 letters or more, its start: splitting them into words needs a dictionary. One-letter words and a short list of common English words are dropped. Short words like `ipc`, `git` and `pty` stay. Autosave's `topicWords` is left as it was: it wants a 4-letter minimum and drops folder names, so sharing one function would have changed what autosave picks.

**Prefixes**: a query word of 4 letters or more also matches longer words that start with it (`compact` finds `compaction`). The word and its longer matches count as one word, as a stemmer would make them: their counts add up, the longer ones at 0.8, and how rare the word is is measured over the files that have any of them. The first version scored each longer word on its own, and a test showed the flaw: "compaction" in one file outranked "compact" in two, because a rare word scores higher. No stemming, apart from trying a query word without its plural s: a simple stemmer gets English wrong often enough to confuse ranking.

**Other forms**: only when no file has a query word in any of those ways, words that start alike and differ in a short ending stand in for it, at 0.5 (`sameStem`): "queries" finds "query", "настройки" finds "настройка". It is a guess with no list of any language's rules, so it never competes with the word itself.

**Archived notes** score at 0.7 of a live file's score, so a current file wins a close call. Ties go to the newer file.

**Snippets**: the line with the most query words, as plain text, cut to about 200 characters around the first match. The first match is found word by word, as the match was, so "port" doesn't start the snippet inside "support". Only the first 256 KB of a file and 2,000 characters of a line are looked at, so a huge note can't stall the app. Code lines are kept as written. A file that matched only on its title, description or path has no snippet.

The weights (3, 2, 1, 0.8, 0.7) are the starting values. The test set passed with them, so they haven't been tuned.

## Reading archived notes, and keeping them safe

Archived notes are the only copy: compaction backups only hold repo/, conventions/ and architecture/. Each is named `<archive time in ms>-<old path with / as __>`, for example `1775001600000-sessions__fix-ipc-timeout.md` (`archivePrunedNote` in `memory-compact.ts`), with `-2` and so on added when two were archived in the same millisecond.

`validateAndResolvePath` in `memory.ts` used to refuse only `_index.json`, so `memory_write` and `memory_delete` accepted paths in `_pruned-sessions/` and `_compact-backup/`. Now:

- Writing or deleting any path with a folder or file name starting with `_` is refused, with backslashes read as Windows reads them. That covers the panel's own write and delete calls too.
- Reading allows files directly in `_pruned-sessions/` (search hits must be readable), and still refuses every other `_` name.
- The panel deletes an archived note with `deleteArchivedNote`, which only deletes a file directly in `_pruned-sessions/`. Agents have no tool for it.

## The Archived folder

The Memory panel lists the archive under **archived/ (count)**, below the other folders and closed until opened, since it can hold many notes. A note opens read-only, with a line saying where it was, when it was archived, and that agents can find it and may take it as current. Delete is the only button, and asks first, saying it's the only copy.

The list comes from the search index (`listArchivedNotes`), so the panel and search see the same notes. It reloads when the panel opens a project, after a compaction run (which archives expired notes first), and after a delete. If it can't be listed, the folder stays empty rather than putting an error over the panel.

## Speed

The archive is never trimmed. A busy project starts several threads a day, each of which may leave a thread note, so the archive could reach thousands of files in a year. That's an estimate, not a measurement.

The search keeps an index per project: each file's words, as ids into one table of words, with their weighted counts, keyed by path, modified time and size. Each search lists the folders and checks the files without blocking, 64 at a time, and only reads files that changed. Archived notes never change, so after the first search they are almost free. Searches on one project run one after another, so two at once never index a file twice. Snippets are read from disk for the hits only, so the index holds no file text.

**Index memory.** The title, description and date it keeps, and each new word, are copied: V8 keeps a substring of 13 characters or more as a pointer into the string it came from, so without the copy each title kept its whole file in memory. That cost about 65 MB for 3,000 archived notes of 20 KB; with the copy, about 4 MB. Words left in no file (files changed or deleted) stay in the word table until there are over 1,000 of them and they outnumber the live ones; then the table is rebuilt. Indexes are kept for the 8 projects searched most recently.

Measured on 3,000 generated notes of about 3 KB each, with full titles and descriptions, in this Linux container (not on Windows):

| | Time | Longest stretch blocking the event loop |
|---|---|---|
| First search (reads and indexes every file) | about 850 ms | 23 to 36 ms |
| Later search (nothing changed) | about 115 ms | about 15 ms |
| Heap the index adds | about 4 MB | |

The plan said to move the work to a worker thread if the first search took over 50 ms. That measured the wrong thing: what freezes the window is a long stretch without a break, and the work breaks between batches. The longest stretch is far under the 100 ms that the freeze log flags, so there's no worker thread. A test on 3,000 notes guards against reading every file on every search.

Each search writes a line to the performance log: `memory search <project>: <ms> ms, <files> files (<read> read), <words> words, <hits> hits`.

## What changed

| Where | Change |
|---|---|
| `src/main/memory.ts` | `_` paths refused for write and delete; `_pruned-sessions/` readable; `ARCHIVE_DIR`, `isArchivedNotePath`, `deleteArchivedNote`; `parseFrontmatter` exported; system prompt names `memory_search` |
| `src/main/memory-search.ts` (new) | Words, index, BM25, snippets, `listArchivedNotes`, performance log line |
| `src/main/memory-compact.ts` | Uses `memory.ARCHIVE_DIR` |
| `src/main/adapters/types.ts` | `MemoryOperations.search` |
| `src/main/agent-session.ts` | `search` in `memoryOperations` |
| `src/main/adapters/grove-tools.ts` | The tool, `formatMemorySearch`, and `memory_search` in `AUTO_ALLOWED` |
| `src/shared/grove-tools.ts` | `memory_search` in `GROVE_TOOL_NAMES` |
| `src/shared/types.ts` | `ArchivedMemoryNote`, two IPC channels, two API calls |
| `src/main/ipc.ts`, `src/main/preload.ts` | List and delete archived notes |
| `src/renderer/stores/memory.svelte.ts` | `archived`, `loadArchived`, `readArchivedNote`, `deleteArchivedNote` |
| `src/renderer/components/MemoryPanel.svelte` | The Archived folder, its read-only view and delete dialog; the file tree's rows are kit `Button`s; the unlisted files' tooltip names `memory_search` |
| `src/renderer/demo-mock.ts`, `src/renderer/__mocks__/setup.ts` | The new API calls |
| `docs/help/memory.md` | Search and the Archived folder |

## Tests

- `memory.test.ts` (new): write and delete refuse `_` paths, including behind backslashes; read allows `_pruned-sessions/` and nothing else starting with `_`; `deleteArchivedNote` deletes nothing outside the archive, and throws when a note it found can't be deleted (it returns false only when the note is already gone).
- `memory-search.test.ts` (new): splitting words (mixed-case names whole and in parts, Hindi, accents stored apart, Chinese and Japanese pairs), reading archive names, title beating body, prefixes (and that a rarer longer word doesn't outrank the word asked for), archived notes labelled and scored lower, `exclude` and `only`, limits, ties, Grove's other files never searched, the index reading only changed files and dropping deleted ones, two searches at once, snippets (and where a long one starts), the word table rebuilt once most of it is dead, indexes kept for 8 projects, the archive listing, the test set, and the speed test.
- `adapters/grove-tools.test.ts` (new): the tool's text (with the count when there are more matches than it shows, and an archived note's label without `updatedAt`), its errors, and that it passes its options on.
- `adapters/grove-mcp-http.test.ts`: the tool over MCP HTTP, its schema, and a bad `archived` value refused.
- `memory.svelte.test.ts` and `MemoryPanel.svelte.test.ts`: the archive loads with the project, a failure leaves it empty, an answer for a project the panel has left is dropped, a note opens read-only and is deleted only once confirmed, through the archive call, and a delete that fails shows why and keeps the note open.

**The test set** is 21 questions over 18 memory files and 3 archived notes, each with the file that answers it. Every one has the right file in the top 3. I wrote both the files and the questions, so this guards against ranking getting worse. It doesn't show how search does on real memory.

## How we'll know it helps

1. **Is the problem real?** Look at the Memory panel's meter in real projects for files left out of the index, and at the size of the archived/ folder.
2. **In use**: the performance log line, plus how often a `memory_search` is followed by a `memory_read` of one of its hits (`memoryFilesTouched` in `memory-autosave.ts` already finds the reads).

## Decided

- **The Memory panel shows the archive**, read-only with Delete (above).
- **No cap on the archive for search.** The index handles 3,000 notes without stalling the window. Revisit if real archives get much larger.
- **Own code rather than a library.** `fuse.js` is already a dependency, but the renderer uses it to fuzzy-match short strings (file picker, finder, settings), not to rank long notes by word. A search library such as MiniSearch would be a new dependency under the 7-day release-age rule. The BM25 is about 150 lines with its own tests.

## Left to do

- Try it in the packaged Windows app with Claude Code and an ACP agent: that the agent uses the tool when the index doesn't show a file, and how long the first search takes on a real archive.
- Check real projects for files left out of the index and archive sizes (above).
- A search box in the Memory panel, if the archive gets large enough that scrolling it is a chore.

## Sources

- icm: [README](https://github.com/rtk-ai/icm), [architecture.md](https://github.com/rtk-ai/icm/blob/main/docs/architecture.md), [default.toml](https://github.com/rtk-ai/icm/blob/main/config/default.toml), read 2026-12-06. Its benchmark figures are its own.
- BM25 and BM25F: [Wikipedia: Okapi BM25](https://en.wikipedia.org/wiki/Okapi_BM25), read 2026-12-06.
