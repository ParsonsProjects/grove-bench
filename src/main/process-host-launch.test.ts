import { describe, it, expect, afterEach } from 'vitest';
import type { SpawnOptions } from 'node:child_process';
import { findOnPath, findOnPathOnly, NO_CWD_LOOKUP, timeFinds } from './process-host-launch.js';

type Parsed = { command: string; args: string[]; options: SpawnOptions; file?: string };

/** A stand-in for cross-spawn's module, whose parse takes `ms` on `clock`. */
function fakeCrossSpawn(clock: { t: number }, ms: number) {
  const target = {
    _parse(this: unknown, command: string, args: readonly string[], options: SpawnOptions): Parsed {
      if (this !== target) throw new Error('called without its module');
      clock.t += ms;
      if (command === 'boom') throw new Error('bad command');
      return { command, args: [...args], options, file: `/bin/${command}` };
    },
  };
  return target;
}

describe('timeFinds', () => {
  it('times each parse through the module, as execa calls it, and leaves what it returns alone', () => {
    const clock = { t: 0 };
    const target = fakeCrossSpawn(clock, 30);
    const take = timeFinds(target, () => clock.t);
    const parsed = target._parse('git', ['status'], { cwd: '/r' });
    expect(parsed).toEqual({ command: 'git', args: ['status'], options: { cwd: '/r' }, file: '/bin/git' });
    expect(take()).toBe(30);
  });

  it('adds up the parses since it was last asked, then starts again from none', () => {
    const clock = { t: 0 };
    const target = fakeCrossSpawn(clock, 20);
    const take = timeFinds(target, () => clock.t);
    expect(take()).toBeUndefined();
    target._parse('git', [], {});
    target._parse('gh', [], {});
    expect(take()).toBe(40);
    expect(take()).toBeUndefined();
  });

  it('times a parse that throws, and still throws', () => {
    const clock = { t: 0 };
    const target = fakeCrossSpawn(clock, 5);
    const take = timeFinds(target, () => clock.t);
    expect(() => target._parse('boom', [], {})).toThrow('bad command');
    expect(take()).toBe(5);
  });
});

/** Files on a stand-in Windows disk, whose names ignore case. */
function disk(...files: string[]) {
  const names = new Set(files.map((f) => f.toLowerCase()));
  return { names, exists: (file: string) => names.has(file.toLowerCase()) };
}

describe('findOnPath', () => {
  const find = (command: string, PATH: string, files: string[], PATHEXT = '.COM;.EXE;.BAT;.CMD') =>
    findOnPath(command, { Path: PATH, PATHEXT }, disk(...files).exists)?.toLowerCase();

  it('takes the first folder on PATH that has it, and there the first extension', () => {
    const files = ['C:\\a\\gh.txt', 'C:\\b\\gh.cmd', 'C:\\b\\gh.exe', 'C:\\c\\gh.exe'];
    expect(find('gh', 'C:\\a;C:\\b;C:\\c', files)).toBe('c:\\b\\gh.exe');
    expect(find('gh', 'C:\\a', files)).toBeUndefined();
  });

  it('never looks in an empty or relative entry, which is a folder of the project it starts in', () => {
    const looked: string[] = [];
    findOnPath('git', { PATH: ';.;bin;.\\tools;C:;C:tools;\\tools;"";C:\\Git\\cmd;', PATHEXT: '.EXE' }, (file) => { looked.push(file); return false; });
    expect(looked).toEqual(['C:\\Git\\cmd\\git.EXE']);
  });

  it('reads quoted folders, with a semicolon in one, network folders and a name with its extension', () => {
    expect(find('git', '"C:\\odd;name\\bin";C:\\b', ['C:\\odd;name\\bin\\git.exe', 'C:\\b\\git.exe'])).toBe('c:\\odd;name\\bin\\git.exe');
    expect(find('git', '\\\\server\\tools', ['\\\\server\\tools\\git.exe'])).toBe('\\\\server\\tools\\git.exe');
    expect(find('where.exe', 'C:\\Windows\\System32', ['C:\\Windows\\System32\\where.exe'])).toBe('c:\\windows\\system32\\where.exe');
    // A file Windows can't run is no match for a name with another dot in it.
    expect(find('my.tool', 'C:\\a', ['C:\\a\\my.tool', 'C:\\a\\my.tool.cmd'])).toBe('c:\\a\\my.tool.cmd');
  });

  it('notices a program installed, moved and removed since it last looked', () => {
    const { names, exists } = disk();
    const look = () => findOnPath('gh', { PATH: 'C:\\old;C:\\new', PATHEXT: '.exe' }, exists);
    expect(look()).toBeUndefined();
    names.add('c:\\old\\gh.exe');
    expect(look()).toBe('C:\\old\\gh.exe');
    names.delete('c:\\old\\gh.exe');
    names.add('c:\\new\\gh.exe');
    expect(look()).toBe('C:\\new\\gh.exe');
  });
});

describe('findOnPathOnly', () => {
  const realPlatform = process.platform;
  const setPlatform = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  afterEach(() => { setPlatform(realPlatform); });

  /** What cross-spawn's parse is asked to find, on a stand-in disk with gh
   *  on PATH, and the parse callers get. */
  function parses(platform: NodeJS.Platform) {
    setPlatform(platform);
    const asked: Array<{ command: string; cwd: unknown }> = [];
    const target = {
      _parse(command: string, args: readonly string[], options: SpawnOptions): Parsed {
        asked.push({ command, cwd: options.cwd });
        return { command, args: [...args], options, file: command };
      },
    };
    findOnPathOnly(target, disk('C:\\bin\\gh.exe').exists);
    return { asked, parse: target._parse };
  }
  const env = { PATH: 'C:\\bin', PATHEXT: '.EXE' };

  it("gives cross-spawn the full path, without the project's folder, which it searches first, and starts the program there", () => {
    const { asked, parse } = parses('win32');
    const parsed = parse('gh', ['pr'], { cwd: 'C:\\wt', env });
    expect(asked).toEqual([{ command: 'C:\\bin\\gh.EXE', cwd: undefined }]);
    expect(parsed).toMatchObject({ command: 'C:\\bin\\gh.EXE', args: ['pr'], options: { cwd: 'C:\\wt' } });
  });

  it("fails a command that isn't on PATH as Node does, rather than have cmd.exe look for it", () => {
    const { asked, parse } = parses('win32');
    expect(() => parse('git', ['status'], { cwd: 'C:\\wt', env })).toThrow(expect.objectContaining({ code: 'ENOENT', message: 'spawn git ENOENT', path: 'git' }));
    expect(asked).toEqual([]);
  });

  it('leaves a path as it is, for a custom agent given by one', () => {
    const { asked, parse } = parses('win32');
    parse('D:\\agents\\mine.cmd', ['--acp'], { cwd: 'C:\\wt', env });
    expect(asked).toEqual([{ command: 'D:\\agents\\mine.cmd', cwd: 'C:\\wt' }]);
  });

  it('has cmd.exe leave its working folder out for what starts, and leaves this process, which the Terminal tab takes its environment from, alone', () => {
    const { parse } = parses('win32');
    const own = { ...process.env };
    expect(parse('gh', [], { env }).options.env).toEqual({ ...env, [NO_CWD_LOOKUP]: '1' });
    // None given means this process's own, not an empty one.
    expect(parse('D:\\agents\\mine.cmd', [], {}).options.env).toEqual({ ...own, [NO_CWD_LOOKUP]: '1' });
    expect(env).not.toHaveProperty(NO_CWD_LOOKUP);
    // Left out for a launch that says so (launchEditor).
    expect(parse('gh', [], { env: { ...env, [NO_CWD_LOOKUP]: undefined } }).options.env?.[NO_CWD_LOOKUP]).toBeUndefined();
    expect({ ...process.env }).toEqual(own);
  });

  it('changes nothing off Windows', () => {
    const { asked, parse } = parses('linux');
    expect(parse('git', [], { cwd: '/wt' }).options).toEqual({ cwd: '/wt' });
    expect(asked).toEqual([{ command: 'git', cwd: '/wt' }]);
  });
});
