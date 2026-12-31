import { describe, it, expect } from 'vitest';
import { hasSignIn, signInBadge, signInKind } from './sign-in-state.js';
import type { AgentPrerequisiteStatus } from '../../shared/types.js';

const cliSignIn = { accountLabel: 'Claude plan', cliName: 'Claude Code', command: 'claude auth login', setupUrl: 'https://example.com' };
const apiKey = { label: 'Anthropic API key', helpUrl: 'https://example.com', saved: false, canStore: true };

describe('hasSignIn()', () => {
  it('is true for an agent with a key, a CLI sign-in or an install step, and false otherwise', () => {
    expect(hasSignIn({ available: true, apiKey })).toBe(true);
    expect(hasSignIn({ available: true, cliSignIn })).toBe(true);
    expect(hasSignIn({ available: false, installCommand: 'npm i -g x' })).toBe(true);
    expect(hasSignIn({ available: true, authenticated: true })).toBe(false);
    expect(hasSignIn(undefined)).toBe(false);
  });
});

describe('signInKind()', () => {
  it('reads a CLI sign-in', () => {
    expect(signInKind({ available: true, authenticated: true, cliSignIn })).toBe('signed-in');
    expect(signInKind({ available: true, authenticated: false, cliSignIn })).toBe('signed-out');
  });

  it('lets a saved key win over the CLI sign-in, refused or not', () => {
    expect(signInKind({ available: true, authenticated: false, cliSignIn, apiKey: { ...apiKey, saved: true } })).toBe('key');
    expect(signInKind({ available: true, authenticated: true, cliSignIn, apiKey: { ...apiKey, saved: true, rejected: true } })).toBe('key-refused');
    expect(signInKind({ available: true, authenticated: true, cliSignIn, apiKey: { ...apiKey, saved: true, unverified: true } })).toBe('key-unchecked');
  });

  it("doesn't claim a sign-in it couldn't check", () => {
    expect(signInKind({ available: true, authenticated: true, authUnchecked: true, cliSignIn })).toBe('unchecked');
  });

  it('says not installed only for an agent that runs its own program', () => {
    const missing: AgentPrerequisiteStatus = { available: false, authenticated: false, installCommand: 'npm i -g x', cliSignIn };
    expect(signInKind({ ...missing, installRequired: true, apiKey: { ...apiKey, saved: true } })).toBe('not-installed');
    // Claude runs on the SDK's own copy: without the CLI it is only signed out,
    // and a key or a sign-in from the environment still works.
    expect(signInKind(missing)).toBe('signed-out');
    expect(signInKind({ ...missing, authenticated: true, authMethod: 'ANTHROPIC_API_KEY' })).toBe('signed-in');
  });
});

describe('signInBadge()', () => {
  it('is green when threads can start, amber when they need you, red when the key failed', () => {
    expect(signInBadge('signed-in')).toEqual({ label: 'Signed in', tone: 'success' });
    expect(signInBadge('key')).toEqual({ label: 'API key', tone: 'success' });
    expect(signInBadge('signed-out')).toEqual({ label: 'Not signed in', tone: 'warning' });
    expect(signInBadge('not-installed')).toEqual({ label: 'Not installed', tone: 'warning' });
    expect(signInBadge('key-refused')).toEqual({ label: 'Key refused', tone: 'danger' });
    expect(signInBadge('key-unchecked')).toEqual({ label: 'Key not checked', tone: 'muted' });
    expect(signInBadge('unchecked')).toEqual({ label: 'Not checked', tone: 'muted' });
  });
});
