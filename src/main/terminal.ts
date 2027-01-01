import * as pty from 'node-pty';
import type { IPty } from 'node-pty';
import type { WebContents } from 'electron';
import { IPC, type PtySpawnResult } from '../shared/types.js';
import { logger } from './logger.js';
import { killDescendants } from './process-tree.js';
import type { ShellProgram } from './terminal-shell.js';

/** How much of a shell's output is kept for a view that opens later. */
const KEPT_CHARS = 500_000;

interface PtySession {
  pty: IPty;
  sessionId: string;
  sender: WebContents;
  cwd: string;
  /** The end of what it printed since it started or was cleared. */
  recent: string;
  /** Printed, and not sent yet. */
  unsent: string;
}

/** The last of `text`, from the start of a line. */
function keptEnd(text: string): string {
  if (text.length <= KEPT_CHARS) return text;
  const from = text.length - KEPT_CHARS;
  return text.slice(text.indexOf('\n', from) + 1 || from);
}

export class TerminalManager {
  private sessions = new Map<string, PtySession>();
  /** One per session whose terminal may be opened (openTicket); dropped
   *  when it's closed or deleted, so none outlive their thread. */
  private openTickets = new Map<string, object>();

  /** Spawn a persistent PTY shell for a session. */
  spawnPty(sessionId: string, cwd: string, sender: WebContents, shell: ShellProgram): PtySpawnResult {
    // Kill existing PTY if any (it leaves the map synchronously)
    if (this.sessions.has(sessionId)) {
      void this.killPty(sessionId);
    }

    try {
      const ptyProcess = pty.spawn(shell.file, shell.args, {
        name: 'xterm-256color',
        cols: 80,
        rows: 24,
        cwd,
        env: Object.fromEntries(
          Object.entries({ ...process.env, ...shell.env }).filter((e): e is [string, string] => e[1] != null)
        ),
      });

      const dataChannel = `${IPC.PTY_DATA}:${sessionId}`;
      const exitChannel = `${IPC.PTY_EXIT}:${sessionId}`;

      const session: PtySession = { pty: ptyProcess, sessionId, sender, cwd, recent: '', unsent: '' };
      // Buffer output with 8ms batching to avoid IPC flooding
      let flushTimer: ReturnType<typeof setTimeout> | null = null;

      const flush = () => {
        flushTimer = null;
        // Don't send data if this PTY has been replaced by a new one (restart)
        const current = this.sessions.get(sessionId);
        if (current?.pty !== ptyProcess) return;
        // Drop it when the window is gone too, or a chatty shell (a dev
        // server) would grow it for as long as it runs.
        if (session.unsent && !sender.isDestroyed()) sender.send(dataChannel, session.unsent);
        session.unsent = '';
      };

      ptyProcess.onData((data: string) => {
        session.unsent += data;
        session.recent += data;
        if (session.recent.length > KEPT_CHARS * 2) session.recent = keptEnd(session.recent);
        if (!flushTimer) {
          flushTimer = setTimeout(flush, 8);
        }
      });

      ptyProcess.onExit(({ exitCode, signal }) => {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }

        // Only handle exit if this PTY is still the active one for the session.
        // During restart, a new PTY is already registered under the same sessionId —
        // we must not send stale data or exit events from the old PTY.
        const current = this.sessions.get(sessionId);
        if (current?.pty !== ptyProcess) {
          logger.info(`PTY exited (stale, ignored): session=${sessionId}, code=${exitCode}, signal=${signal}`);
          return;
        }

        // Flush remaining data
        if (session.unsent && !sender.isDestroyed()) {
          sender.send(dataChannel, session.unsent);
          session.unsent = '';
        }
        if (!sender.isDestroyed()) {
          sender.send(exitChannel, exitCode, signal);
        }
        this.sessions.delete(sessionId);
        logger.info(`PTY exited: session=${sessionId}, code=${exitCode}, signal=${signal}`);
      });

      this.sessions.set(sessionId, session);
      logger.info(`PTY spawned: session=${sessionId}, shell=${shell.file}, cwd=${cwd}`);
      return { ok: true };
    } catch (err) {
      const error = (err instanceof Error ? err.message : String(err)) || 'no reason given';
      logger.error(`PTY spawn failed for session ${sessionId}:`, error);
      return { ok: false, error };
    }
  }

  /** Write data to a session's PTY (keystrokes, pasted text, commands). */
  write(sessionId: string, data: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.pty.write(data);
  }

  /** Resize a session's PTY. */
  resize(sessionId: string, cols: number, rows: number): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    try {
      session.pty.resize(cols, rows);
    } catch {
      // Ignore resize errors on dead PTY
    }
  }

  /** Send what the shell printed so far, for a view that has just opened: a
   *  thread's goes when its agent ends, and its shell stays. On the channel
   *  of its output, so nothing is missed or drawn twice. */
  replay(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session || session.sender.isDestroyed()) return;
    session.unsent = '';
    session.sender.send(`${IPC.PTY_DATA}:${sessionId}`, keptEnd(session.recent), true);
  }

  /** Forget what a cleared terminal showed, in ConPTY too. */
  clear(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.recent = '';
    try {
      session.pty.clear();
    } catch {
      // Already dead
    }
  }

  /** Kill a session's PTY and everything started from it (dev servers,
   *  watchers), so their ports and file handles are released. */
  async killPty(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    // Remove from map BEFORE killing so that if onExit fires synchronously
    // during kill(), it won't find this session and won't send a stale exit event.
    this.sessions.delete(sessionId);
    // Children first: once the shell is gone they can't be traced back to it,
    // and on Windows they would keep running.
    const children = await killDescendants(session.pty.pid);
    try {
      session.pty.kill();
    } catch {
      // Already dead
    }
    logger.info(`PTY killed: session=${sessionId}, child processes killed=${children.length}`);
  }

  /** Check if a session has a live PTY. */
  isAlive(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /** Number of live PTYs. */
  get count(): number {
    return this.sessions.size;
  }

  /** Kill all PTYs for cleanup (app quit). */
  async killAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((sessionId) => this.killPty(sessionId)));
  }

  /** Kill PTY for a specific session (conversation close or destroy). A
   *  start still waiting (PTY_SPAWN, for a new thread's worktree) no longer
   *  holds its ticket, so it doesn't open one after this. */
  async killAllForSession(sessionId: string): Promise<void> {
    this.openTickets.delete(sessionId);
    await this.killPty(sessionId);
  }

  /** The session's ticket to open a terminal, until it is closed or
   *  deleted (killAllForSession). */
  openTicket(sessionId: string): object {
    let ticket = this.openTickets.get(sessionId);
    if (!ticket) {
      ticket = {};
      this.openTickets.set(sessionId, ticket);
    }
    return ticket;
  }

  /** Whether `ticket` is still the session's: false once it was closed. */
  holdsTicket(sessionId: string, ticket: object): boolean {
    return this.openTickets.get(sessionId) === ticket;
  }
}

export const terminalManager = new TerminalManager();
