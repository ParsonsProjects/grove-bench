/**
 * The process host's own process: an Electron utility process that runs git
 * (and the main process's other short commands) for the main process
 * (process-host.ts) and posts back what they printed, or (as the agent host)
 * starts the agents' processes, gh and the claude CLI's calls, streams
 * their input and output, and kills their process trees. Built as its own
 * entry (vite.main.config.mjs).
 *
 * Only execa, Node and the protocol here. A utility process has no `app`, so
 * the main process's modules (the logger, settings) can't load in it.
 */
import { execa } from 'execa';
import {
  HOST_ALIVE, HOST_PING, HOST_READY, isHostRequest, isSpawnRequest, isStdioRequest, runRequest, serializeError, type HostStarted,
} from './process-host-protocol.js';
import { findOnPathOnly, timeFinds } from './process-host-launch.js';
import { createSpawnRunner } from './process-host-spawn.js';
import { killTreeWith } from './process-tree-kill.js';

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;

if (parentPort) {
  const port = parentPort;
  // Commands are found on PATH only, never in the folder they start in.
  findOnPathOnly();
  // How much of each command's launch was execa's PATH search.
  const takeFindMs = timeFinds();
  // A process's tree is killed from here, while this process holds it:
  // taskkill (ps off Windows) starts here too.
  const killTree = (pid: number) => killTreeWith(pid, (file, args, options) => execa(file, args, options));
  const spawns = createSpawnRunner((event) => {
    try {
      port.postMessage(event);
    } catch { /* the main process is going */ }
  }, killTree);
  port.on('message', ({ data }) => {
    if (data === HOST_PING) {
      port.postMessage(HOST_ALIVE);
      return;
    }
    if (isSpawnRequest(data) || isStdioRequest(data)) {
      spawns.handle(data);
      return;
    }
    if (!isHostRequest(data)) return;
    const started = (pid: number, program?: string) => port.postMessage({ type: 'started', id: data.id, pid, program } satisfies HostStarted);
    void runRequest(data, (file, args, options) => execa(file, args, options), undefined, started, takeFindMs, killTree).then((reply) => {
      try {
        port.postMessage(reply);
      } catch (e) {
        // The main process waits for every id, so a reply that can't be
        // sent still gets an answer.
        port.postMessage({ id: data.id, ok: false, error: serializeError(e), launchMs: reply.launchMs, findMs: reply.findMs });
      }
    });
  });
  port.postMessage(HOST_READY);
}
