import type { BadgeTone } from '$lib/components/ui/badge/variants.js';
import type { AgentPrerequisiteStatus } from '../../shared/types.js';

/** Where an agent's sign-in stands, as Settings > Agents shows it: the badge
 *  on the agent's card and the steps its Sign-in row offers. */
export type SignInKind = 'not-installed' | 'key-refused' | 'key' | 'key-unchecked' | 'unchecked' | 'signed-in' | 'signed-out';

/** Whether the agent has a sign-in to show at all: a key it takes, a CLI
 *  sign-in or an install command. Agents with none get no Sign-in row.
 *  Narrows only when true: false can still be a status, with none of them. */
export function hasSignIn(status: AgentPrerequisiteStatus | undefined): status is AgentPrerequisiteStatus & SignInParts {
  return !!status && !!(status.apiKey || status.cliSignIn || status.installCommand);
}

/** One of these is set on a status hasSignIn accepts. A predicate's type
 *  narrows the false branch to what it excludes, so it names a type a status
 *  without them isn't, rather than the status type itself. */
type SignInParts =
  | { apiKey: NonNullable<AgentPrerequisiteStatus['apiKey']> }
  | { cliSignIn: NonNullable<AgentPrerequisiteStatus['cliSignIn']> }
  | { installCommand: string };

export function signInKind(status: AgentPrerequisiteStatus): SignInKind {
  // An agent that runs its own installed program can't start without it,
  // whatever its credentials (ACP agents; Claude runs on the SDK's copy).
  if (!status.available && status.installRequired) return 'not-installed';
  // A saved key wins over any CLI sign-in, once it has been checked.
  if (status.apiKey?.saved) return status.apiKey.rejected ? 'key-refused' : status.apiKey.unverified ? 'key-unchecked' : 'key';
  if (status.authUnchecked) return 'unchecked';
  if (status.authenticated) return 'signed-in';
  return 'signed-out';
}

const BADGES: Record<SignInKind, { label: string; tone: BadgeTone }> = {
  'not-installed': { label: 'Not installed', tone: 'warning' },
  'key-refused': { label: 'Key refused', tone: 'danger' },
  key: { label: 'API key', tone: 'success' },
  'key-unchecked': { label: 'Key not checked', tone: 'muted' },
  unchecked: { label: 'Not checked', tone: 'muted' },
  'signed-in': { label: 'Signed in', tone: 'success' },
  'signed-out': { label: 'Not signed in', tone: 'warning' },
};

/** The badge for `kind`: green when threads can start, amber when they need
 *  you, red when the saved key failed, grey when it isn't known. */
export function signInBadge(kind: SignInKind): { label: string; tone: BadgeTone } {
  return BADGES[kind];
}
