import { describe, it, expect } from 'vitest';
import type { CaptureResult } from 'posthog-js';
import { CRASH_TEXT_MAX, crashText, filterEvent } from './analytics-filter.js';

describe('crashText', () => {
  it('cuts paths to the file name', () => {
    const cases: [string, string][] = [
      ["open 'C:\\clients\\Acme Secret\\repo\\.env'", "open '.env'"],
      ['open C:\\clients\\Acme Secret\\repo\\notes.md now', 'open notes.md now'],
      ['open C:/clients/Acme Secret/x.ts:3', 'open x.ts:3'],
      ["rename 'C:\\a b\\x.json' -> 'C:\\O'Brien\\y.json'", "rename 'x.json' -> 'y.json'"],
      ['read \\\\srv\\share\\Acme\\x.ts', 'read x.ts'],
      ['read \\\\wsl$\\Ubuntu\\home\\jo\\acme\\x.ts', 'read x.ts'],
      ['read \\\\?\\C:\\Users\\jo\\x.js', 'read x.js'],
      ['read /home/jo/acme corp/x.ts:3:4', 'read x.ts:3:4'],
      ['read ~/acme/x.js', 'read x.js'],
      ["pathspec 'src/acme/x.ts' did not match", "pathspec 'x.ts' did not match"],
      ['file:///C:/Users/Jo%20Smith/app/index-D4fG5hJkLmNoPqRs.js', 'index-D4fG5hJkLmNoPqRs.js'],
    ];
    for (const [text, expected] of cases) expect(crashText(text), text).toBe(expected);
  });

  it("leaves out a path's last part when it may be a folder", () => {
    expect(crashText("cwd 'C:\\clients\\Acme Secret' not found")).toBe("cwd '<path>' not found");
    expect(crashText('cwd C:\\clients\\Acme Secret not found')).toBe('cwd <path>');
    expect(crashText('C:\\clients\\Acme Secret has no package.json')).toBe('<path>');
    expect(crashText('\\\\wsl.localhost\\Ubuntu\\home\\jo\\acme')).toBe('<path>');
  });

  it('leaves out quoted text, but not names in code', () => {
    expect(crashText("Unexpected token 'h', \"here is my prompt\"... is not valid JSON")).toBe("Unexpected token 'h', \"<text>\"... is not valid JSON");
    expect(crashText('Unexpected token in "here is a prompt that can\'t end')).toBe('Unexpected token in "<text>"');
    expect(crashText("Cannot read properties of undefined (reading 'title')")).toBe("Cannot read properties of undefined (reading 'title')");
    expect(crashText("It can't open the users' list")).toBe("It can't open the users' list");
  });

  it("keeps a quoted word only where it's a name from code, not one of the user's", () => {
    expect(crashText('Branch "acme-merger" not found')).toBe('Branch "<text>" not found');
    expect(crashText("No project named 'AcmeSecret'")).toBe("No project named '<text>'");
    for (const text of [
      "Cannot set properties of null (setting 'open')", "No handler registered for 'git:push'",
      "Failed to execute 'insertBefore' on 'Node': the node is not a child of this node.",
      "Cannot destructure property 'id' of undefined",
    ]) expect(crashText(text), text).toBe(text);
  });

  it('says which Svelte error it was', () => {
    expect(crashText('Uncaught Error: https://svelte.dev/e/effect_update_depth_exceeded')).toBe('Uncaught Error: svelte:effect_update_depth_exceeded');
    // Only Svelte's own address.
    expect(crashText('https://svelte.dev.acme.test/e/x_y')).toBe('<path>');
  });

  it("leaves out a command's arguments and all but the first line", () => {
    expect(crashText('Command failed with exit code 128: git commit -m Acme\n\nfatal: Acme')).toBe('Command failed with exit code 128: <command>');
    expect(crashText("Error invoking remote method 'git:push': Error: Command timed out after 30 milliseconds: git push acme"))
      .toBe("Error invoking remote method 'git:push': Error: Command timed out after 30 milliseconds: <command>");
  });

  it('leaves out addresses, ids and keys, and cuts long text', () => {
    expect(crashText('fetch https://me:tok@github.com/acme/app.git')).toBe('fetch <path>');
    expect(crashText('mail jo@acme.example now')).toBe('mail <address> now');
    expect(crashText('thread 653745d8-cc64-5f55-931d-eddae9865e9b gone')).toBe('thread <id> gone');
    expect(crashText('key sk-ant-api03-FAKEFAKE1234567890 refused')).toBe('key <id> refused');
    expect(crashText('word '.repeat(200))).toHaveLength(CRASH_TEXT_MAX);
  });

  it('leaves the rest of a stack alone', () => {
    for (const text of ['Object.open', 'async Promise.all (index 0)', 'web:javascript', 'node:internal/process/task_queues', '?']) {
      expect(crashText(text)).toBe(text);
    }
  });
});

describe('filterEvent', () => {
  const event = (properties: Record<string, unknown>, rest: Partial<CaptureResult> = {}) =>
    ({ uuid: 'u', event: 'app_launched', properties, ...rest });

  it('drops any property that holds an address or a path, whatever it is called', () => {
    const kept = {
      token: 'phc_x', distinct_id: '0191', mode: 'new', withPrompt: true, $timezone: 'Europe/London', $screen_width: 800,
      $raw_user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
    };
    const page = 'file:///C:/Users/jo/AppData/Local/Programs/grove-bench/index.html';
    expect(filterEvent(event({
      ...kept, $current_url: page, $pathname: '/C:/Users/jo/index.html', $host: '', $referrer: '$direct',
      $something_new: page, $nested: { entry: [page] }, $folder: 'C:\\Users\\jo', $share: '\\\\srv\\share', $home: '~/acme',
    }))?.properties).toEqual(kept);
  });

  it("does the same for the person's properties, and passes a dropped event on", () => {
    const page = { $initial_current_url: 'file:///C:/Users/jo/x.html', $os: 'Windows' };
    expect(filterEvent(event({}, { $set: page, $set_once: page }))).toMatchObject({ $set: { $os: 'Windows' }, $set_once: { $os: 'Windows' } });
    expect(filterEvent(event({}, { $set_once: page }))?.$set_once).not.toHaveProperty('$initial_current_url');
    expect(filterEvent(null)).toBeNull();
  });
});
