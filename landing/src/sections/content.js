// The page's copy. Facts follow README.md, docs/help and the app source.

import { links } from '../lib/brand.js';

export const DOCS = 'https://github.com/ParsonsProjects/grove-bench/tree/main/docs/help';
export const README = 'https://github.com/ParsonsProjects/grove-bench#readme';
export { links };


export const FOUNDER = {
  // Shown as a commit: the title is its subject line, so no full stop.
  title: 'For the developer with more ideas than hands',
  commit: '7f3a9c2e41b8d05a6c19f3e2b7d4a8c0e5f1b923',
  paragraphs: [
    'I wanted to hand out more than one task at a time. Running AI agents one after another meant a lot of waiting. Running them side by side in the same folder meant they edited the same files and broke each other’s tests.',
    'Git already had the fix: worktrees. A separate copy of the project for each task, on its own branch. Grove Bench gives every thread one, with its own terminal, so you can start three tasks, step away, and review each one on its own.',
    'The little characters are there so you never have to wonder. One look at the sidebar says who’s working, who needs you and who’s done.',
    'It’s free and source-available. I hope it gives you back some of the time it gave me.',
  ],
  name: 'Parsons Projects',
};

// Said plainly, straight after the founder note, so nobody is surprised later.
export const HONEST = {
  title: 'A hobby project, vibe coded.',
  lede: 'Grove Bench is something I build on the side, in my spare time. It’s vibe coded: AI agents write the code while I steer. You should know that before you install it.',
  points: [
    { title: 'Bugs are likely.', text: 'Some will be small, some may get in your way.' },
    { title: 'Things change.', text: 'Features, settings and names may change or disappear between releases.' },
    { title: 'Help comes when I have time.', text: 'It’s one person, not a company with a support team.' },
    { title: 'Keep your work safe.', text: 'Commit or back up anything you can’t lose before you point agents at it.' },
  ],
};

// `where` is where each one lives in the app (docs/help).
export const FEATURES = [
  {
    key: 'worktrees',
    where: 'New thread',
    title: 'A branch for every agent',
    text: 'Each thread gets its own git worktree, branch and terminal. Your checkout stays as it is.',
  },
  {
    key: 'permissions',
    where: 'In the thread',
    title: 'It asks before it acts',
    text: 'Pick a mode per thread: Ask, Plan, Edit, Auto or Read-\u2060safe. Anything outside it waits for you.',
  },
  {
    key: 'status',
    where: 'Sidebar',
    title: 'Status at a glance',
    text: 'Typing means working. An amber question mark means it needs you. A wave means it finished.',
  },
  {
    key: 'checkpoints',
    where: 'Changes → By turn',
    title: 'Every message is a checkpoint',
    text: 'Went the wrong way? Rewind the files and the thread to before any message you sent.',
  },
  {
    key: 'sleep',
    where: 'Settings → Tending',
    title: 'Naps when idle',
    text: 'After 30 idle minutes a thread’s agent sleeps to save memory and CPU, then wakes where it left off.',
  },
  {
    key: 'context',
    where: 'Message box',
    title: 'Watch the context fill',
    text: 'A strip of grove grows along the message box as the context window fills, and thins out after /compact.',
  },
];

export const STEPS = [
  { ui: 'Add a project', title: 'Add a project', text: 'Pick a folder on your computer, ideally a git repository.' },
  {
    ui: '+ New',
    title: 'Hand out tasks',
    text: 'Describe what you want. It starts on a new branch in its own worktree. Start another whenever you like.',
  },
  {
    ui: 'Create PR with agent',
    title: 'Review and ship',
    text: 'Read the diff in the Changes tab, then open a pull request, or merge the branch your usual way.',
  },
];

export const INCLUDED = [
  'several threads at once, each in its own worktree',
  'a real terminal for every thread',
  'permission modes, checkpoints and rewind',
  'project memory shared across threads',
  'cost, tokens and time across every thread and model',
  'updates that download in the background and install when you quit',
];

export const FAQ = [
  {
    q: 'Is it really free?',
    a: 'Yes. Grove Bench is free and source-available under FSL-1.1-MIT. You only pay for the AI: your plan with the agent’s provider, or API usage it bills you for.',
  },
  {
    q: 'What do I need?',
    a: '64-bit (x64) Windows 10 or later, and an agent. For Claude, that’s a Claude plan (Pro, Max, Team or Enterprise) with Claude Code installed and signed in, or an Anthropic API key. Other agents you install and sign in to yourself. Git 2.23 or later is recommended: older versions can’t rewind a thread’s edits, and without git, threads edit your folder in place.',
  },
  {
    q: 'Which agents does it work with?',
    a: 'Claude Code, Gemini CLI and GitHub Copilot CLI. OpenCode, Kiro CLI and Antigravity CLI are in alpha: turn them on in Settings. You can also add another agent that speaks the Agent Client Protocol.',
  },
  { q: 'Does it run on Mac or Linux?', a: 'No. Grove Bench is a Windows app.' },
  {
    q: 'Will the agents overwrite each other’s work?',
    a: 'Not by default. In a git project each thread works in its own worktree, on its own branch, unless you pick Project folder, where threads edit your files in place. Branches that change the same lines can still conflict when you merge them, as with any branches.',
  },
  {
    q: 'Do I have to name the branches?',
    a: 'No. A new branch starts as grove/ plus an id, and is renamed from your message after the first reply. Put a ticket ID in your message and it’s included.',
  },
  {
    q: 'Can an agent run commands without asking?',
    a: 'Only if you let it. In Ask mode Claude checks before each edit, and each command that isn’t read-only. Other agents have to ask first for that to hold. Edit lets file edits through, Auto lets Claude’s classifier decide, and Read-safe lets edits and read-only commands through.',
  },
  {
    q: 'Where is my API key kept?',
    a: 'Encrypted on your computer. If you use a Claude plan instead, Grove Bench never sees your sign-in: Claude Code reads it itself.',
  },
  {
    q: 'Does it send my code anywhere?',
    a: 'Only to the AI you choose. Your agent sends what it reads to its provider, as it always does, and if you set up a model API for small jobs, what they need goes to that one. Anonymous usage data is off unless you agree to it and never includes code, and crash reports are cut down first, to keep prompts, code and project folders out of them.',
  },
  {
    q: 'Why does Windows warn me when I install it?',
    a: 'The installer isn’t code signed yet, so SmartScreen shows “Windows protected your PC”. Choose More info, then Run anyway.',
  },
  { q: 'Can I turn the characters off?', a: 'Yes: Settings → The grove → Show grove characters.' },
];

export const FOOTER = [
  { label: 'github', href: links.github },
  { label: 'help pages', href: DOCS },
  { label: 'contributing', href: links.contributing },
  { label: 'license', href: links.license },
];
