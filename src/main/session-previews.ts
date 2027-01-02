/**
 * What the sidebar shows of a closed thread (its first prompt, its last
 * message, whether its last turn failed or was cut off), saved beside the
 * event logs. Every launch asks for all of them, and working one out reads
 * the thread's whole log: 100 threads with 600 MB took the main process two
 * seconds. Each is kept with its log's size and date, so a log written since,
 * by any version, is read again; and with the app's version, so an update
 * that reads logs differently starts afresh.
 */
import { app } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AgentEvent, SessionPreview } from '../shared/types.js';
import { openCutOff } from '../shared/cut-off.js';
import { extractSessionPreview } from './event-search.js';
import { writeFileAtomic } from './json-file.js';
import { logger } from './logger.js';

/** A launch asks for many at once: saved together, this long after one. */
const SAVE_DELAY_MS = 1_000;

/** A thread's preview from its history. `stopped`: no agent is running, so a
 *  turn left unfinished was cut off too. */
export function threadPreview(events: AgentEvent[], stopped: boolean): SessionPreview {
  const preview = extractSessionPreview(events);
  const cutOff = openCutOff(events, stopped);
  return cutOff ? { ...preview, cutOff: { reason: cutOff.reason, ...(cutOff.at !== undefined ? { at: cutOff.at } : {}) } } : preview;
}

interface SavedPreview {
  /** The log it was read from: its date and size. */
  log: string;
  preview: SessionPreview;
}

export class SavedPreviews {
  private loaded: Promise<Map<string, SavedPreview>> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** The save under way, so the next one waits for it. */
  private saving = Promise.resolve();

  /** Where the logs are, once asked for. */
  private folder: string | null = null;

  /** `logsFolder`: where the logs are (known once the app has its data folder). */
  constructor(private readonly logsFolder: () => string) {}

  private get dir(): string {
    return this.folder ??= this.logsFolder();
  }

  private get file(): string {
    return path.join(this.dir, 'previews.json');
  }

  async get(id: string, log: string): Promise<SessionPreview | null> {
    const saved = (await this.all()).get(id);
    return saved?.log === log ? saved.preview : null;
  }

  async set(id: string, log: string, preview: SessionPreview): Promise<void> {
    (await this.all()).set(id, { log, preview });
    this.saveTimer ??= setTimeout(() => void this.save(), SAVE_DELAY_MS);
    (this.saveTimer as { unref?: () => void }).unref?.();
  }

  /** A thread was deleted: nothing of it stays. */
  async forget(id: string): Promise<void> {
    if ((await this.all()).delete(id)) await this.save();
  }

  private all(): Promise<Map<string, SavedPreview>> {
    return this.loaded ??= this.load();
  }

  private async load(): Promise<Map<string, SavedPreview>> {
    try {
      const { app: version, threads } = JSON.parse(await fs.promises.readFile(this.file, 'utf-8')) as { app: string; threads: Record<string, SavedPreview> };
      if (version !== app.getVersion()) return new Map();
      // An older version deletes a thread's log but not its preview.
      const logs = new Set(await fs.promises.readdir(this.dir));
      return new Map(Object.entries(threads).filter(([id]) => logs.has(`${id}.jsonl`)));
    } catch {
      return new Map(); // none yet, or not readable: read from the logs again
    }
  }

  private save(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.saving = this.saving.then(async () => {
      const threads = Object.fromEntries(await this.all());
      await writeFileAtomic(this.file, JSON.stringify({ app: app.getVersion(), threads })).done;
    }).catch((e: unknown) => logger.warn('Could not save the thread previews:', e));
    return this.saving;
  }
}
