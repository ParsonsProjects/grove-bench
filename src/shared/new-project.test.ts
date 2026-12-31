import { describe, expect, it } from 'vitest';
import { cloneAddress, cloneProgress, folderNameProblem } from './new-project.js';

describe('cloneAddress', () => {
  it.each([
    ['https://github.com/owner/repo', 'https://github.com/owner/repo', 'repo'],
    ['  https://github.com/owner/repo.git  ', 'https://github.com/owner/repo.git', 'repo'],
    ['owner/my.repo', 'https://github.com/owner/my.repo.git', 'my.repo'],
    ['github.com/owner/repo/', 'https://github.com/owner/repo', 'repo'],
    ['https://github.com/owner/repo/pull/12?diff=split#x', 'https://github.com/owner/repo', 'repo'],
    ['https://gitlab.com/group/sub/repo/-/issues', 'https://gitlab.com/group/sub/repo', 'repo'],
    ['https://dev.azure.com/org/My%20Project/_git/My%20Repo', 'https://dev.azure.com/org/My%20Project/_git/My%20Repo', 'My Repo'],
    ['https://me:token@example.com:8443/repo.git', 'https://me:token@example.com:8443/repo.git', 'repo'],
    ['git@github.com:owner/repo.git', 'git@github.com:owner/repo.git', 'repo'],
    ['ssh://git@example.com:2222/team/repo.git', 'ssh://git@example.com:2222/team/repo.git', 'repo'],
    ['file:///srv/git/repo.git', 'file:///srv/git/repo.git', 'repo'],
    ['git clone https://github.com/owner/repo.git', 'https://github.com/owner/repo.git', 'repo'],
    ['git clone "git@github.com:owner/repo.git"', 'git@github.com:owner/repo.git', 'repo'],
  ])('reads %s', (given, url, name) => {
    expect(cloneAddress(given)).toEqual({ url, name });
  });

  // ext:: runs a command, and ssh would take a host with a dash as an option.
  it.each([
    '', 'repo', 'C:\\code\\repo', 'C:/code/repo', 'ext::sh -c whoami', 'ext::sh', '--upload-pack=x', '-oProxyCommand=x:y',
    'ssh://-oProxyCommand=x/repo', 'javascript://x/y', 'https://github.com', 'https://github.com/owner/repo --depth 1',
  ])('refuses %j', (given) => {
    expect(cloneAddress(given)).toBeNull();
  });
});

describe('folderNameProblem', () => {
  it.each(['my-app', 'My App', '.github', 'a'])('takes %j', (name) => {
    expect(folderNameProblem(name)).toBeNull();
  });
  it.each(['', '.', '..', 'a/b', 'a\\b', 'a:b', 'app.', 'app ', ' app', 'CON', 'nul.txt', 'x'.repeat(101)])('refuses %j', (name) => {
    expect(folderNameProblem(name)).toEqual(expect.any(String));
  });
});

describe('cloneProgress', () => {
  it('reads the last progress line', () => {
    expect(cloneProgress('remote: Counting objects: 100% (12/12), done.\r\nReceiving objects:   9% (1/12)\rReceiving objects:  45% (450/1000), 1.20 MiB | 3.00 MiB/s\r'))
      .toEqual({ text: 'Receiving objects: 45%, 1.20 MiB, 3.00 MiB/s', percent: 45 });
    expect(cloneProgress('Receiving objects: 100% (3/3), done.\nResolving deltas:  50% (1/2)\r')).toEqual({ text: 'Resolving deltas: 50%', percent: 50 });
  });
  it('has nothing to say about other lines', () => {
    expect(cloneProgress("Cloning into 'x'...\nfatal: 50% of it is missing\n")).toBeNull();
  });
});
