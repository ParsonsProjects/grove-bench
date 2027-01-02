import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inBackground } from './background-work.js';
import { gitSettled, gitUnderway, trackGit } from './git-underway.js';
import { runProcess } from './process-host.js';
import { runInAgentHost } from './process-host-run.js';

// Real git and gh, slow to start on a busy Windows machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/** A command that ends when told. */
function command(...args: string[]) {
  let end!: (ok: boolean) => void;
  const run = trackGit(args[0], args.slice(1), new Promise<void>((resolve, reject) => {
    end = (ok) => (ok ? resolve() : reject(new Error('failed')));
  }));
  run.catch(() => {});
  return end;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('git under way at quit', () => {
  // What the test before left is over.
  beforeEach(() => gitSettled());

  it('waits for an action with all its commands, also when one fails', async () => {
    const reset = command('git', 'reset', '--soft', 'main');
    let settled = false;
    const done = gitSettled().then(() => { settled = true; });
    reset(true);
    await wait(0);
    // Between two of its commands.
    expect(gitUnderway()).toBe(true);
    const commit = command('git', 'commit', '-m', 'x');
    await wait(500);
    expect(settled).toBe(false);
    commit(false);
    await done;
    expect(gitUnderway()).toBe(false);
  });

  it("doesn't wait for what the app reads by itself, or what only asks a remote", async () => {
    await inBackground(async () => { command('git', 'status'); });
    command('git', 'fetch', '--prune');
    command('git', 'ls-remote', 'origin');
    command('node', 'build.js');
    expect(gitUnderway()).toBe(false);
  });
});

describe('git run in either host', () => {
  it('is counted until it ends, but not a gh call that only reads', async () => {
    const slow = ['-c', 'alias.slow=!sleep 0.1', 'slow'];
    for (const run of [() => runProcess('git', slow), () => runInAgentHost('git', slow)]) {
      await gitSettled();
      const running = run();
      expect(gitUnderway()).toBe(true);
      await running;
      await gitSettled();
      expect(gitUnderway()).toBe(false);
    }
    const asked = runInAgentHost('gh', ['--version'], { idempotent: true }).catch(() => {});
    expect(gitUnderway()).toBe(false);
    await asked;
  });
});
