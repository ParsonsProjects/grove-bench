import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import type { AgentEvent, SkillInfo } from '../shared/types.js';
import { appStateSaved, resetAppStateForTests, saveSkillSuggestionCache } from './app-state.js';
import {
  normalizeCommand,
  extractActivity,
  tokenize,
  jaccard,
  clusterPrompts,
  findPatterns,
  suggestionFromPattern,
  filterCovered,
  parseDistilled,
  distillSuggestions,
  analyzeRepo,
  getCachedSuggestions,
  dismissSuggestion,
} from './skill-suggestions.js';

function userMsg(text: string): AgentEvent {
  return { type: 'user_message', text };
}

function bash(command: string): AgentEvent {
  return { type: 'assistant_tool_use', toolName: 'Bash', toolInput: { command }, toolUseId: 't', uuid: 'u' };
}

describe('normalizeCommand', () => {
  it('takes the first line, collapses whitespace, caps length', () => {
    expect(normalizeCommand('npm  run   dist\nrm -rf dist')).toBe('npm run dist');
    expect(normalizeCommand('x'.repeat(300)).length).toBe(160);
  });
});

describe('extractActivity', () => {
  it('collects user prompts and Bash commands, filtering noise', () => {
    const activity = extractActivity('s1', [
      userMsg('Update the changelog since the last tag'),
      userMsg('[System] Context was just compacted.'),
      bash('npm run dist && installer.exe'),
      bash('git status'), // stoplisted
      bash('ls -la'),     // stoplisted
      { type: 'assistant_text', text: 'ok', uuid: 'u' },
    ]);
    expect(activity.prompts).toEqual(['Update the changelog since the last tag']);
    expect(activity.bashCommands).toEqual(['npm run dist && installer.exe']);
  });
});

describe('extractActivity skips what Grove wrote', () => {
  it('leaves out runs of a skill and Ask agent messages, which would only suggest the skill itself', () => {
    const activity = extractActivity('s1', [
      userMsg('Use the `release-notes` skill.'),
      userMsg('Use the `release-notes` skill for this task.\n\nTake the top issue labelled agent-ready.'),
      userMsg('Create a new agent skill named `notes` as `.agents/skills/notes/SKILL.md` in this repository.'),
      userMsg('Draft the release notes for the next version'),
    ]);
    expect(activity.prompts).toEqual(['Draft the release notes for the next version']);
  });
});

describe('extractActivity and the prompts of Grove\'s buttons', () => {
  it('leaves them out: they are the same in every thread', () => {
    const activity = extractActivity('s1', [
      userMsg('Create a pull request for this branch (feat/x) targeting main.\n- Push the branch.'),
      userMsg('CI is failing on PR #4 for this branch (feat/x). Failing checks: test.'),
      userMsg('Fix the flaky checkout spec'),
    ]);
    expect(activity.prompts).toEqual(['Fix the flaky checkout spec']);
  });
});

describe('tokenize / jaccard', () => {
  it('drops stopwords and short tokens', () => {
    const tokens = tokenize('Please can you update the changelog for release');
    expect(tokens.has('please')).toBe(false);
    expect(tokens.has('changelog')).toBe(true);
  });

  it('jaccard is 1 for identical sets and 0 for disjoint', () => {
    const a = tokenize('update changelog release');
    expect(jaccard(a, a)).toBe(1);
    expect(jaccard(a, tokenize('fix flaky checkout spec'))).toBe(0);
  });
});

describe('requests in other alphabets', () => {
  it.each([
    ['Russian', ['обнови список изменений перед выпуском версии', 'обнови список изменений перед новым выпуском']],
    ['Greek', ['ενημέρωσε το αρχείο αλλαγών πριν την έκδοση', 'ενημέρωσε το αρχείο αλλαγών πριν τη νέα έκδοση']],
    ['Japanese', ['リリース前に変更履歴を更新してください', 'リリース前に変更履歴を更新して']],
    ['Chinese', ['发布之前请更新更新日志', '发布之前请更新日志']],
    ['Korean', ['릴리스 전에 변경 로그 업데이트', '릴리스 전에 변경 로그를 업데이트']],
    ['Thai', ['อัปเดตบันทึกการเปลี่ยนแปลงก่อนออกรุ่น', 'อัปเดตบันทึกการเปลี่ยนแปลงก่อนออกรุ่นใหม่']],
  ])('puts alike ones in %s together, and gives them a name Add skill takes', (_language, texts) => {
    const clusters = clusterPrompts(texts.map((text, i) => ({ sessionId: `s${i}`, text })));
    expect(clusters.map((c) => c.sessionCount)).toEqual([2]);
    expect(suggestionFromPattern({ kind: 'prompt', label: texts[0], sessionCount: 2, occurrences: 2, examples: texts }).name).toBe('recurring-workflow');
  });

  it('keeps unlike ones apart', () => {
    expect(clusterPrompts([
      { sessionId: 's1', text: 'リリース前に変更履歴を更新してください' },
      { sessionId: 's2', text: 'ログイン画面の不具合を直してください' },
    ])).toHaveLength(2);
  });
});

describe('clusterPrompts', () => {
  it('groups similar prompts and counts distinct sessions', () => {
    const clusters = clusterPrompts([
      { sessionId: 's1', text: 'Update the changelog with merged PRs since the last tag' },
      { sessionId: 's2', text: 'Update changelog with the PRs merged since last tag please' },
      { sessionId: 's2', text: 'Update the changelog with merged PRs since the tag' },
      { sessionId: 's3', text: 'Fix the flaky checkout e2e spec on CI' },
    ]);
    expect(clusters).toHaveLength(2);
    const changelog = clusters.find((c) => c.label.includes('changelog'))!;
    expect(changelog.samples).toHaveLength(3);
    expect(changelog.sessionCount).toBe(2);
  });

  it('skips prompts too short to identify a workflow', () => {
    expect(clusterPrompts([{ sessionId: 's1', text: 'fix it' }])).toHaveLength(0);
  });
});

describe('findPatterns', () => {
  const activity = (sessionId: string, prompts: string[], bashCommands: string[] = []) =>
    ({ sessionId, prompts, bashCommands });

  it('emits prompt patterns only at the session threshold', () => {
    const prompt = 'Update the changelog with merged PRs since the last tag';
    const two = [activity('s1', [prompt]), activity('s2', [prompt])];
    expect(findPatterns(two, 3)).toHaveLength(0);
    const three = [...two, activity('s3', [prompt])];
    const patterns = findPatterns(three, 3);
    expect(patterns).toHaveLength(1);
    expect(patterns[0]).toMatchObject({ kind: 'prompt', sessionCount: 3, occurrences: 3 });
  });

  it('emits command patterns across sessions with total occurrences', () => {
    const cmd = 'npm run dist && installer.exe';
    const activities = [
      activity('s1', [], [cmd, cmd]),
      activity('s2', [], [cmd]),
      activity('s3', [], [cmd]),
    ];
    const patterns = findPatterns(activities, 3);
    expect(patterns).toEqual([
      expect.objectContaining({ kind: 'command', label: cmd, sessionCount: 3, occurrences: 4 }),
    ]);
  });
});

describe('suggestionFromPattern', () => {
  it('builds a kebab-case name and stable id', () => {
    const suggestion = suggestionFromPattern({
      kind: 'prompt',
      label: 'Update the changelog with merged PRs',
      sessionCount: 4,
      occurrences: 6,
      examples: ['Update the changelog with merged PRs'],
    });
    expect(suggestion.name).toBe('update-changelog-merged');
    // Saved dismissals hold this id, so it must stay the same between versions
    expect(suggestion.id).toBe('d16e9436');
    expect(suggestion.rationale).toContain('4 threads');
  });
});

describe('filterCovered', () => {
  const existing: SkillInfo[] = [
    { name: 'changelog-update', description: 'Update the changelog from merged PRs', source: 'project' },
  ];

  it('drops suggestions matching an existing name or overlapping description', () => {
    const covered = suggestionFromPattern({
      kind: 'prompt', label: 'update the changelog from merged PRs', sessionCount: 3, occurrences: 3, examples: [],
    });
    expect(filterCovered([covered], existing)).toHaveLength(0);
  });

  it('counts a command as covered only by a skill that names that command', () => {
    const command = (label: string) => suggestionFromPattern({ kind: 'command', label, sessionCount: 3, occurrences: 3, examples: [label] });
    const lint: SkillInfo[] = [{ name: 'check-style', description: 'Use when the workflow needs: npm run lint', source: 'project' }];
    const names = (list: { evidence: string[] }[]) => list.map((s) => s.evidence[0]);
    expect(names(filterCovered(['npm run lint', 'npm run lint:fix', 'npm run dist'].map(command), lint))).toEqual(['npm run lint:fix', 'npm run dist']);
  });

  it('keeps unrelated suggestions', () => {
    const unrelated = suggestionFromPattern({
      kind: 'command', label: 'npm run dist && installer.exe', sessionCount: 3, occurrences: 3, examples: [],
    });
    expect(filterCovered([unrelated], existing)).toHaveLength(1);
  });
});

describe('parseDistilled', () => {
  it('extracts a fenced JSON array and validates it', () => {
    const reply = 'Here you go:\n```json\n[{"patternIndex":0,"name":"changelog-update","description":"d","instructions":"i","rationale":"r"}]\n```';
    expect(parseDistilled(reply)).toHaveLength(1);
  });

  it("drops items with a name Add skill wouldn't take, keeps the rest, and rejects malformed replies", () => {
    const item = (name: string) => ({ patternIndex: 0, name, description: 'd', instructions: 'i', rationale: 'r' });
    expect(parseDistilled(JSON.stringify([item('Bad Name'), item('trailing-'), item('a'.repeat(65)), item('fine-name')])))
      .toEqual([item('fine-name')]);
    expect(parseDistilled('no json here')).toBeNull();
    expect(parseDistilled('[not json]')).toBeNull();
    // None is an answer; items that are all wrong aren't one.
    expect(parseDistilled('```json\n[]\n```')).toEqual([]);
    expect(parseDistilled(JSON.stringify([item('Bad Name')]))).toBeNull();
  });
});

describe('distillSuggestions', () => {
  it('maps model output back to pattern evidence and drops bad indices', async () => {
    const candidates = [
      { kind: 'command' as const, label: 'npm run dist', sessionCount: 3, occurrences: 5, examples: ['npm run dist'] },
    ];
    const generateText = vi.fn().mockResolvedValue(JSON.stringify([
      { patternIndex: 0, name: 'dist-build', description: 'd', instructions: 'i', rationale: 'r' },
      { patternIndex: 7, name: 'ghost', description: 'd', instructions: 'i', rationale: 'r' },
    ]));
    const result = await distillSuggestions(generateText, candidates);
    expect(result).toHaveLength(1);
    expect(result![0]).toMatchObject({
      name: 'dist-build',
      id: '6893d559', // the id of the pattern's label, 'npm run dist'
      evidence: ['npm run dist'],
      sessionCount: 3,
    });
  });
});

describe('analyzeRepo (integration)', () => {
  let eventsDir: string;
  let stateDir: string;
  const repoPath = 'C:/repo';

  beforeEach(() => {
    eventsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-events-'));
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grove-state-'));
    vi.mocked(app.getPath).mockReturnValue(stateDir);
    // App state is read once and kept in memory: start each test from its
    // own (empty) folder.
    resetAppStateForTests();
  });

  afterEach(async () => {
    await appStateSaved();
    fs.rmSync(eventsDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  function writeLog(sessionId: string, events: AgentEvent[]) {
    fs.writeFileSync(
      path.join(eventsDir, `${sessionId}.jsonl`),
      events.map((e) => JSON.stringify(e)).join('\n') + '\n',
    );
  }

  it('mines logs, caches suggestions, and honors dismissals across runs', async () => {
    const prompt = 'Update the changelog with merged PRs since the last tag';
    for (const id of ['s1', 's2', 's3']) writeLog(id, [userMsg(prompt)]);

    const opts = { repoPath, sessionIds: ['s1', 's2', 's3'], eventsDir, existingSkills: [] };
    const suggestions = await analyzeRepo(opts);
    expect(suggestions).toHaveLength(1);
    expect(getCachedSuggestions(repoPath)).toEqual(suggestions);

    dismissSuggestion(repoPath, suggestions[0].id);
    expect(getCachedSuggestions(repoPath)).toHaveLength(0);

    // Re-analysis must not resurrect a dismissed suggestion
    expect(await analyzeRepo(opts)).toHaveLength(0);
  });

  it('keeps a prompt suggestion dismissed after older threads drop out of the ones read', async () => {
    const prompts = [
      'update the changelog for release notes today',
      'update changelog release notes please now',
      'update the changelog release notes again',
      'update changelog for release notes now',
    ];
    prompts.forEach((prompt, i) => writeLog(`s${i + 1}`, [userMsg(prompt)]));
    const first = await analyzeRepo({ repoPath, sessionIds: ['s1', 's2', 's3'], eventsDir, existingSkills: [] });
    expect(first).toHaveLength(1);
    dismissSuggestion(repoPath, first[0].id);

    // The cluster now starts from s2's prompt, so its id is new.
    expect(await analyzeRepo({ repoPath, sessionIds: ['s2', 's3', 's4'], eventsDir, existingSkills: [] })).toEqual([]);
  });

  /** Three threads that each ran these commands. */
  const writeCommands = (...commands: string[]) => {
    for (const id of ['s1', 's2', 's3']) writeLog(id, commands.map(bash));
  };
  const threads = () => ({ repoPath, sessionIds: ['s1', 's2', 's3'], eventsDir, existingSkills: [] as SkillInfo[] });
  /** A model that names a skill for each pattern `worth` says yes to. */
  const model = (worth: (label: string) => boolean = () => true) => vi.fn(async (_system: string, user: string) => {
    const patterns = JSON.parse(user) as { label: string }[];
    return JSON.stringify(patterns.flatMap(({ label }, patternIndex) => (worth(label)
      ? [{ patternIndex, name: `skill-${label.split(' ').at(-1)}`, description: `For ${label}`, instructions: 'i', rationale: 'r' }]
      : [])));
  });
  const askedAbout = (generateText: ReturnType<typeof model>) => generateText.mock.calls.map(([, user]) => (JSON.parse(user) as { label: string }[]).map((p) => p.label));
  const labels = (list: { evidence: string[] }[]) => list.map((s) => s.evidence[0]);

  it("asks the model about each pattern once, and keeps what it said", async () => {
    writeCommands('tool one', 'tool two');
    const generateText = model((label) => label !== 'tool two');
    const first = await analyzeRepo({ ...threads(), generateText });
    expect(first.map((s) => s.name)).toEqual(['skill-one']);
    expect(await analyzeRepo({ ...threads(), generateText })).toEqual(first);
    expect(generateText).toHaveBeenCalledTimes(1);

    // Only the new one is asked about.
    writeCommands('tool one', 'tool two', 'tool three');
    expect(labels(await analyzeRepo({ ...threads(), generateText }))).toEqual(['tool one', 'tool three']);
    expect(askedAbout(generateText)).toEqual([['tool one', 'tool two'], ['tool three']]);
  });

  it('takes an empty answer for none, and asks no more', async () => {
    writeCommands('tool one');
    const generateText = vi.fn(async () => '[]');
    expect(await analyzeRepo({ ...threads(), generateText })).toEqual([]);
    expect(await analyzeRepo({ ...threads(), generateText })).toEqual([]);
    expect(getCachedSuggestions(repoPath)).toEqual([]);
    expect(generateText).toHaveBeenCalledTimes(1);
  });

  it("falls back to its own drafts when the answer makes no sense, asking again only when there was none", async () => {
    writeCommands('tool one');
    const generateText = vi.fn(async () => 'not json at all');
    generateText.mockRejectedValueOnce(new Error('offline'));
    for (let i = 0; i < 3; i++) {
      expect((await analyzeRepo({ ...threads(), generateText })).map((s) => s.name)).toEqual(['tool-one']);
    }
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it('leaves out dismissed and covered patterns before the cut, so the ones behind them get their turn', async () => {
    const commands = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].map((x) => `tool ${x}`);
    writeCommands(...commands);
    const generateText = model();
    const first = await analyzeRepo({ ...threads(), generateText });
    expect(labels(first)).toEqual(commands.slice(0, 8));
    for (const s of first) dismissSuggestion(repoPath, s.id);
    const existingSkills: SkillInfo[] = [{ name: 'x', description: 'Use when the workflow needs: tool i', source: 'project' }];
    expect(labels(await analyzeRepo({ ...threads(), existingSkills, generateText }))).toEqual(['tool j', 'tool k']);
    expect(askedAbout(generateText)).toEqual([commands.slice(0, 8), ['tool j', 'tool k']]);
  });

  it('dismisses one command, not every one that starts like it', async () => {
    writeCommands('npm run build', 'npm run lint', 'npm run dist');
    const first = await analyzeRepo(threads());
    expect(first.map((s) => s.name)).toEqual(['npm-run-build', 'npm-run-lint', 'npm-run-dist']);
    dismissSuggestion(repoPath, first[0].id);
    expect(labels(await analyzeRepo(threads()))).toEqual(['npm run lint', 'npm run dist']);
  });

  it("keeps the suggestions an earlier version saved, without asking about them again", async () => {
    writeCommands('tool one');
    const { kind: _, ...old } = suggestionFromPattern({ kind: 'command', label: 'tool one', sessionCount: 3, occurrences: 3, examples: ['tool one'] });
    saveSkillSuggestionCache(repoPath, { suggestions: [{ ...old, name: 'by-the-model' }], dismissedIds: [], analyzedAt: 1 });
    const generateText = model();
    expect((await analyzeRepo({ ...threads(), generateText })).map((s) => s.name)).toEqual(['by-the-model']);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('leaves out one dismissed while the model answered', async () => {
    writeCommands('tool one', 'tool two');
    const [one] = await analyzeRepo(threads());
    const answer = model();
    const generateText = vi.fn(async (system: string, user: string) => {
      dismissSuggestion(repoPath, one.id);
      return answer(system, user);
    });
    expect(labels(await analyzeRepo({ ...threads(), generateText }))).toEqual(['tool two']);
  });

  it('makes no model call when the heuristics find nothing', async () => {
    writeLog('s1', [userMsg('One-off request that never recurs anywhere')]);
    const generateText = vi.fn();
    const result = await analyzeRepo({
      repoPath, sessionIds: ['s1'], eventsDir, existingSkills: [], generateText,
    });
    expect(result).toHaveLength(0);
    expect(generateText).not.toHaveBeenCalled();
  });
});
