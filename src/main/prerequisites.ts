import type { AgentPrerequisiteStatus, PrerequisiteStatus } from '../shared/types.js';
import { gitVersion } from './git.js';
import { ghVersion, ghAuthenticated } from './gh.js';
import { adapterRegistry } from './adapters/index.js';
import type { AdapterPrerequisiteStatus, AgentAdapter } from './adapters/types.js';
import { MIN_GIT } from '../shared/prerequisites.js';
import { findInstalled } from './windows-path.js';
import { canStoreApiKey, hasApiKey, isApiKeyRejected, isApiKeyUnverified } from './credentials.js';

/** What the last check didn't find, so the next looks for a new install. */
const missing = { git: false, gh: false };

export async function checkGit(): Promise<PrerequisiteStatus['git']> {
  const info = await findInstalled(gitVersion, missing.git);
  missing.git = !info;
  if (!info) {
    return { available: false };
  }
  const meetsMinimum =
    info.major > MIN_GIT.major ||
    (info.major === MIN_GIT.major && info.minor >= MIN_GIT.minor);
  return {
    available: true,
    version: info.version,
    meetsMinimum,
  };
}

/** GitHub CLI detection — optional; only gates PR automation in the UI. */
export async function checkGh(): Promise<NonNullable<PrerequisiteStatus['gh']>> {
  const version = await findInstalled(ghVersion, missing.gh);
  missing.gh = !version;
  if (!version) {
    return { available: false };
  }
  return {
    available: true,
    version,
    authenticated: await ghAuthenticated(),
  };
}

/**
 * Git and agent status. Nothing here blocks the app: git only gates git-backed
 * features and agent credentials are asked for when a conversation starts.
 * Deliberately excludes the GitHub CLI, whose auth check hits the network and
 * is slower than the rest.
 */
export async function checkCorePrerequisites(): Promise<PrerequisiteStatus> {
  const [git, agents] = await Promise.all([checkGit(), checkAgents()]);
  return { git, agents };
}

export async function checkAllPrerequisites(): Promise<PrerequisiteStatus> {
  const [git, agents, gh] = await Promise.all([checkGit(), checkAgents(), checkGh()]);
  return { git, agents, gh };
}

/** Every registered agent, checked in parallel. One agent failing its check
 *  (a crashed CLI, a bug in an adapter) doesn't hide the others. */
export async function checkAgents(): Promise<Record<string, AgentPrerequisiteStatus>> {
  const entries = await Promise.all(adapterRegistry.list().map(async (adapter) => {
    let raw: AdapterPrerequisiteStatus;
    try {
      raw = await adapter.checkPrerequisites();
    } catch (err) {
      raw = { available: false, errorMessage: `${adapter.displayName} check failed: ${err instanceof Error ? err.message : String(err)}` };
    }
    return [adapter.id, buildAgentStatus(raw, adapter)] as const;
  }));
  return Object.fromEntries(entries);
}

/** What the renderer needs to offer API key entry for `adapter`, without the
 *  key itself. Undefined when the adapter takes no API key. */
export function apiKeyState(adapter: AgentAdapter): AgentPrerequisiteStatus['apiKey'] {
  if (!adapter.apiKey) return undefined;
  const saved = hasApiKey(adapter.id);
  return {
    label: adapter.apiKey.label,
    helpUrl: adapter.apiKey.helpUrl,
    ...(adapter.apiKey.billingNote ? { billingNote: adapter.apiKey.billingNote } : {}),
    saved,
    canStore: canStoreApiKey(),
    ...(saved && isApiKeyRejected(adapter.id) ? { rejected: true } : {}),
    ...(saved && isApiKeyUnverified(adapter.id) ? { unverified: true } : {}),
  };
}

function buildAgentStatus(agentStatus: AdapterPrerequisiteStatus, adapter: AgentAdapter): AgentPrerequisiteStatus {
  // Build error/auth message from adapter when not available or not authenticated
  let errorMessage: string | undefined;
  let authErrorMessage: string | undefined;
  if (!agentStatus.available) {
    errorMessage = agentStatus.errorMessage ?? 'Agent CLI not found.';
  }
  if (agentStatus.available && !agentStatus.authenticated) {
    authErrorMessage = adapter.authErrorMessage;
  }

  return {
    available: agentStatus.available,
    path: agentStatus.path,
    authenticated: agentStatus.authenticated,
    ...(agentStatus.authUnchecked ? { authUnchecked: true } : {}),
    authMethod: agentStatus.authMethod,
    email: agentStatus.email,
    errorMessage,
    authErrorMessage,
    ...(agentStatus.authMessage ? { authMessage: agentStatus.authMessage } : {}),
    ...(!agentStatus.available && agentStatus.installCommand ? { installCommand: agentStatus.installCommand } : {}),
    ...(agentStatus.installRequired ? { installRequired: true } : {}),
    ...(agentStatus.testedVersion ? { testedVersion: agentStatus.testedVersion } : {}),
    ...(agentStatus.version ? { version: agentStatus.version } : {}),
    ...(adapter.checkSignIn ? { signInCheckable: true } : {}),
    apiKey: apiKeyState(adapter),
    ...(adapter.cliSignIn ? { cliSignIn: { ...adapter.cliSignIn } } : {}),
  };
}
