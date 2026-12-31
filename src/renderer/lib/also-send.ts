/**
 * A new thread's message sent to more agents or models as well (Also send to,
 * DraftAlsoTo): each in a thread of its own, on its own branch and copy of
 * the project, so their answers can be compared.
 */

/** An agent and model a draft is also sent to. */
export interface AlsoTo {
  agentId: string;
  /** '' for an agent that lists no models: it picks its own. */
  model: string;
  /** The model's name, or the agent's when it has none. */
  label: string;
}

/** Each is a whole thread, with a worktree and its own use of tokens. */
export const MAX_ALSO_TO = 4;

export const sameTarget = (a: Pick<AlsoTo, 'agentId' | 'model'>, b: Pick<AlsoTo, 'agentId' | 'model'>): boolean =>
  a.agentId === b.agentId && a.model === b.model;

/** What to call each thread: its model, with the agent where the model's name
 *  alone doesn't tell them apart: two agents have it (two Claude accounts,
 *  say), or it is only "Auto" or "Default". */
export function threadLabels(targets: readonly AlsoTo[], agentName: (id: string) => string): string[] {
  return targets.map((t) => (/^(auto|default)\b/i.test(t.label) || targets.some((o) => o !== t && o.label === t.label)
    ? [agentName(t.agentId), t.label].filter((part, i, all) => all.indexOf(part) === i).join(' ')
    : t.label));
}

/** The branch of a thread that can't have the one typed, as the first thread
 *  has it: the name with the model on the end. */
export function branchFor(branchName: string, label: string): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${branchName}-${slug || 'also'}`;
}
