import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dir: string;
vi.mock('./logger.js', () => ({ appLogPath: () => path.join(dir, 'grove-bench.log') }));
import { readAppLog } from './app-log.js';

const write = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text);

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-app-log-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('readAppLog', () => {
  it('reads a log that fits whole, and an absent one as empty', async () => {
    expect(await readAppLog()).toEqual({ text: '', more: false });
    write('grove-bench.log', 'one\ntwo\n');
    expect(await readAppLog()).toEqual({ text: 'one\ntwo\n', more: false });
  });

  it('starts a longer one at a line, though the cut falls inside a character', async () => {
    write('grove-bench.log', 'first\nžluťoučký kůň\nlast\n');
    for (let max = 6; max < 25; max++) {
      expect(await readAppLog(max)).toEqual({ text: 'last\n', more: true });
    }
  });

  it('goes on into the file before, after a rotation', async () => {
    write('grove-bench.log', 'new\n');
    write('grove-bench.log.1', 'older\nold\n');
    expect(await readAppLog()).toEqual({ text: 'older\nold\nnew\n', more: false });
    expect(await readAppLog(9)).toEqual({ text: 'old\nnew\n', more: true });
    write('grove-bench.log.2', 'oldest\n');
    expect(await readAppLog()).toEqual({ text: 'older\nold\nnew\n', more: true });
  });
});
