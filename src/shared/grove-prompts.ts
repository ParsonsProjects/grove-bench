/**
 * The messages Grove writes for the user: its buttons (Create pull request,
 * Fix CI, Resolve conflicts, sending review comments...), a skill's run, a
 * follow-up, Continue. They read much the same in every thread, so nothing
 * that looks for what the user keeps asking counts them. The window writes
 * them (renderer/lib/pr-prompt.ts, review-prompt.ts), and
 * grove-prompts.test.ts there checks that each is known here.
 */
import { isSkillPrompt } from './skill-line.js';
import { CONTINUE_PROMPT } from './cut-off.js';

/** How one about a linked project starts (inLinkedProject). */
const LINKED_LEAD = /^This is about [^\n]+, the other project you work in here[^\n]*\n\n/;

const LEADS = [
  /^Create a pull request for this branch \(/,
  /^PR #\d+ for this branch \(/,
  /^GitHub has (?:\d+ )?commits? of this branch \(/,
  /^Git would refuse to push this branch \(/,
  /^Review pull request #\d+, titled "/,
  /^CI is failing on PR #\d+ for this branch \(/,
  /^Address the review feedback on PR #\d+ for this branch \(/,
  /^Please address the following (?:\d+ )?review comments? on the current changes\./,
];

/** The line a thread started from a follow-up ends its message with. */
const FOLLOW_UP = /\n\(This is follow-up [^\s.]+\./;

/** Whether Grove wrote a message, rather than the user. */
export function isGrovePrompt(text: string): boolean {
  const own = text.trim().replace(LINKED_LEAD, '');
  return own.startsWith('[System]')
    || own.startsWith(CONTINUE_PROMPT)
    || isSkillPrompt(own)
    || FOLLOW_UP.test(own)
    || LEADS.some((lead) => lead.test(own));
}
