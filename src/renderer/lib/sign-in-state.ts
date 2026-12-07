import type { BadgeTone } from '$lib/components/ui/badge/variants.js';
import type { AgentPrerequisiteStatus } from '../../shared/types.js';

/** Where an agent's sign-in stands, as Settings > Agents shows it: the badge
 *  on the agent's card and the steps its Sign-in row offers. */
export type SignInKind = 'not-installed' | 'key-refused' | 'key' | 'unchecked' | 'signed-in' | 'signed-out';

/** Whether the agent has a sign-in to show at all: a key it takes, a CLI
 *  sign-in or an install command. Agents with none get no Sign-in row. */
export function hasSignIn(status: AgentPrerequisiteStatus | undefined): status is AgentPrerequisiteStatus {
  return !!status && !!(status.apiKey || status.cliSignIn || status.installCommand);
}

export function signInKind(status: AgentPrerequisiteStatus): SignInKind {
  // An agent that runs its own installed program can't start without it,
  // whatever its credentials (ACP agents; Claude runs on the SDK's copy).
  if (!status.available && status.installRequired) return 'not-installed';
  // A saved key wins over any CLI sign-in.
  if (status.apiKey?.saved) return status.apiKey.rejected ? 'key-refused' : 'key';
  if (status.authUnchecked) return 'unchecked';
  if (status.authenticated) return 'signed-in';
  return 'signed-out';
}

const BADGES: Record<SignInKind, { label: string; tone: BadgeTone }> = {
  'not-installed': { label: 'Not installed', tone: 'warning' },
  'key-refused': { label: 'Key refused', tone: 'danger' },
  key: { label: 'API key', tone: 'success' },
  unchecked: { label: 'Not checked', tone: 'muted' },
  'signed-in': { label: 'Signed in', tone: 'success' },
  'signed-out': { label: 'Not signed in', tone: 'warning' },
};

/** The badge for `kind`: green when threads can start, amber when they need
 *  you, red when the saved key failed, grey when it isn't known. */
export function signInBadge(kind: SignInKind): { label: string; tone: BadgeTone } {
  return BADGES[kind];
}
