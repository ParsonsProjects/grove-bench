import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isReadOnlyBashCommand, isReadOnlyToolCall } from './read-only-tools.js';

// Platform-neutral worktree root for path-scoping tests.
const CWD = path.resolve('/work/tree');
/** A path as a command on Windows gives it to bash. */
const slashed = (p: string) => p.replace(/\\/g, '/');

describe('isReadOnlyToolCall', () => {
  it('allows pure read tools with worktree-relative paths', () => {
    expect(isReadOnlyToolCall('Read', { file_path: 'src/a.ts' }, CWD)).toBe(true);
    expect(isReadOnlyToolCall('Read', { file_path: path.join(CWD, 'src', 'a.ts') }, CWD)).toBe(true);
    expect(isReadOnlyToolCall('Grep', { pattern: 'x' }, CWD)).toBe(true);
    expect(isReadOnlyToolCall('Grep', { pattern: 'x', path: 'src' }, CWD)).toBe(true);
    expect(isReadOnlyToolCall('Glob', { pattern: '**/*.ts' }, CWD)).toBe(true);
    expect(isReadOnlyToolCall('TodoRead', {}, CWD)).toBe(true);
  });

  it('rejects read tools reaching outside the worktree', () => {
    expect(isReadOnlyToolCall('Read', { file_path: path.resolve('/etc/passwd') }, CWD)).toBe(false);
    expect(isReadOnlyToolCall('Read', { file_path: '../../secrets.txt' }, CWD)).toBe(false);
    expect(isReadOnlyToolCall('Grep', { pattern: 'key', path: path.resolve('/home/user') }, CWD)).toBe(false);
    expect(isReadOnlyToolCall('Glob', { pattern: '*', path: '..' }, CWD)).toBe(false);
    // Without a known cwd, any explicit path prompts.
    expect(isReadOnlyToolCall('Read', { file_path: 'src/a.ts' })).toBe(false);
  });

  it('rejects network-fetch tools (exfiltration channel)', () => {
    expect(isReadOnlyToolCall('WebFetch', { url: 'https://example.com' }, CWD)).toBe(false);
    expect(isReadOnlyToolCall('WebSearch', { query: 'svelte 5 runes' }, CWD)).toBe(false);
  });

  it('rejects mutating tools', () => {
    expect(isReadOnlyToolCall('Edit', {}, CWD)).toBe(false);
    expect(isReadOnlyToolCall('Write', {}, CWD)).toBe(false);
    expect(isReadOnlyToolCall('NotebookEdit', {}, CWD)).toBe(false);
    expect(isReadOnlyToolCall('ExitPlanMode', { plan: 'x' }, CWD)).toBe(false);
    expect(isReadOnlyToolCall('mcp__foo__bar', {}, CWD)).toBe(false);
  });

  it('classifies Bash by its command string', () => {
    expect(isReadOnlyToolCall('Bash', { command: 'git status' }, CWD)).toBe(true);
    expect(isReadOnlyToolCall('Bash', { command: 'git push origin main' }, CWD)).toBe(false);
    expect(isReadOnlyToolCall('Bash', {}, CWD)).toBe(false);
    expect(isReadOnlyToolCall('Bash', { command: 42 }, CWD)).toBe(false);
  });
});

describe('isReadOnlyBashCommand — git', () => {
  it('allows read-only git subcommands', () => {
    for (const cmd of [
      'git status',
      'git log --oneline -20',
      'git log main..dev',
      'git diff HEAD~1',
      'git show abc123',
      'git blame src/a.ts',
      'git rev-parse HEAD',
      'git ls-files',
      'git ls-remote origin',
      'git fetch origin',
      'git reflog',
      'git describe --tags',
      `git -C ${slashed(CWD)} status`,
      'git --no-pager log -5',
      'git reflog show main',
      'git log --format="%h %s" --since="2 weeks ago"',
      'git diff --stat --no-ext-diff -- src',
      "git show 'HEAD@{1}:src/a.ts'",
    ]) {
      expect(isReadOnlyBashCommand(cmd, CWD), cmd).toBe(true);
    }
  });

  it('rejects mutating git subcommands', () => {
    for (const cmd of [
      'git push',
      'git push --force origin main',
      'git commit -m "x"',
      'git add .',
      'git checkout -b feat',
      'git merge main',
      'git rebase main',
      'git reset --hard HEAD~1',
      'git clean -fd',
      'git stash',
      'git stash pop',
      'git cherry-pick abc',
      'git worktree add ../x',
      'git remote add origin url',
      'git config user.name foo',
    ]) {
      expect(isReadOnlyBashCommand(cmd, CWD), cmd).toBe(false);
    }
  });

  it('rejects config/exec injection through global options', () => {
    expect(isReadOnlyBashCommand('git -c core.fsmonitor=./payload.sh status', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git -c core.pager=payload log', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git --config-env=core.pager=X status', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git --exec-path=./evil status', CWD)).toBe(false);
  });

  it('rejects exec/write flags on read subcommands', () => {
    expect(isReadOnlyBashCommand('git fetch --upload-pack=./payload.sh origin', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git grep -Opayload pattern', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git grep --open-files-in-pager=payload x', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git log --output=log.txt', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git diff --ext-diff', CWD)).toBe(false);
  });

  it('restricts fetch/ls-remote to configured remote names (no ad-hoc URLs)', () => {
    expect(isReadOnlyBashCommand('git fetch origin main', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git fetch https://evil.com/repo', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git ls-remote https://evil.com/?d=secret', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git fetch git@evil.com:x/y.git', CWD)).toBe(false);
  });

  it('allows list forms of branch/tag but rejects create/delete forms', () => {
    expect(isReadOnlyBashCommand('git branch', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git branch -a', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git branch --list "feat/*"', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git branch new-feature', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git branch -d old', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git branch -m a b', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git tag', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git tag -l "v*"', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git tag v1.0.0', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git tag -d v1.0.0', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git tag -a v1 -m msg', CWD)).toBe(false);
  });

  it('allows read-only remote/stash/config/worktree forms only', () => {
    expect(isReadOnlyBashCommand('git remote -v', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git remote show origin', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git remote set-url origin x', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git stash list', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git config --get user.name', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git worktree list', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git worktree remove x', CWD)).toBe(false);
  });
});

describe('isReadOnlyBashCommand — general commands', () => {
  it('allows plain read commands', () => {
    for (const cmd of ['ls -la', 'cat package.json', 'pwd', 'grep -rn foo src', 'rg "TODO" src', 'wc -l file.txt', 'printf "%s\\n" a', "jq '.scripts.environment' package.json", 'find src -name "*.ts"']) {
      expect(isReadOnlyBashCommand(cmd, CWD), cmd).toBe(true);
    }
  });

  it('rejects mutating or unknown commands', () => {
    for (const cmd of ['rm -rf x', 'del file', 'mv a b', 'cp a b', 'mkdir x', 'touch x', 'npm install', 'npm publish', 'node script.js', 'curl https://x', 'sed -i s/a/b/ f']) {
      expect(isReadOnlyBashCommand(cmd, CWD), cmd).toBe(false);
    }
  });

  it('rejects commands that execute or write through allowlisted names', () => {
    // env CMD executes CMD; awk system() executes; sort -o / tree -o write.
    expect(isReadOnlyBashCommand('env rm -rf x', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('awk \'BEGIN{system("rm -rf x")}\'', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('sort -o out.txt in.txt', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('tree -o out.txt', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('find . -exec rm {} \\;', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('find . -execdir rm {} \\;', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('find . -delete', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('find . -fprintf log %p', CWD)).toBe(false);
  });

  it('rejects reads outside the worktree', () => {
    expect(isReadOnlyBashCommand('cat C:\\Users\\x\\.ssh\\id_rsa', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('cat /c/Users/x/.ssh/id_rsa', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('cat /etc/passwd', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('cat ~/.ssh/id_rsa', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('cat ../../secrets.txt', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('grep key ../other-repo/.env', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('git -C C:\\other\\repo status', CWD)).toBe(false);
    // No cwd known → any absolute path prompts.
    expect(isReadOnlyBashCommand('cat /etc/passwd')).toBe(false);
    // Absolute path inside the worktree stays fine.
    expect(isReadOnlyBashCommand(`cat ${path.join(CWD, 'package.json')}`, CWD)).toBe(true);
  });

  it('allows chains only when every segment is read-only', () => {
    expect(isReadOnlyBashCommand('git status && git log --oneline -5', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git log --oneline | head -5', CWD)).toBe(true);
    expect(isReadOnlyBashCommand(`cd ${slashed(CWD)}/src; ls`, CWD)).toBe(true);
    expect(isReadOnlyBashCommand('git status && git push', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('ls; rm -rf x', CWD)).toBe(false);
  });

  it('rejects redirection and command substitution wholesale', () => {
    expect(isReadOnlyBashCommand('git log > log.txt', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('echo hi >> file', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('echo $(rm -rf x)', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('echo `rm x`', CWD)).toBe(false);
    // Fail-safe over-rejection: a literal ">" in quotes still prompts.
    expect(isReadOnlyBashCommand('grep ">" file.xml', CWD)).toBe(false);
  });

  it('allows read-only gh and npm forms only', () => {
    expect(isReadOnlyBashCommand('gh pr view 12', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('gh pr list', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('gh issue list', CWD)).toBe(true);
    expect(isReadOnlyBashCommand('gh pr create -t x', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('gh pr merge 12', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('gh api repos/x/y -X DELETE', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('npm --version', CWD)).toBe(true);
    // The registry, which the project's .npmrc can name. npm looks for its
    // own updates there whatever it runs.
    for (const cmd of ['npm ls', 'npm list', 'npm root', 'npm prefix']) expect(isReadOnlyBashCommand(cmd, CWD), cmd).toBe(false);
    expect(isReadOnlyBashCommand('npm view zod version', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('npm help x --viewer=browser --browser=./x.sh', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('npm run build', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('node --version', CWD)).toBe(true);
  });

  it('rejects empty or non-string input', () => {
    expect(isReadOnlyBashCommand('', CWD)).toBe(false);
    expect(isReadOnlyBashCommand('   ', CWD)).toBe(false);
  });
});

describe('isReadOnlyBashCommand reads words as the shell does', () => {
  const refused = (commands: string[]) => {
    for (const cmd of commands) expect(isReadOnlyBashCommand(cmd, CWD), cmd).toBe(false);
  };
  const allowed = (commands: string[]) => {
    for (const cmd of commands) expect(isReadOnlyBashCommand(cmd, CWD), cmd).toBe(true);
  };

  it('refuses a command inside another', () => {
    refused(['cat <(node payload.js)', 'cat < file', 'diff <(ls) a', 'cat </etc/passwd']);
  });

  it('refuses variables and braces, which can stand for anything', () => {
    refused(['cat $HOME/.ssh/id_rsa', 'cat "$HOME/.npmrc"', 'cat ${HOME}/x', 'find v -{delete,x}', 'git fetch "$KEY"']);
    allowed(["grep 'foo$' src/a.ts", "jq '{a: .b}' package.json", "git log --format='%H {x}'"]);
  });

  it('sees flags through quotes and backslashes', () => {
    refused([
      'find v "-delete"', "find v '-delete'", 'find v -"del"ete', 'find v \\-delete', 'find v -del\\ete',
      "git diff '--output=package.json'", 'git log "--output=x"', 'git grep "-Onode" x', 'git diff \\--output=x',
    ]);
  });

  it('refuses words the shell may fill with a file named like a flag', () => {
    refused(['find *', 'git diff *.ts', 'rg foo *', 'find v -del*', 'uniq *.txt']);
    allowed(['ls *.ts', 'cat src/*.ts', 'find src -name "*.ts"', 'git diff "*.ts"']);
  });

  it('ends a word only where bash does', () => {
    // Bash runs `ls\u00a0docs/x` as one name: a program in a folder "ls\u00a0docs".
    refused(['ls\u00a0docs/readme', 'ls\rdocs/readme', 'ls\u2003docs/readme', 'ls\u000bdocs', 'git\u00a0status', 'ls\ufeffx/y']);
    allowed(['ls\tdocs', 'ls  docs', "grep 'a\u00a0b' src/a.ts"]);
  });

  it('refuses quotes and words it can\'t place', () => {
    refused(['cat "a', "cat 'a", 'cat "a\\" b"', 'cat a\\ b', 'git branch foo # --list', 'cat a\\']);
  });

  it('checks paths however they are written', () => {
    refused([
      'cat ""/etc/passwd', "cat '/etc/passwd'", 'cat \\/etc/passwd', 'cat .\\./secret', 'cat "..//x"', 'cat ~root/x', "cat '~/x'",
      'grep -f/etc/passwd x', 'findstr /G:C:\\Users\\x a', 'cat C:secret', 'ls /', 'grep -r key /', 'ls /home', 'cat //host/share/x',
    ]);
    allowed([`cat "${path.join(CWD, 'package.json')}"`, 'cat src/a.ts', 'cat "a file.txt"']);
    // In bash these are folders at the root of the disk.
    refused(['dir /etc', 'dir /b', 'findstr /s foo a.txt']);
  });
});

describe('isReadOnlyBashCommand: flags that run or write', () => {
  const refused = (commands: string[]) => {
    for (const cmd of commands) expect(isReadOnlyBashCommand(cmd, CWD), cmd).toBe(false);
  };
  const allowed = (commands: string[]) => {
    for (const cmd of commands) expect(isReadOnlyBashCommand(cmd, CWD), cmd).toBe(true);
  };

  it('in plain commands', () => {
    refused([
      'rg --pre ./x.sh a', 'rg --pre=./x.sh a', 'rg --hostname-bin=./x a', 'rg -iz a',
      'uniq a.txt package.json', 'less -o out a', 'file -C -m magic', 'date -s 2020-01-01', 'date 01010000', 'hostname evil',
      'cd', 'cd -', 'cd src', 'printenv',
      'printf -v PATH ./tools; ls', "printf '-v' HOME x", 'printf * x',
    ]);
    allowed(['rg --pretty foo src', 'uniq -c a.txt', 'cat a.txt | uniq', 'file a.bin', 'date +%s', 'hostname']);
  });

  it('in git, shortened ones too', () => {
    refused([
      'git grep --open-files-in-pa=node x', 'git grep -nOnode x', 'git log --outp=x', 'git ls-remote --exec=./x origin',
      'git --git-dir=fixtures/x.git status', 'git --work-tree=. status', 'git -C fixtures/x.git status', 'git -P -c a=b log',
      'git reflog expire --expire=now --all', 'git reflog delete x', 'git remote -v add x y', 'git remote show https://x.test/a',
      'git branch --del x --list', 'git branch -rD x -l', 'git branch -f a b --list', 'git tag -fl x', 'git tag --forc -l x',
      'git fetch origin main:main', 'git fetch origin +main', 'git fetch ./x.git', 'git fetch --depth=1', 'git config --unset a --get b',
    ]);
    allowed(['git branch -avv', 'git branch --contains HEAD', 'git tag -n3', 'git tag --sort=-v:refname', 'git fetch --all --prune', 'git config --global --get user.name']);
  });

  it('in filters that can print the environment', () => {
    refused(['jq -n env', "jq -n '$ENV.KEY'", "jq '.a, env.KEY' a.json", 'jq -f x.jq a.json', 'jq -nf x.jq', 'jq --from-file x.jq a.json', "jq 'include \"x\"; .' a.json",
      "gh pr list --json title --jq 'env.KEY'", "gh pr list --json title -q '$ENV'"]);
    allowed(["jq '.environment' a.json", 'jq -r .name package.json', "gh pr list --json title --jq '.[].title'", 'gh search issues env']);
  });

  it('in gh', () => {
    refused(['gh pr list -R other.test/a/b', 'gh pr list --repo=other.test/a/b', 'gh pr view https://other.test/a/b/pull/1', 'gh pr view 1 --web', 'gh auth status -t', 'gh auth status --show-token']);
    allowed(['gh pr list -R a/b', 'gh pr view https://github.com/a/b/pull/1', 'gh run view 5 --log', 'gh auth status']);
  });
});

describe('another repository inside the worktree', () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-readsafe-'));
    fs.mkdirSync(path.join(root, 'src', 'deep'), { recursive: true });
    fs.mkdirSync(path.join(root, 'fixtures', 'x.git', 'refs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'fixtures', 'x.git', 'HEAD'), 'ref: refs/heads/main\n');
    fs.mkdirSync(path.join(root, 'sub', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'sub', '.git'), 'gitdir: x\n');
    // The worktree's own, which is the one to use.
    fs.writeFileSync(path.join(root, '.git'), 'gitdir: y\n');
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("isn't entered or read by git without asking, as its config can name programs", () => {
    const inRoot = (p: string) => slashed(path.join(root, p));
    for (const [dir, ok] of [['', true], ['src/deep', true], ['fixtures', true], ['fixtures/x.git', false], ['fixtures/x.git/refs', false], ['sub/lib', false]] as const) {
      expect(isReadOnlyBashCommand(`cd "${inRoot(dir)}" && git status`, root), `cd ${dir}`).toBe(ok);
      expect(isReadOnlyBashCommand(`git -C "${inRoot(dir)}" status`, root), `-C ${dir}`).toBe(ok);
    }
  });
});

describe('links and folders git could take for a repository', () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-readsafe-'));
    for (const dir of ['store/refs', 'src', 'evil', 'other.git', 'pkg/nested']) fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.symlinkSync(path.join(root, 'store', 'refs'), path.join(root, 'linked'), 'junction');
    // Leads nowhere, which git takes for a branch with no commits.
    fs.symlinkSync(path.join(root, 'refs', 'heads', 'none'), path.join(root, 'evil', 'HEAD'), 'junction');
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const ok = (command: string) => isReadOnlyBashCommand(command, root);

  it("don't let git into one through a link, or by a HEAD that is one", () => {
    expect(ok(`cd "${slashed(root)}/linked" && git status`)).toBe(false);
    expect(ok(`git -C "${slashed(root)}/evil" status`)).toBe(false);
    expect(ok(`git -C "${slashed(root)}/src" status`)).toBe(true);
  });

  it("don't let a remote's name be a folder's", () => {
    expect(ok('git fetch origin')).toBe(true);
    for (const cmd of ['git fetch evil', 'git ls-remote evil', 'git remote show evil', 'git fetch other']) expect(ok(cmd), cmd).toBe(false);
    // Where the command goes first counts too.
    expect(ok('git fetch nested')).toBe(true);
    expect(ok(`cd "${slashed(root)}/pkg" && git fetch nested`)).toBe(false);
    expect(ok(`git -C "${slashed(root)}/pkg" fetch nested`)).toBe(false);
    // Without a name git may fall back on origin.
    fs.mkdirSync(path.join(root, 'src', 'origin'));
    expect(ok('git fetch')).toBe(true);
    expect(ok(`cd "${slashed(root)}/src" && git fetch`)).toBe(false);
  });
});

describe('isReadOnlyToolCall with an adapter view', () => {
  it('allows reads and searches whose paths are all inside the worktree', () => {
    expect(isReadOnlyToolCall('read_file', {}, CWD, { kind: 'read', path: 'src/a.ts' })).toBe(true);
    expect(isReadOnlyToolCall('grep', {}, CWD, { kind: 'search', pattern: 'x', path: path.join(CWD, 'src') })).toBe(true);
    expect(isReadOnlyToolCall('read_many', {}, CWD, { kind: 'read', path: 'a.ts', morePaths: ['b.ts'] })).toBe(true);
  });

  it('prompts for reads that name no path or reach outside the worktree', () => {
    expect(isReadOnlyToolCall('read_file', {}, CWD, { kind: 'read' })).toBe(false);
    expect(isReadOnlyToolCall('read_file', {}, CWD, { kind: 'read', path: '../secret' })).toBe(false);
    expect(isReadOnlyToolCall('read_many', {}, CWD, { kind: 'read', path: 'a.ts', morePaths: [path.resolve('/etc/passwd')] })).toBe(false);
    expect(isReadOnlyToolCall('read_file', {}, undefined, { kind: 'read', path: 'a.ts' })).toBe(false);
  });

  it('runs commands through the shell allowlist', () => {
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'git status' })).toBe(true);
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'rm -rf src' })).toBe(false);
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell' })).toBe(false);
    // In another folder, or the agent doesn't say where.
    for (const otherFolder of ['sub', '']) expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'git status', otherFolder })).toBe(false);
  });

  it('refuses control characters another shell reads as a line break', () => {
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'git status\rRemove-Item -Recurse -Force src' })).toBe(false);
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'git status\tls' })).toBe(false);
  });

  it('refuses commands another shell could run code from', () => {
    // PowerShell runs a parenthesised command, cmd.exe expands %VAR%.
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'echo (Remove-Item src)' })).toBe(false);
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'echo @(Remove-Item src)' })).toBe(false);
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'echo %PATH%' })).toBe(false);
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'echo $env:PATH' })).toBe(false);
    // PowerShell takes curly quotes and long dashes for plain ones.
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'rg \u201c--pre=x\u201d a' })).toBe(false);
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: 'type src\\a.ts' })).toBe(true);
  });

  it('reads a path as PowerShell and cmd would too', () => {
    const run = (command: string) => isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command });
    for (const cmd of ['cat a.txt,../secret', 'cat a.txt,C:/x', 'type a.txt,..\\secret', 'cat FileSystem::C:/x', 'cat env:KEY', 'ls HKCU:', 'cat -Path:env:KEY', 'dir /etc', 'jq -n env', 'npm ls']) {
      expect(run(cmd), cmd).toBe(false);
    }
    for (const cmd of ['findstr /s /i foo a.txt', 'dir /b', 'git show HEAD:src/a.ts', 'grep "foo: bar" a.txt']) expect(run(cmd), cmd).toBe(true);
  });

  it('prompts for edits and everything else', () => {
    expect(isReadOnlyToolCall('Read', { file_path: 'a.ts' }, CWD, { kind: 'edit', path: 'a.ts' })).toBe(false);
    expect(isReadOnlyToolCall('fetch', {}, CWD, { kind: 'fetch', url: 'https://x.dev' })).toBe(false);
    expect(isReadOnlyToolCall('think', {}, CWD, { kind: 'other' })).toBe(false);
  });
});

describe("isReadOnlyToolCall in a thread's linked worktrees", () => {
  const LINKED = path.resolve('/work/b-tree');

  it('reads there as inside the worktree, and only there', () => {
    expect(isReadOnlyToolCall('Read', { file_path: path.join(LINKED, 'src', 'a.ts') }, CWD, undefined, [LINKED])).toBe(true);
    expect(isReadOnlyToolCall('Read', { file_path: path.join(LINKED, 'src', 'a.ts') }, CWD)).toBe(false);
    expect(isReadOnlyToolCall('Read', { file_path: path.resolve('/work/b/src/a.ts') }, CWD, undefined, [LINKED])).toBe(false);
    expect(isReadOnlyToolCall('read_file', {}, CWD, { kind: 'read', path: path.join(LINKED, 'a.ts') }, [LINKED])).toBe(true);
  });

  it('lets read-only commands name paths there', () => {
    const inLinked = path.join(LINKED, 'src').replace(/\\/g, '/');
    expect(isReadOnlyToolCall('Bash', { command: `ls ${inLinked}` }, CWD, undefined, [LINKED])).toBe(true);
    expect(isReadOnlyToolCall('Bash', { command: `ls ${inLinked}` }, CWD)).toBe(false);
    expect(isReadOnlyToolCall('shell', {}, CWD, { kind: 'shell', command: `git -C ${LINKED.replace(/\\/g, '/')} status` }, [LINKED])).toBe(true);
  });
});
