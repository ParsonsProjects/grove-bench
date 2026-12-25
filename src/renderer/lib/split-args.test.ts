import { describe, it, expect } from 'vitest';
import { joinArgs, splitArgs } from './split-args.js';

describe('splitArgs', () => {
  it.each([
    ['', []],
    ['  -y   my-server ', ['-y', 'my-server']],
    ['server "C:\\My Files\\" --verbose', ['server', 'C:\\My Files\\', '--verbose']],
    ['--dir="C:\\My Files" x', ['--dir=C:\\My Files', 'x']],
    ['"say ""hi"" now" ""', ['say "hi" now', '']],
    // Quotes that are part of the argument stay.
    ["C:\\Users\\O'Brien {\"a\":1} -y", ["C:\\Users\\O'Brien", '{"a":1}', '-y']],
    // Still being typed.
    ['x "C:\\My Fi', ['x', 'C:\\My Fi']],
  ])('reads %s', (line, args) => {
    expect(splitArgs(line)).toEqual(args);
  });

  it('reads back what joinArgs writes', () => {
    const args = ['-y', 'C:\\My Files\\', '--dir=C:\\My Files', '', '"quoted"', 'a="b"', '{"a": 1}', "O'Brien"];
    expect(splitArgs(joinArgs(args))).toEqual(args);
  });
});
