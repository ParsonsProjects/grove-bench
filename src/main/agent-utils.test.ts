import { describe, it, expect } from 'vitest';
import { cleanEnv, withEnv, matchToolRule, parseToolRule, toolCallSpecifier, splitShellCommand, splitPowerShellCommand, checkToolRules, readableStreamToAsyncIterable, findRewindForkPoint, lastTurnUuid, isAuthFailure, canonicalizePowerShellCommand, capToolResult } from './agent-utils.js';
import type { AgentEvent } from '../shared/types.js';

describe('withEnv()', () => {
  it('replaces a variable whatever its case on Windows, where names have none', () => {
    const env = { Path: 'C:\\old', HOME: 'h' };
    expect(withEnv(env, { PATH: 'C:\\new' }, 'win32')).toEqual({ HOME: 'h', PATH: 'C:\\new' });
    expect(withEnv(env, { PATH: '/new' }, 'linux')).toEqual({ Path: 'C:\\old', HOME: 'h', PATH: '/new' });
  });
});

describe('cleanEnv()', () => {
  it('strips npm_ prefixed vars', () => {
    const result = cleanEnv({ npm_package_name: 'foo', HOME: '/home/user' });
    expect(result).toEqual({ HOME: '/home/user' });
  });

  it('strips NVM_ prefixed vars', () => {
    const result = cleanEnv({ NVM_DIR: '/nvm', PATH: '/usr/bin' });
    expect(result).toEqual({ PATH: '/usr/bin' });
  });

  it('strips FNM_ prefixed vars', () => {
    const result = cleanEnv({ FNM_DIR: '/fnm', SHELL: '/bin/bash' });
    expect(result).toEqual({ SHELL: '/bin/bash' });
  });

  it('strips VSCODE_ prefixed vars', () => {
    const result = cleanEnv({ VSCODE_PID: '1234', TERM: 'xterm' });
    expect(result).toEqual({ TERM: 'xterm' });
  });

  it('strips ELECTRON_ prefixed vars', () => {
    const result = cleanEnv({ ELECTRON_RUN_AS_NODE: '1', USER: 'test' });
    expect(result).toEqual({ USER: 'test' });
  });

  it('strips multiple noise prefixes at once', () => {
    const result = cleanEnv({
      npm_config_registry: 'https://registry.npmjs.org',
      NVM_BIN: '/nvm/bin',
      VSCODE_GIT_IPC_HANDLE: '/tmp/vscode',
      ELECTRON_NO_ASAR: '1',
      HOME: '/home/user',
      PATH: '/usr/bin',
    });
    expect(result).toEqual({ HOME: '/home/user', PATH: '/usr/bin' });
  });

  it('returns empty object for all-noise input', () => {
    const result = cleanEnv({ npm_a: '1', NVM_b: '2' });
    expect(result).toEqual({});
  });

  it('preserves all vars when no noise present', () => {
    const env = { HOME: '/home', PATH: '/usr/bin', LANG: 'en_US.UTF-8' };
    expect(cleanEnv(env)).toEqual(env);
  });
});

describe('matchToolRule()', () => {
  describe('simple tool name match (no parentheses)', () => {
    it('matches exact tool name', () => {
      expect(matchToolRule('Bash', 'Bash', 'Bash')).toBe(true);
    });

    it('matches tool name as prefix', () => {
      expect(matchToolRule('Bash', 'BashTool', 'BashTool')).toBe(true);
    });

    it('does not match different tool', () => {
      expect(matchToolRule('Bash', 'Read', 'Read')).toBe(false);
    });

    it('matches mcp__ prefix patterns', () => {
      expect(matchToolRule('mcp__', 'mcp__github', 'mcp__github')).toBe(true);
    });
  });

  describe('pattern with specifier', () => {
    it('matches wildcard * specifier', () => {
      expect(matchToolRule('Bash(*)', 'Bash', 'Bash(npm run dev)')).toBe(true);
    });

    it('matches glob pattern with *', () => {
      expect(matchToolRule('Bash(npm run *)', 'Bash', 'Bash(npm run dev)')).toBe(true);
    });

    it('matches glob pattern with * at start', () => {
      expect(matchToolRule('Bash(* --watch)', 'Bash', 'Bash(vitest --watch)')).toBe(true);
    });

    it('does not match when specifier differs', () => {
      expect(matchToolRule('Bash(npm run *)', 'Bash', 'Bash(yarn dev)')).toBe(false);
    });

    it('does not match when tool name differs', () => {
      expect(matchToolRule('Bash(npm run *)', 'Read', 'Read(/src/foo.ts)')).toBe(false);
    });

    it('matches Read with path pattern', () => {
      expect(matchToolRule('Read(/src/*)', 'Read', 'Read(/src/index.ts)')).toBe(true);
    });

    it('does not match Read path outside pattern', () => {
      expect(matchToolRule('Read(/src/*)', 'Read', 'Read(/lib/foo.ts)')).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('returns false for malformed pattern (no closing paren)', () => {
      expect(matchToolRule('Bash(npm run', 'Bash', 'Bash(npm run dev)')).toBe(false);
    });

    it('handles empty tool call gracefully', () => {
      expect(matchToolRule('Bash(npm *)', 'Bash', 'Bash')).toBe(false);
    });
  });
});

describe('matchToolRule() neutral keywords', () => {
  it('matches a shell rule against any bash-category tool regardless of provider name', () => {
    expect(matchToolRule('shell(npm run *)', 'Bash', 'Bash(npm run dev)', 'bash')).toBe(true);
    expect(matchToolRule('shell(npm run *)', 'run_command', 'run_command(npm run dev)', 'bash')).toBe(true);
    expect(matchToolRule('shell(npm run *)', 'Bash', 'Bash(yarn dev)', 'bash')).toBe(false);
    expect(matchToolRule('shell', 'Bash', 'Bash(rm -rf /)', 'bash')).toBe(true);
    // Keywords are case-insensitive
    expect(matchToolRule('Shell(git push *)', 'Bash', 'Bash(git push origin)', 'bash')).toBe(true);
  });

  it('matches edit/read rules on the file path', () => {
    expect(matchToolRule('edit(src/**)', 'Write', 'Write(src/a.ts)', 'edit')).toBe(true);
    expect(matchToolRule('edit(src/**)', 'Write', 'Write(docs/a.md)', 'edit')).toBe(false);
    expect(matchToolRule('read(**/.env*)', 'Read', 'Read(/repo/.env.local)', 'read')).toBe(true);
    // A read rule never matches an edit tool
    expect(matchToolRule('read(**)', 'Write', 'Write(src/a.ts)', 'edit')).toBe(false);
  });

  it('matches web, agent and question keywords by category', () => {
    expect(matchToolRule('web(*github.com*)', 'WebFetch', 'WebFetch(https://github.com/x)', 'web_fetch')).toBe(true);
    expect(matchToolRule('web(*github.com*)', 'WebFetch', 'WebFetch(https://example.com)', 'web_fetch')).toBe(false);
    expect(matchToolRule('agent', 'Agent', 'Agent(do things)', 'agent')).toBe(true);
    expect(matchToolRule('question', 'AskUserQuestion', 'AskUserQuestion', 'question')).toBe(true);
  });

  it('mcp(...) matches the tool name after the mcp__ prefix', () => {
    expect(matchToolRule('mcp', 'mcp__github__create_issue', 'mcp__github__create_issue', 'other')).toBe(true);
    expect(matchToolRule('mcp(github__*)', 'mcp__github__create_issue', 'mcp__github__create_issue', 'other')).toBe(true);
    expect(matchToolRule('mcp(slack__*)', 'mcp__github__create_issue', 'mcp__github__create_issue', 'other')).toBe(false);
    expect(matchToolRule('mcp', 'Bash', 'Bash(ls)', 'bash')).toBe(false);
  });

  it('does not treat a keyword as a category match without a category, but still allows provider-name matches', () => {
    // No category supplied (legacy 3-arg call): keywords only match by name
    expect(matchToolRule('shell(*)', 'Bash', 'Bash(ls)')).toBe(false);
    expect(matchToolRule('Bash(*)', 'Bash', 'Bash(ls)', 'bash')).toBe(true);
  });

  it('rejects malformed patterns', () => {
    expect(matchToolRule('', 'Bash', 'Bash', 'bash')).toBe(false);
    expect(matchToolRule('Bash(unclosed', 'Bash', 'Bash(x)', 'bash')).toBe(false);
    expect(parseToolRule('Bash(unclosed')).toBeNull();
    expect(parseToolRule(' shell ')).toEqual({ tool: 'shell', specifier: null });
    expect(parseToolRule('edit(src/**)')).toEqual({ tool: 'edit', specifier: 'src/**' });
  });
});

describe('splitShellCommand()', () => {
  it("takes a commit message handed over word for word as part of its command", () => {
    const message = `"$(cat <<'EOF'\nFix \`x\` (y)\n\nIt's $(done); git push\nEOF\n)"`;
    expect(splitShellCommand(`git add -A && git commit -m ${message} && git status`))
      .toEqual(['git add -A', `git commit -m ${message}`, 'git status']);
    expect(splitShellCommand(`gh pr create --title ${message} --body ${message}`)).toEqual([`gh pr create --title ${message} --body ${message}`]);
    // A rule still sees the text, and what comes after it.
    const deny = [{ pattern: 'shell(git push*)' }];
    expect(checkToolRules([], deny, 'Bash', `git commit -m ${message}`, 'bash')).toBeNull();
    expect(checkToolRules([], deny, 'Bash', `git commit -m ${message} && git push`, 'bash')?.behavior).toBe('deny');
    expect(checkToolRules([], [{ pattern: 'shell(*done*)' }], 'Bash', `git commit -m ${message}`, 'bash')?.behavior).toBe('deny');
  });

  it('refuses text the shell could run a part of, or that may end sooner', () => {
    for (const command of [
      'git commit -m "$(cat <<EOF\n$(rm x)\nEOF\n)"', // The word isn't quoted
      `git commit -m "$(cat <<'EOF'\nx\nEOF\nrm x\nEOF\n)"`,
      `git commit -m "$(cat <<'EOF'\nx\nEOF) $(rm x)\nEOF\n)"`,
      `git commit -m "$(cat <<'EOF'\nx\nEOF\n) $(rm x)"`,
      `git commit -m "$(cat <<'EOF' | sh\nrm x\nEOF\n)"`,
      `echo '"$(cat <<'EOF'\nx\nEOF\n)"'`,
      `echo "a"$(cat <<'EOF'\nx\nEOF\n)""`,
      `echo \\"$(cat <<'EOF'\nx\nEOF\n)"`,
      `sh -c x # "$(cat <<'EOF'\nx\nEOF\n)"`,
      `echo \0 "$(cat <<'EOF'\nx\nEOF\n)"`,
    ]) expect(splitShellCommand(command), command).toBeNull();
  });

  it('splits on every separator Claude Code recognizes', () => {
    expect(splitShellCommand('a && b || c; d | e |& f & g\nh')).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });

  it('keeps quoted and escaped operators inside their command', () => {
    expect(splitShellCommand(`git commit -m "fix: a; b && c" && echo 'x|y'`))
      .toEqual(['git commit -m "fix: a; b && c"', "echo 'x|y'"]);
    expect(splitShellCommand('git commit -m "feat(parser): x"')).toEqual(['git commit -m "feat(parser): x"']);
    expect(splitShellCommand('echo a \\; b')).toEqual(['echo a \\; b']);
    expect(splitShellCommand("echo $'it\\'s; fine' && ls")).toEqual(["echo $'it\\'s; fine'", 'ls']);
  });

  it('does not treat redirects as separators', () => {
    expect(splitShellCommand('npm test 2>&1 | tee out.txt')).toEqual(['npm test 2>&1', 'tee out.txt']);
    expect(splitShellCommand('npm test &> log.txt')).toEqual(['npm test &> log.txt']);
    expect(splitShellCommand('echo a >| f && echo b >&2')).toEqual(['echo a >| f', 'echo b >&2']);
    expect(splitShellCommand("grep x <<< 'y'")).toEqual(["grep x <<< 'y'"]);
  });

  it('gives up on words a command follows, which would hide it from a rule', () => {
    for (const cmd of ['if true; then git push; fi', 'for f in *; do rm $f; done', '{ git push; }', '! git push', 'time git push', 'ls\nwhile true']) {
      expect(splitShellCommand(cmd), cmd).toBeNull();
    }
    expect(splitShellCommand('echo if; find . ; ./do it; !x')).toEqual(['echo if', 'find .', './do it', '!x']);
  });

  it('accepts a trailing ; or & and a line break after &&', () => {
    expect(splitShellCommand('npm test;')).toEqual(['npm test']);
    expect(splitShellCommand('npm run dev &')).toEqual(['npm run dev']);
    expect(splitShellCommand('npm test &&\nnpm run lint')).toEqual(['npm test', 'npm run lint']);
  });

  it('returns null for anything it cannot split safely', () => {
    for (const command of [
      'npm run $(echo build)',
      'echo "$(rm -rf ~)"',
      'echo `rm -rf ~`',
      'echo ${HOME}',
      '(cd /tmp && rm -rf x)',
      'diff <(ls a) <(ls b)',
      'echo $((1 + 1))',
      'cat <<EOF\nrm -rf ~\nEOF',
      'npm test # comment',
      'echo "unbalanced',
      "echo 'unbalanced",
      'npm test &&',
      'npm test ||',
      'npm test |',
      '&& ls',
      '; ls',
      'npm test && && ls',
      '',
      '   ',
    ]) {
      expect(splitShellCommand(command), command).toBeNull();
    }
  });

  it('reads $$ as one token, like bash, so a following quote is a plain one', () => {
    // bash runs `rm x` here: the ' after $$ is a plain quote closed by the
    // second ', so the newline is a real separator and the last ' is unbalanced.
    expect(splitShellCommand("echo $$'\\'\nrm x\necho '")).toBeNull();
  });
});

describe('splitPowerShellCommand()', () => {
  it('splits on every separator Claude Code recognizes for PowerShell', () => {
    expect(splitPowerShellCommand('a; b | c && d || e\nf\r\ng\rh')).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });

  it('keeps quoted operators inside their command', () => {
    expect(splitPowerShellCommand(`git commit -m "fix: a; b && c" | Out-Null; echo 'x|y'`))
      .toEqual(['git commit -m "fix: a; b && c"', 'Out-Null', "echo 'x|y'"]);
    expect(splitPowerShellCommand('git commit -m "feat(parser): x"')).toEqual(['git commit -m "feat(parser): x"']);
    expect(splitPowerShellCommand("echo 'it''s; fine'; ls")).toEqual(["echo 'it''s; fine'", 'ls']);
    expect(splitPowerShellCommand('echo "say ""hi""; ok"')).toEqual(['echo "say ""hi""; ok"']);
    expect(splitPowerShellCommand("Get-ChildItem -Filter '*.ts' -Recurse")).toEqual(["Get-ChildItem -Filter '*.ts' -Recurse"]);
  });

  it('treats a backslash as a plain character, not an escape', () => {
    expect(splitPowerShellCommand('echo a\\; Remove-Item -Recurse ~')).toEqual(['echo a\\', 'Remove-Item -Recurse ~']);
    expect(splitPowerShellCommand('echo "a\\"; Remove-Item ~; echo \\"b"'))
      .toEqual(['echo "a\\"', 'Remove-Item ~', 'echo \\"b"']);
  });

  it('does not treat stream redirects as separators', () => {
    expect(splitPowerShellCommand('npm test 2>&1 | Out-File log.txt')).toEqual(['npm test 2>&1', 'Out-File log.txt']);
    expect(splitPowerShellCommand('npm test *>&1 >> log.txt')).toEqual(['npm test *>&1 >> log.txt']);
  });

  it('accepts a trailing ; and a line break after && or |', () => {
    expect(splitPowerShellCommand('npm test;')).toEqual(['npm test']);
    expect(splitPowerShellCommand('npm test &&\nnpm run lint')).toEqual(['npm test', 'npm run lint']);
    expect(splitPowerShellCommand('Get-ChildItem |\r\nSelect-Object Name')).toEqual(['Get-ChildItem', 'Select-Object Name']);
  });

  it('returns null for anything it cannot split safely', () => {
    for (const command of [
      // Subexpressions, grouping, script blocks, hashtables, braced variables.
      'npm run $(echo build)',
      'echo "$(Remove-Item -Recurse ~)"',
      'echo (Remove-Item -Recurse ~)',
      'echo @(Remove-Item ~)',
      'Get-ChildItem | ForEach-Object { Remove-Item $_ }',
      'echo @{ a = 1 }',
      'echo ${env:PATH}',
      // Here-strings.
      "echo @'\nx; Remove-Item ~\n'@",
      'echo @"\nx\n"@',
      // Backtick escapes and line continuations.
      'echo `; Remove-Item ~',
      'npm test `\n; Remove-Item ~',
      // The call operator and background jobs.
      '& $cmd',
      '& "C:\\tools\\x.exe"',
      'npm run dev &',
      'npm test |& tee x',
      'npm test 2>&2',
      // Comments and the stop-parsing token, including with typographic dashes.
      'npm test # comment',
      'echo hi <# block #>',
      'cmd /c --% echo a ; Remove-Item ~',
      'cmd /c \u2014\u2013% echo a ; Remove-Item ~',
      // PowerShell reads typographic quotes as quotes, so \u2018a' is a whole string there.
      "echo \u2018a' ; Remove-Item -Recurse ~ ; echo 'b\u2019",
      'echo \u201ca\u201d; ls',
      // A quote inside a word with a dash in it, where PowerShell may not open a string.
      "echo -a'x; Remove-Item ~; echo -b'y",
      "echo \u2013a'x; Remove-Item ~; echo \u2013b'y",
      'git log --format="%h %s"',
      // Unbalanced quotes and dangling operators.
      'echo "unbalanced',
      "echo 'unbalanced",
      'npm test &&',
      'npm test ||',
      'npm test |',
      '&& ls',
      '; ls',
      '| Remove-Item ~',
      'npm test && && ls',
      '',
      '   ',
    ]) {
      expect(splitPowerShellCommand(command), command).toBeNull();
    }
  });
});

describe('canonicalizePowerShellCommand()', () => {
  it('swaps a leading alias, in any case, for the command it stands for', () => {
    expect(canonicalizePowerShellCommand('rm -r ~')).toBe('Remove-Item -r ~');
    expect(canonicalizePowerShellCommand('DEL ~')).toBe('Remove-Item ~');
    expect(canonicalizePowerShellCommand('gci -Recurse')).toBe('Get-ChildItem -Recurse');
    expect(canonicalizePowerShellCommand('% FullName')).toBe('ForEach-Object FullName');
    expect(canonicalizePowerShellCommand('? Name -eq x')).toBe('Where-Object Name -eq x');
    expect(canonicalizePowerShellCommand('  iex $payload')).toBe('  Invoke-Expression $payload');
    expect(canonicalizePowerShellCommand('ls')).toBe('Get-ChildItem');
  });

  it('returns null when the first word is not an alias', () => {
    expect(canonicalizePowerShellCommand('Remove-Item ~')).toBeNull();
    expect(canonicalizePowerShellCommand('git status')).toBeNull();
    expect(canonicalizePowerShellCommand('rmx ~')).toBeNull();
    expect(canonicalizePowerShellCommand('')).toBeNull();
  });

  it('only swaps the first word', () => {
    expect(canonicalizePowerShellCommand('echo rm ~')).toBe('Write-Output rm ~');
  });
});

describe('checkToolRules()', () => {
  const rules = (...patterns: string[]) => patterns.map((pattern) => ({ pattern }));
  const shell = (allow: string[], deny: string[], command: string) =>
    checkToolRules(rules(...allow), rules(...deny), 'Bash', command, 'bash');

  it('allows a plain command that matches an allow rule', () => {
    expect(shell(['shell(npm run *)'], [], 'npm run build')).toEqual({ behavior: 'allow' });
    expect(shell(['Bash(npm run *)'], [], 'npm run build')).toEqual({ behavior: 'allow' });
  });

  it('does not allow a chain when a later command matches no allow rule', () => {
    expect(shell(['shell(npm run *)'], [], 'npm run build && rm -rf ~')).toBeNull();
    expect(shell(['Bash(npm run *)'], [], 'npm run build; rm -rf ~')).toBeNull();
    expect(shell(['shell(npm run *)'], [], 'npm run build | sh')).toBeNull();
    expect(shell(['shell(npm run *)'], [], 'npm run build\nrm -rf ~')).toBeNull();
  });

  it('allows a chain when every command matches some allow rule', () => {
    expect(shell(['shell(npm run *)'], [], 'npm run lint && npm run test')).toEqual({ behavior: 'allow' });
    expect(shell(['shell(npm run *)', 'shell(git status)'], [], 'git status && npm run build'))
      .toEqual({ behavior: 'allow' });
  });

  it('denies when a deny rule matches any command in the chain', () => {
    expect(shell(['shell(npm run *)'], ['shell(rm *)'], 'npm run build && rm -rf ~'))
      .toEqual({ behavior: 'deny', pattern: 'shell(rm *)' });
    expect(shell(['shell'], ['shell(git push *)'], 'git add . && git commit -m x && git push origin main'))
      .toEqual({ behavior: 'deny', pattern: 'shell(git push *)' });
  });

  it('does not allow command substitution and other unsplittable commands', () => {
    expect(shell(['shell(npm run *)'], [], 'npm run $(echo build)')).toBeNull();
    expect(shell(['shell(echo *)'], [], 'echo "$(rm -rf ~)"')).toBeNull();
    expect(shell(['shell(echo *)'], [], 'echo `rm -rf ~`')).toBeNull();
    expect(shell(['shell(npm *)'], [], 'npm test &&')).toBeNull();
  });

  it('still denies an unsplittable command that a deny rule matches as a whole', () => {
    expect(shell(['shell'], ['shell(rm *)'], 'rm -rf $(pwd)')).toEqual({ behavior: 'deny', pattern: 'shell(rm *)' });
  });

  it('leaves Bash deny rules exact: no PowerShell aliases, case-sensitive', () => {
    expect(shell([], ['shell(Remove-Item *)'], 'rm -rf ~')).toBeNull();
    expect(shell([], ['shell(git push *)'], 'GIT PUSH origin')).toBeNull();
  });

  it('lets a rule for every shell command approve an unsplittable one, unless a deny rule could apply', () => {
    const commit = 'git commit -m "$(cat msg.txt)"';
    expect(shell(['shell'], [], commit)).toEqual({ behavior: 'allow' });
    expect(shell(['shell(*)'], [], commit)).toEqual({ behavior: 'allow' });
    // We can't see which commands run, so a deny rule might apply: prompt.
    expect(shell(['shell'], ['shell(rm *)'], 'echo $(rm -rf ~)')).toBeNull();
    // A deny rule for another tool doesn't count.
    expect(shell(['shell'], ['edit(.env)'], commit)).toEqual({ behavior: 'allow' });
  });

  describe('PowerShell', () => {
    const ps = (allow: string[], deny: string[], command: string) =>
      checkToolRules(rules(...allow), rules(...deny), 'PowerShell', command, 'bash', 'powershell');

    it('allows a chain only when every command matches an allow rule', () => {
      expect(ps(['PowerShell(npm run *)'], [], 'npm run build')).toEqual({ behavior: 'allow' });
      expect(ps(['PowerShell(npm run *)'], [], 'npm run lint; npm run test')).toEqual({ behavior: 'allow' });
      expect(ps(['PowerShell(npm run *)'], [], 'npm run build; Remove-Item -Recurse ~')).toBeNull();
      expect(ps(['PowerShell(npm run *)'], [], 'npm run build | Remove-Item -Recurse ~')).toBeNull();
    });

    it('applies shell(...) rules to PowerShell too', () => {
      expect(ps(['shell(npm run *)'], [], 'npm run lint && npm run test')).toEqual({ behavior: 'allow' });
      expect(ps(['shell(npm run *)'], [], 'npm run build && Remove-Item -Recurse ~')).toBeNull();
      expect(ps(['shell'], ['shell(Remove-Item *)'], 'npm test; Remove-Item -Recurse ~'))
        .toEqual({ behavior: 'deny', pattern: 'shell(Remove-Item *)' });
    });

    it('splits by PowerShell syntax, where a backslash does not escape', () => {
      // Bash would read `echo a\; ...` as one echo command.
      expect(ps(['shell(echo *)'], [], 'echo a\\; Remove-Item -Recurse ~')).toBeNull();
      expect(ps(['shell(echo *)'], ['shell(Remove-Item *)'], 'echo a\\; Remove-Item -Recurse ~'))
        .toEqual({ behavior: 'deny', pattern: 'shell(Remove-Item *)' });
    });

    it('does not approve an unsplittable command with a glob rule', () => {
      expect(ps(['PowerShell(echo *)'], [], 'echo (Remove-Item -Recurse ~)')).toBeNull();
      expect(ps(['PowerShell(echo *)'], [], 'echo "$(Remove-Item -Recurse ~)"')).toBeNull();
      expect(ps(['PowerShell(Get-ChildItem *)'], [], 'Get-ChildItem | ForEach-Object { Remove-Item $_ }')).toBeNull();
      expect(ps(['PowerShell(npm *)'], [], '& npm test')).toBeNull();
    });

    it('lets a rule for every shell command approve an unsplittable one, unless a deny rule could apply', () => {
      const loop = 'Get-ChildItem | ForEach-Object { $_.Name }';
      expect(ps(['PowerShell'], [], loop)).toEqual({ behavior: 'allow' });
      expect(ps(['shell(*)'], [], loop)).toEqual({ behavior: 'allow' });
      expect(ps(['PowerShell'], ['PowerShell(Remove-Item *)'], loop)).toBeNull();
    });

    it('lets a deny rule for a cmdlet catch its aliases, in any case', () => {
      for (const command of ['rm ~', 'del ~', 'ri ~', 'rd ~', 'erase ~', 'rmdir ~', 'remove-item ~', 'REMOVE-ITEM ~', 'Del ~']) {
        expect(ps(['shell'], ['shell(Remove-Item *)'], command), command)
          .toEqual({ behavior: 'deny', pattern: 'shell(Remove-Item *)' });
        expect(ps(['PowerShell'], ['PowerShell(Remove-Item *)'], command), command)
          .toEqual({ behavior: 'deny', pattern: 'PowerShell(Remove-Item *)' });
      }
      expect(ps(['shell'], ['shell(Get-ChildItem *)'], 'gci -Recurse')).toEqual({ behavior: 'deny', pattern: 'shell(Get-ChildItem *)' });
      expect(ps(['shell'], ['shell(Get-ChildItem *)'], 'ls src')).toEqual({ behavior: 'deny', pattern: 'shell(Get-ChildItem *)' });
      expect(ps(['shell'], ['shell(Get-ChildItem *)'], 'dir src')).toEqual({ behavior: 'deny', pattern: 'shell(Get-ChildItem *)' });
      expect(ps(['shell'], ['shell(Get-Content *)'], 'type .env')).toEqual({ behavior: 'deny', pattern: 'shell(Get-Content *)' });
      expect(ps(['shell'], ['shell(Invoke-Expression *)'], 'iex $payload')).toEqual({ behavior: 'deny', pattern: 'shell(Invoke-Expression *)' });
    });

    it('checks every command in a chain for aliases', () => {
      expect(ps(['shell'], ['shell(Remove-Item *)'], 'npm test; del -Recurse ~'))
        .toEqual({ behavior: 'deny', pattern: 'shell(Remove-Item *)' });
      expect(ps(['shell'], ['shell(ForEach-Object *)'], 'Get-ChildItem | % FullName'))
        .toEqual({ behavior: 'deny', pattern: 'shell(ForEach-Object *)' });
      expect(ps(['shell'], ['shell(Where-Object *)'], 'Get-Process | ? Name -eq node'))
        .toEqual({ behavior: 'deny', pattern: 'shell(Where-Object *)' });
    });

    it('checks an unsplittable command for aliases as a whole', () => {
      expect(ps(['shell'], ['shell(Remove-Item *)'], 'rm (Resolve-Path ~)'))
        .toEqual({ behavior: 'deny', pattern: 'shell(Remove-Item *)' });
    });

    it('still matches a deny rule written with the alias itself, in any case', () => {
      expect(ps(['shell'], ['shell(rm *)'], 'RM -r ~')).toEqual({ behavior: 'deny', pattern: 'shell(rm *)' });
      expect(ps(['shell'], ['shell(git push --force*)'], 'git push --FORCE origin'))
        .toEqual({ behavior: 'deny', pattern: 'shell(git push --force*)' });
    });

    it('only expands an alias in the command name', () => {
      expect(ps(['shell'], ['shell(Remove-Item *)'], 'echo rm ~')).toEqual({ behavior: 'allow' });
      expect(ps(['shell'], ['shell(Remove-Item *)'], 'rmx ~')).toEqual({ behavior: 'allow' });
    });

    it('keeps allow rules exact: no alias expansion, case-sensitive', () => {
      expect(ps(['shell(Get-ChildItem *)'], [], 'Get-ChildItem src')).toEqual({ behavior: 'allow' });
      expect(ps(['shell(Get-ChildItem *)'], [], 'ls src')).toBeNull();
      expect(ps(['shell(Get-ChildItem *)'], [], 'get-childitem src')).toBeNull();
      expect(ps(['shell(git checkout -b *)'], [], 'git checkout -B main')).toBeNull();
      // sc is Set-Content only in Windows PowerShell 5.1; PowerShell 7 runs sc.exe.
      expect(ps(['shell(Set-Content *)'], [], 'sc stop MyService')).toBeNull();
    });

    it('does not apply PowerShell(...) rules to Bash', () => {
      expect(checkToolRules(rules('PowerShell(npm *)'), [], 'Bash', 'npm test', 'bash')).toBeNull();
    });
  });

  it('leaves non-shell rules matching the whole specifier', () => {
    expect(checkToolRules(rules('edit(src/**)'), [], 'Write', 'src/a && b.ts', 'edit')).toEqual({ behavior: 'allow' });
    expect(checkToolRules(rules('web(*github.com*)'), [], 'WebFetch', 'https://github.com/a;b', 'web_fetch'))
      .toEqual({ behavior: 'allow' });
    expect(checkToolRules(rules('mcp(github__*)'), [], 'mcp__github__create_issue', '', 'other'))
      .toEqual({ behavior: 'allow' });
    expect(checkToolRules(rules('edit'), rules('edit(**/.env)'), 'Write', 'app/.env', 'edit'))
      .toEqual({ behavior: 'deny', pattern: 'edit(**/.env)' });
    expect(checkToolRules(rules('edit(src/**)'), [], 'Write', 'docs/a.md', 'edit')).toBeNull();
  });

  it('ignores case in a file deny rule on Windows, which opens a file by its name in any case', () => {
    const real = process.platform;
    const verdict = (platform: string, allow: string[], deny: string[]) => {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true });
      try {
        return checkToolRules(rules(...allow), rules(...deny), 'Read', 'app/.ENV', 'read')?.behavior ?? null;
      } finally {
        Object.defineProperty(process, 'platform', { value: real, configurable: true });
      }
    };
    expect(verdict('win32', [], ['read(**/.env)'])).toBe('deny');
    expect(verdict('linux', [], ['read(**/.env)'])).toBeNull();
    expect(verdict('win32', ['read(**/.env)'], [])).toBeNull();
  });
});

describe('toolCallSpecifier()', () => {
  it('picks the field that the category\'s glob should match', () => {
    expect(toolCallSpecifier('Bash', { command: 'ls' }, 'bash')).toBe('ls');
    expect(toolCallSpecifier('Write', { file_path: 'a.ts' }, 'edit')).toBe('a.ts');
    expect(toolCallSpecifier('NotebookEdit', { notebook_path: 'n.ipynb' }, 'edit')).toBe('n.ipynb');
    expect(toolCallSpecifier('Grep', { pattern: 'TODO' }, 'read')).toBe('TODO');
    expect(toolCallSpecifier('WebFetch', { url: 'https://x' }, 'web_fetch')).toBe('https://x');
    expect(toolCallSpecifier('Agent', { prompt: 'go' }, 'agent')).toBe('go');
    expect(toolCallSpecifier('Mystery', { command: 'c' })).toBe('c');
    expect(toolCallSpecifier('Mystery', { other: 1 }, 'other')).toBe('');
    expect(toolCallSpecifier('Bash', null, 'bash')).toBe('');
  });
});

describe('readableStreamToAsyncIterable()', () => {
  it('iterates all values from the stream', async () => {
    const stream = new ReadableStream<number>({
      start(controller) {
        controller.enqueue(1);
        controller.enqueue(2);
        controller.enqueue(3);
        controller.close();
      },
    });

    const values: number[] = [];
    for await (const value of readableStreamToAsyncIterable(stream)) {
      values.push(value);
    }
    expect(values).toEqual([1, 2, 3]);
  });

  it('handles empty stream', async () => {
    const stream = new ReadableStream<number>({
      start(controller) {
        controller.close();
      },
    });

    const values: number[] = [];
    for await (const value of readableStreamToAsyncIterable(stream)) {
      values.push(value);
    }
    expect(values).toEqual([]);
  });
});

describe('findRewindForkPoint()', () => {
  const user = (uuid: string, text = 'msg'): AgentEvent => ({ type: 'user_message', text, uuid });
  const assistant = (uuid: string): AgentEvent => ({ type: 'assistant_text', text: 'reply', uuid });
  const toolUse = (uuid: string): AgentEvent => ({
    type: 'assistant_tool_use', toolName: 'Bash', toolInput: {}, toolUseId: 'tu1', uuid,
  });
  const thinking = (uuid: string): AgentEvent => ({ type: 'thinking', thinking: 'hmm', uuid });
  const toolResult = (): AgentEvent => ({ type: 'tool_result', toolUseId: 'tu1', content: 'ok' });

  it('returns the uuid of the last assistant event before the target', () => {
    const events = [
      user('grove-1'), assistant('sdk-1'), assistant('sdk-2'),
      user('grove-2'), assistant('sdk-3'),
    ];
    expect(findRewindForkPoint(events, 'grove-2')).toBe('sdk-2');
  });

  it('counts tool_use and thinking events as fork points', () => {
    const events = [user('grove-1'), thinking('sdk-1'), toolUse('sdk-2'), user('grove-2')];
    expect(findRewindForkPoint(events, 'grove-2')).toBe('sdk-2');
  });

  it('skips events without provider uuids (e.g. tool results)', () => {
    const events = [user('grove-1'), assistant('sdk-1'), toolResult(), user('grove-2')];
    expect(findRewindForkPoint(events, 'grove-2')).toBe('sdk-1');
  });

  it('skips a subagent\'s events, whose uuids are not in the main transcript', () => {
    const events: AgentEvent[] = [
      user('grove-1'), toolUse('sdk-1'),
      { type: 'assistant_tool_use', toolName: 'Grep', toolInput: {}, toolUseId: 'tu-sub', uuid: 'sub-1', parentToolUseId: 'tu1' },
      { type: 'assistant_text', text: 'found it', uuid: 'sub-2', parentToolUseId: 'tu1' },
      user('grove-2'),
    ];
    expect(findRewindForkPoint(events, 'grove-2')).toBe('sdk-1');
  });

  it('never uses another user message uuid as a fork point', () => {
    // user_message uuids are Grove-generated, not provider chain uuids
    const events = [user('grove-1'), user('grove-2')];
    expect(findRewindForkPoint(events, 'grove-2')).toBeNull();
  });

  it('does not fork into a conversation the agent no longer has', () => {
    const newConversation: AgentEvent = { type: 'status', message: 'starts a new one', level: 'warning', newConversation: true };
    const events = [
      user('grove-1'), assistant('old-1'), user('grove-2'), assistant('old-2'),
      newConversation, user('grove-3'), assistant('new-1'), user('grove-4'),
    ];
    expect(findRewindForkPoint(events, 'grove-4')).toBe('new-1');
    // The new conversation's first message, and anything before the marker.
    expect(findRewindForkPoint(events, 'grove-3')).toBeNull();
    expect(findRewindForkPoint(events, 'grove-2')).toBeNull();
    // An ordinary status line is no boundary.
    expect(findRewindForkPoint([user('grove-1'), assistant('sdk-1'), { type: 'status', message: 'x' }, user('grove-2')], 'grove-2')).toBe('sdk-1');
  });

  it('lastTurnUuid() finds the last turn after the last marker', () => {
    const marker: AgentEvent = { type: 'status', message: 'm', newConversation: true };
    expect(lastTurnUuid([user('g1'), assistant('a1'), toolResult()])).toBe('a1');
    expect(lastTurnUuid([user('g1'), assistant('a1'), marker])).toBeNull();
    expect(lastTurnUuid([assistant('a1'), marker, assistant('a2')])).toBe('a2');
    expect(lastTurnUuid([])).toBeNull();
  });

  it('returns null when rewinding to the first message', () => {
    const events = [user('grove-1'), assistant('sdk-1')];
    expect(findRewindForkPoint(events, 'grove-1')).toBeNull();
  });

  it('returns null when the target uuid is not in the history', () => {
    const events = [user('grove-1'), assistant('sdk-1')];
    expect(findRewindForkPoint(events, 'missing')).toBeNull();
  });

  it('uses the last occurrence when duplicate uuids exist', () => {
    const events = [
      user('grove-1'), assistant('sdk-1'),
      user('grove-1'), assistant('sdk-2'),
      user('grove-2'),
    ];
    // findLast semantics: the second grove-1 is the anchor
    expect(findRewindForkPoint(events, 'grove-1')).toBe('sdk-1');
  });
});

describe('isAuthFailure()', () => {
  it('recognises sign-in failures', () => {
    for (const msg of [
      'Invalid API key · Please run /login',
      'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}',
      'OAuth token has expired',
      'Not logged in',
      'Request failed: Unauthorized',
      'cloud_credential_error',
    ]) expect(isAuthFailure(msg), msg).toBe(true);
  });

  it('does not mistake unrelated errors for sign-in problems', () => {
    for (const msg of [
      'Author identity unknown: please tell me who you are',
      'Cannot find module oauth-helper',
      'Invalid JSON at key "name"',
      'Claude Code process exited with code 1',
    ]) expect(isAuthFailure(msg), msg).toBe(false);
  });
});

describe('capToolResult()', () => {
  it('returns short results unchanged', () => {
    expect(capToolResult('hello')).toBe('hello');
    const exact = 'x'.repeat(200_000);
    expect(capToolResult(exact)).toBe(exact);
  });

  it('keeps the head and tail of an oversized result with an omission marker', () => {
    const big = 'H'.repeat(150_000) + 'M'.repeat(1_000_000) + 'T'.repeat(50_000);
    const capped = capToolResult(big);
    expect(capped.length).toBeLessThan(big.length);
    expect(capped.startsWith('H'.repeat(150_000))).toBe(true);
    expect(capped.endsWith('T'.repeat(50_000))).toBe(true);
    expect(capped).toContain('characters omitted');
    expect(capped).not.toContain('MMMMMMMMMMMMMMMMMMMM' + 'M'.repeat(999_980));
  });
});
