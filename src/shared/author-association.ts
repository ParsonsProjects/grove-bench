/** What GitHub calls those who can push to a repository. Their comments can be
 *  answered unattended; anyone else's wait for you. */
const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export function isTrustedAssociation(association: string): boolean {
  return TRUSTED_ASSOCIATIONS.has(association.toUpperCase());
}
