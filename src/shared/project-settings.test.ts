import { describe, it, expect } from 'vitest';
import { branchNamingRule, chosenBaseBranch, copyPattern, copyPatternError, savedPermissionMode } from './project-settings.js';

const settings = {
  defaultBaseBranch: ' develop ',
  branchNamingRule: 'all',
  adapterDefaults: { claude: { permissionMode: 'acceptEdits' } },
  projectSettings: { '/a': { baseBranch: 'next', branchNamingRule: 'own', permissionModes: { claude: 'plan' } }, '/blank': { baseBranch: ' ', branchNamingRule: '' } },
};

describe("a project's settings over the ones for every project", () => {
  it('uses its own where it has one, else the one for all', () => {
    expect([chosenBaseBranch(settings, '/a'), chosenBaseBranch(settings, '/b'), chosenBaseBranch(settings, '/blank')]).toEqual(['next', 'develop', 'develop']);
    expect([branchNamingRule(settings, '/a'), branchNamingRule(settings, '/b'), branchNamingRule(settings, '/blank')]).toEqual(['own', 'all', 'all']);
    expect(savedPermissionMode(settings, '/a', 'claude')).toBe('plan');
    expect(savedPermissionMode(settings, '/b', 'claude')).toBe('acceptEdits');
    expect(savedPermissionMode(settings, '/a', 'gemini')).toBeUndefined();
  });
});

describe('files to copy', () => {
  it('reads a Windows path as the same file', () => {
    expect(copyPattern(' .\\apps\\web\\.env ')).toBe('apps/web/.env');
  });

  it.each(['', '.', 'C:\\x\\.env', '/etc/passwd', '~/.npmrc', '../.env', 'a/../../b', '.git/config', '.claude\\Settings.local.json'])('refuses %j', (pattern) => {
    expect(copyPatternError(pattern)).not.toBeNull();
  });

  it.each(['.env', 'apps/*/.env', '**/.env', 'a..b', '.github/x'])('takes %j', (pattern) => {
    expect(copyPatternError(pattern)).toBeNull();
  });
});
