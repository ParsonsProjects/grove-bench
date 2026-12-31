import * as memory from './memory.js';
import { archivedCopy, searchMemory } from './memory-search.js';
import { stampUpdatedAt } from '../shared/memory-file.js';
import type { MemoryOperations } from './adapters/types.js';

/**
 * Project memory as a thread's agent works on it through its memory tools.
 * Other threads, the Memory panel, auto-save and compaction change the same
 * files, so an agent may only write over or delete a file as it last saw it:
 * `seen` keeps the text of each file it read or wrote, by memoryPathKey. The
 * thread keeps it while its agent remembers the conversation (see
 * ManagedSession.memorySeen). A file that is different, or that the agent
 * never read, is left alone, and the refusal carries its text: the agent has
 * then seen it, and can bring both together in one more call. A long one it
 * is told to read first.
 */

/** An agent may show the model only the start and end of a long error, and a
 *  file written again from that would lose its middle. */
const MAX_SHOWN_CHARS = 8000;
export function memoryOperationsFor(repoPath: string, seen: Map<string, string>): MemoryOperations {
  /** Throws, for the agent to read, unless the file is as it last saw it. */
  function checkSeen(relativePath: string, action: 'write' | 'delete', content?: string): void {
    const key = memory.memoryPathKey(relativePath);
    const now = memory.readMemoryFile(repoPath, relativePath);
    const had = seen.get(key);
    if (now === null) {
      seen.delete(key);
      if (action === 'delete' || had === undefined) return;
      throw new Error(`Not written: ${relativePath} was deleted since you last saw it, by the user or another thread. Leave it, unless it is still needed: then write it again.`);
    }
    if (now === had || now === content) return;
    const why = had === undefined ? 'exists already and you haven\'t read it' : 'was changed since you last saw it, by the user or another thread';
    if (now.length > MAX_SHOWN_CHARS) {
      throw new Error(action === 'write'
        ? `Not written: ${relativePath} ${why}. Read it with memory_read, keep what still holds in it, add yours, and write the whole file again.`
        : `Not deleted: ${relativePath} ${why}. Read it with memory_read, and delete it again if it should still go.`);
    }
    seen.set(key, now);
    throw new Error(action === 'write'
      ? `Not written: ${relativePath} ${why}. Keep what still holds in it, add yours, and write the whole file again. It now holds:\n\n${now}`
      : `Not deleted: ${relativePath} ${why}. Delete it again if it should still go. It now holds:\n\n${now}`);
  }

  return {
    list: () => memory.listMemoryFiles(repoPath),
    read: (relativePath) => {
      const content = memory.readMemoryFile(repoPath, relativePath);
      if (content !== null) {
        seen.set(memory.memoryPathKey(relativePath), content);
        return content;
      }
      // Its thread went, or it is an old one: say where it is, rather than
      // that there is no such file.
      const copy = archivedCopy(repoPath, relativePath);
      const text = copy && memory.readMemoryFile(repoPath, copy.path);
      if (!copy || text === null) return null;
      return `(This note was archived${copy.archivedAt ? ` on ${copy.archivedAt.slice(0, 10)}` : ''} and is now ${copy.path}. It may be out of date. If you still need it, write it to ${relativePath} again.)\n\n${text}`;
    },
    write: (relativePath, content) => {
      memory.checkMemoryPath(repoPath, relativePath);
      checkSeen(relativePath, 'write', content);
      // Dated here: agents give the date wrong, or leave the old one, which
      // decides the order of the index and when a thread note expires.
      const dated = stampUpdatedAt(content);
      memory.writeMemoryFile(repoPath, relativePath, dated);
      seen.set(memory.memoryPathKey(relativePath), dated);
    },
    delete: (relativePath) => {
      memory.checkMemoryPath(repoPath, relativePath);
      checkSeen(relativePath, 'delete');
      seen.delete(memory.memoryPathKey(relativePath));
      return memory.deleteMemoryFile(repoPath, relativePath);
    },
    search: (query, options) => searchMemory(repoPath, query, options),
  };
}
