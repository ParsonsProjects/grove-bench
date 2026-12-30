import { describe, it, expect } from 'vitest';
import { isTrustedAssociation } from './author-association.js';

describe('isTrustedAssociation()', () => {
  it('trusts owner, member, and collaborator', () => {
    expect(isTrustedAssociation('OWNER')).toBe(true);
    expect(isTrustedAssociation('member')).toBe(true);
    expect(isTrustedAssociation('COLLABORATOR')).toBe(true);
  });

  it('does not trust contributors or outsiders', () => {
    expect(isTrustedAssociation('CONTRIBUTOR')).toBe(false);
    expect(isTrustedAssociation('NONE')).toBe(false);
    expect(isTrustedAssociation('')).toBe(false);
  });
});
