/**
 * Pure utility functions shared between agent-session.ts and adapters.
 */

import path from 'node:path';
import { TOOL_RULE_KEYWORDS, subagentParent } from '../shared/types.js';
import type { ToolCategory, ToolRule } from '../shared/types.js';
import { parseToolRule } from '../shared/tool-rules.js';
import { POWERSHELL_ALIASES } from './powershell-aliases.js';
import { groveToolOf } from '../shared/grove-tools.js';
import { ownEventIndexes } from './agent-conversation.js';

export { parseToolRule };

/**
 * True if `child` resolves to a location inside (or equal to) `parent`.
 * Uses path.relative rather than string-prefix matching, so "/repo/src-secret"
 * is correctly treated as OUTSIDE "/repo/src". path.relative on win32 compares
 * case-insensitively and returns an absolute path across drives, both of which
 * this handles.
 */
export function isPathInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

/** Tool results are kept only for display, replay and memory extraction:
 *  the model already received the full text. The session caps what it keeps,
 *  for every agent, so a test suite or build printing tens of MB doesn't live
 *  in main-process history, the JSONL log and renderer state for the rest of
 *  the session. */
const MAX_TOOL_RESULT_CHARS = 200_000;
const TOOL_RESULT_HEAD_CHARS = 150_000;

export function capToolResult(content: string): string {
  if (content.length <= MAX_TOOL_RESULT_CHARS) return content;
  const tailChars = MAX_TOOL_RESULT_CHARS - TOOL_RESULT_HEAD_CHARS;
  const omitted = content.length - TOOL_RESULT_HEAD_CHARS - tailChars;
  return `${content.slice(0, TOOL_RESULT_HEAD_CHARS)}\n\n… [${omitted.toLocaleString()} characters omitted] …\n\n${content.slice(content.length - tailChars)}`;
}

/**
 * Environment variable prefixes that leak noisy paths into the LLM context.
 */
export const ENV_NOISE_PREFIXES = ['npm_', 'NVM_', 'FNM_', 'VSCODE_', 'ELECTRON_'];

/** `p` with an `app.asar` directory swapped for `app.asar.unpacked`, where
 *  electron-builder puts files that must exist on disk. Unchanged otherwise. */
export function asarUnpackedPath(p: string): string {
  return p.replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked');
}

/**
 * Strip noisy env vars that leak absolute paths into the LLM context,
 * causing the model to use full paths for simple CLI commands.
 */
export function cleanEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !ENV_NOISE_PREFIXES.some(p => key.startsWith(p))
    )
  );
}

/** `env` with `values` set. Windows takes names in any case, and Node starts
 *  a program with only one of `Path` and `PATH`, so there a value replaces
 *  the variable whatever its case. */
export function withEnv(env: Record<string, string>, values: Record<string, string>, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const names = new Set(Object.keys(values).map((name) => name.toLowerCase()));
  const kept = platform === 'win32' ? Object.entries(env).filter(([name]) => !names.has(name.toLowerCase())) : Object.entries(env);
  return { ...Object.fromEntries(kept), ...values };
}

function globToRegExp(glob: string, ignoreCase = false): RegExp | null {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  try {
    return new RegExp(`^${escaped}$`, ignoreCase ? 'is' : 's');
  } catch {
    return null;
  }
}

/**
 * The part of a tool call a rule's glob is matched against, in neutral
 * terms: the command for shell tools, the target path for edit/read tools,
 * the URL for web fetches, the prompt for sub-agents. Adapters call this so
 * the same rule text works whatever the provider names its fields.
 */
export function toolCallSpecifier(
  toolName: string,
  input: Record<string, unknown> | null | undefined,
  category?: ToolCategory,
): string {
  const str = (key: string): string | null => {
    const v = input?.[key];
    return typeof v === 'string' && v ? v : null;
  };
  switch (category) {
    case 'bash': return str('command') ?? '';
    case 'edit':
    case 'read': return str('file_path') ?? str('notebook_path') ?? str('path') ?? str('pattern') ?? '';
    case 'web_fetch': return str('url') ?? '';
    case 'agent': return str('prompt') ?? str('description') ?? '';
    default:
      // Unknown category: fall back to the most common fields so provider-
      // named rules like Bash(...) keep working for tools we don't classify.
      return str('command') ?? str('file_path') ?? str('url') ?? '';
  }
}

/** An MCP tool's name as `mcp(...)` rules see it, `<server>__<tool>`, or
 *  null for a call that isn't one Grove can tell is an MCP tool: Claude
 *  Code's `mcp__<server>__<tool>`, and Grove's own tools under the names
 *  other agents give them (groveToolOf). ACP doesn't mark other MCP calls. */
function mcpRuleSubject(toolName: string): string | null {
  if (toolName.startsWith('mcp__')) return toolName.slice('mcp__'.length);
  const grove = groveToolOf(toolName);
  return grove ? `${grove.server}__${grove.tool}` : null;
}

/** True when a parsed rule's `<tool>` part covers this tool, ignoring its glob. */
function ruleTargetsTool(rule: { tool: string }, toolName: string, category?: ToolCategory): boolean {
  const keyword = rule.tool.toLowerCase();
  if (keyword === 'mcp') return mcpRuleSubject(toolName) !== null;
  const neutralCategory = TOOL_RULE_KEYWORDS[keyword];
  return (neutralCategory !== undefined && category !== undefined && neutralCategory === category)
    || toolName === rule.tool
    || toolName.startsWith(rule.tool);
}

/** Whether a rule is for this tool, whatever its glob. A tool-wide deny has
 *  matched already where this is asked. */
export function ruleNamesTool(rule: ToolRule, toolName: string, category: ToolCategory): boolean {
  const parsed = parseToolRule(rule.pattern);
  return parsed !== null && parsed.tool.toLowerCase() !== 'mcp' && ruleTargetsTool(parsed, toolName, category);
}

/** Whether a rule is for every call to its tool, whatever the call says. */
export function coversEveryCall(rule: ToolRule): boolean {
  const parsed = parseToolRule(rule.pattern);
  return parsed !== null && isToolWideRule(parsed);
}

/** A rule with no glob, or `(*)`, covers every call to its tool. */
function isToolWideRule(rule: { specifier: string | null }): boolean {
  return rule.specifier === null || rule.specifier === '*';
}

/**
 * Match a tool rule pattern against a tool call.
 *
 * `pattern` is `<tool>` or `<tool>(<glob>)` where `<tool>` is a neutral
 * keyword (see TOOL_RULE_KEYWORDS: `shell`, `edit`, `read`, `web`, `agent`,
 * `question`, or `mcp` for an MCP tool, see mcpRuleSubject) matched via
 * `category`, or a provider tool name matched by exact name / prefix.
 * `toolCall` is `Name(specifier)` (or just `Name`); the glob matches the
 * specifier, except for `mcp(...)` where it matches `<server>__<tool>`.
 *
 * This matches the whole specifier as one string. To decide whether a call
 * is allowed or denied, use checkToolRules, which splits chained shell
 * commands first. `ignoreCase` applies to the glob only, not the `<tool>`.
 */
export function matchToolRule(
  pattern: string,
  toolName: string,
  toolCall: string,
  category?: ToolCategory,
  ignoreCase = false,
): boolean {
  const rule = parseToolRule(pattern);
  if (!rule) return false;
  const isMcpKeyword = rule.tool.toLowerCase() === 'mcp';
  if (!ruleTargetsTool(rule, toolName, category)) return false;

  if (rule.specifier === null) return true;
  if (rule.specifier === '*') return true;

  const subject = isMcpKeyword
    ? mcpRuleSubject(toolName) ?? ''
    : (toolCall.startsWith(toolName + '(') && toolCall.endsWith(')')
      ? toolCall.slice(toolName.length + 1, -1)
      : '');
  const re = globToRegExp(rule.specifier, ignoreCase);
  return re ? re.test(subject) : false;
}

/** Operators that need a command on their right-hand side. */
const BINARY_SHELL_OPERATORS = new Set(['&&', '||', '|', '|&']);

/** The text before each separator, and the separator (null for the last). */
type ShellPart = { text: string; op: string | null };

/** Text handed over word for word, the way Claude writes commit messages:
 *  `"$(cat <<'EOF'`, the text, `EOF` and `)"` on lines of their own. The shell
 *  runs nothing in it, as the word is quoted. No line of the text may start
 *  with the word: bash can end the text there. */
const LITERAL_TEXT = /"(\$\(cat <<'([A-Za-z_]\w*)'\n(?:(?!\2).*\n)*\2\n[ \t]*\))"/;

/** The command with each such text swapped for a mark, and the function that
 *  puts them back. One that isn't plainly a double-quoted word of its own is
 *  left, for splitShellCommand to refuse. */
function setAsideLiteralText(command: string): { rest: string; putBack: (part: string) => string } {
  const texts: string[] = [];
  let rest = command;
  for (let found = LITERAL_TEXT.exec(rest); found && !command.includes('\0'); found = LITERAL_TEXT.exec(rest)) {
    const before = `${rest.slice(0, found.index)}"\0${texts.length}\0"`;
    // Null when the quote is inside other quotes, or closes some.
    if (splitShellCommand(before) === null) break;
    texts.push(found[1]);
    rest = before + rest.slice(found.index + found[0].length);
  }
  return { rest, putBack: (part) => part.replace(/\0(\d+)\0/g, (_all, n: string) => texts[Number(n)]) };
}

/**
 * Split a shell command into the commands it chains, on the separators
 * Claude Code's own permission rules split on: `&&`, `||`, `;`, `|`, `|&`,
 * `&` and newlines. Quotes and backslash escapes are respected, so
 * `git commit -m "a; b"` is one command, and redirects such as `2>&1`,
 * `&>` and `>|` are not separators.
 *
 * Returns null when the command can't be split with confidence: command or
 * process substitution, backticks, `${...}`, parentheses outside quotes,
 * here-docs (their bodies aren't shell syntax; but see LITERAL_TEXT), comments, unbalanced quotes,
 * a word such as `if`, `then` or `{` that the command itself comes after,
 * or an operator with nothing around it (`npm test &&`, `; ls`). Callers
 * must treat null as "no allow rule matches".
 */
export function splitShellCommand(command: string): string[] | null {
  const { rest, putBack } = setAsideLiteralText(command);
  return splitPlainCommand(rest)?.map(putBack) ?? null;
}

function splitPlainCommand(command: string): string[] | null {
  // Substitutions, plus ${...} and $[...] whose insides bash parses with
  // its own quoting rules. Rejected even inside single quotes, where they'd
  // be harmless: simpler to fail closed than to track where they are live.
  if (/`|\$[({[]/.test(command)) return null;

  const parts: ShellPart[] = [];
  let current = '';
  let quote: "'" | '"' | "$'" | null = null;
  const endPart = (op: string | null) => {
    parts.push({ text: current, op });
    current = '';
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const next = command[i + 1];

    if (quote) {
      current += c;
      // Backslash escapes work in "..." and $'...', never in '...'.
      if (c === '\\' && quote !== "'" && next !== undefined) {
        current += next;
        i++;
      } else if (c === (quote === '"' ? '"' : "'")) {
        quote = null;
      }
      continue;
    }

    if (c === '\\') {
      current += c + (next ?? '');
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      current += c;
      continue;
    }
    // Like bash's tokenizer, read $$ as one token first, so the ' in $$'
    // opens a plain quote and not a $'...' one.
    if (c === '$' && (next === '$' || next === "'")) {
      if (next === "'") quote = "$'";
      current += c + next;
      i++;
      continue;
    }
    // Subshells, process substitution, $((...)), function bodies.
    if (c === '(' || c === ')') return null;
    // A # that starts a word begins a comment, which could hide a quote the
    // shell ignores but we'd count. Mid-word (a#b) it's a literal.
    if (c === '#' && (current === '' || /[\s<>&|;]$/.test(current))) return null;
    if (c === '<' && next === '<') {
      if (command[i + 2] !== '<') return null; // here-doc
      current += '<<<'; // here-string: a single word
      i += 2;
      continue;
    }
    if (c === '>' || c === '<') {
      // >&, <& and >| are redirects, not separators.
      current += c;
      if (next === '&' || (c === '>' && next === '|')) {
        current += next;
        i++;
      }
      continue;
    }
    if (c === '&') {
      if (next === '&') { endPart('&&'); i++; }
      else if (next === '>') { current += '&>'; i++; } // &> and &>> redirect
      else endPart('&');
      continue;
    }
    if (c === '|') {
      if (next === '|' || next === '&') { endPart(c + next); i++; }
      else endPart('|');
      continue;
    }
    if (c === ';' || c === '\n') {
      endPart(c);
      continue;
    }
    current += c;
  }
  if (quote) return null;
  endPart(null);
  const commands = commandsFromParts(parts);
  return commands?.some((cmd) => SHELL_KEYWORD.test(cmd)) ? null : commands;
}

/** Bash words a command can follow (`then rm x`, `! rm x`), so what a rule
 *  should see isn't at the start. */
const SHELL_KEYWORD = /^(?:if|then|elif|else|fi|for|while|until|do|done|case|esac|select|function|time|coproc|[{}!])(?!\S)/;

/** Dashes PowerShell reads as `-`, which starts a parameter such as `-Path`. */
const POWERSHELL_DASHES = new Set(['-', '\u2013', '\u2014', '\u2015']);

/**
 * Split a PowerShell command into the commands it chains, on the separators
 * Claude Code's own PowerShell rules split on: `;`, `|`, `&&`, `||` and
 * newlines. Quotes are respected, so `git commit -m "a; b"` is one command.
 * Unlike bash, a backslash is a plain character here, so `echo a\; b` is two
 * commands, and `2>&1` is the only redirect with a `&` in it.
 *
 * Returns null when the command can't be split with confidence: backticks
 * (PowerShell's escape character), `$(...)`, `${...}`, `(...)`, `@(...)`,
 * script blocks and hashtables (`{` or `}` outside quotes), here-strings,
 * a lone `&` (the call operator, or a background job), comments, the `--%`
 * stop-parsing token, typographic quotes, a quote in the middle of a word
 * that has a dash in it (`--format="%h"`), unbalanced quotes, or an operator
 * with nothing around it. Callers must treat null as "no allow rule
 * matches".
 */
export function splitPowerShellCommand(command: string): string[] | null {
  // Backticks, subexpressions, braced variables, here-strings and --% (which
  // PowerShell also accepts with typographic dashes). PowerShell reads the
  // typographic quotes U+2018 to U+201E as ' and ", so they could close a
  // string we think is still open. All rejected even inside single quotes,
  // where most would be harmless: simpler to fail closed.
  if (/[`\u2018-\u201e]|\$[({]|@['"]|[-\u2013-\u2015]{2}%/.test(command)) return null;

  const parts: ShellPart[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  // Whether the word so far has a dash outside quotes. A word that starts
  // with one is a parameter, which PowerShell scans by its own rules (it
  // doesn't expand $ there, for one), so we can't be sure a quote after the
  // dash opens a string.
  let dashInWord = false;
  const endPart = (op: string | null) => {
    parts.push({ text: current, op });
    current = '';
    dashInWord = false;
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const next = command[i + 1];

    if (quote) {
      current += c;
      // Backticks are rejected above, so the only escape left is a doubled
      // quote ('' or ""), which reads as a close and reopen: same split.
      if (c === quote) quote = null;
      continue;
    }

    if (c === "'" || c === '"') {
      if (dashInWord) return null;
      quote = c;
      current += c;
      continue;
    }
    // PowerShell also ends a word at Unicode spaces. Not doing so here only
    // means more words count as having a dash.
    if (c === ' ' || c === '\t' || c === '\v' || c === '\f') {
      dashInWord = false;
      current += c;
      continue;
    }
    if (POWERSHELL_DASHES.has(c)) dashInWord = true;
    // Grouping, subexpressions, script blocks and hashtables all run code.
    if (c === '(' || c === ')' || c === '{' || c === '}') return null;
    // A comment could hide a quote PowerShell ignores but we'd count.
    if (c === '#') return null;
    if (c === '>' && next === '&') {
      // 2>&1 and *>&1 merge a stream into the output; no other >& exists.
      if (command[i + 2] !== '1') return null;
      current += '>&1';
      i += 2;
      continue;
    }
    if (c === '&') {
      if (next !== '&') return null; // & $cmd, or a trailing & (a job)
      endPart('&&');
      i++;
      continue;
    }
    if (c === '|') {
      if (next === '|') { endPart('||'); i++; }
      else endPart('|');
      continue;
    }
    if (c === ';') {
      endPart(';');
      continue;
    }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && next === '\n') i++;
      endPart('\n');
      continue;
    }
    current += c;
  }
  if (quote) return null;
  endPart(null);
  return commandsFromParts(parts);
}

/**
 * A PowerShell command with its first word swapped for the command it
 * stands for, when that word is one of PowerShell's built-in aliases (in
 * any case): `rm -r ~` becomes `Remove-Item -r ~`. Null when it isn't one.
 * Only the command name changes; parameters such as `-r` stay as written.
 */
export function canonicalizePowerShellCommand(command: string): string | null {
  const match = /^(\s*)(\S+)/.exec(command);
  if (!match) return null;
  const target = POWERSHELL_ALIASES.get(match[2].toLowerCase());
  return target ? match[1] + target + command.slice(match[0].length) : null;
}

/**
 * The commands in a split shell command, or null when an operator has
 * nothing on one side. Newline separators must be passed as '\n'.
 */
function commandsFromParts(parts: readonly ShellPart[]): string[] | null {
  const commands: string[] = [];
  let needsCommand = false;
  for (const { text, op } of parts) {
    const cmd = text.trim();
    if (!cmd) {
      // Blank lines are fine, and the shell reads on past a line ending in
      // && or |. So is nothing after a final ; or &.
      if (op === '\n') continue;
      if (op === null && commands.length > 0 && !needsCommand) continue;
      return null;
    }
    commands.push(cmd);
    needsCommand = op !== null && BINARY_SHELL_OPERATORS.has(op);
  }
  return commands.length > 0 ? commands : null;
}

/** The shell language a shell tool's command is written in. */
export type ShellSyntax = 'bash' | 'powershell';

/**
 * Check a tool call against the settings' allow and deny rules. Deny wins.
 *
 * Shell commands follow Claude Code's own permission rules: a chain such as
 * `npm run build && rm -rf ~` is split first, a deny rule applies when it
 * matches the whole command or any command in it, and allow rules approve
 * only when every command in it matches one of them. `shellSyntax` picks
 * how to split (see splitShellCommand and splitPowerShellCommand). When the
 * command can't be split safely, only a rule covering every shell call
 * (`shell` or `shell(*)`) approves it, and only when no deny rule has a glob
 * for shell, because we can't see which commands a deny rule might hit.
 *
 * PowerShell deny rules, like Claude Code's own, ignore case and also match
 * a command written with a built-in alias, so `shell(Remove-Item *)` denies
 * `rm ~` and `DEL ~`. Allow rules stay exact, unlike Claude Code's: a
 * missed allow only costs a prompt, but a loose one approves commands the
 * user never wrote. Native programs read their arguments case-sensitively
 * (`git checkout -B` resets a branch, `-b` doesn't), and some aliases only
 * exist in Windows PowerShell 5.1: in PowerShell 7, `sc` runs sc.exe, not
 * Set-Content.
 *
 * Returns null when no rule decides, so the call falls through to the normal
 * permission prompt.
 */
export function checkToolRules(
  allowRules: readonly ToolRule[],
  denyRules: readonly ToolRule[],
  toolName: string,
  specifier: string,
  category?: ToolCategory,
  shellSyntax: ShellSyntax = 'bash',
): { behavior: 'deny'; pattern: string } | { behavior: 'allow' } | null {
  const matches = (rule: ToolRule, subject: string, ignoreCase = false) =>
    matchToolRule(rule.pattern, toolName, subject ? `${toolName}(${subject})` : toolName, category, ignoreCase);

  if (category !== 'bash') {
    // Windows opens a file by its name in any case.
    const anyCase = process.platform === 'win32' && (category === 'edit' || category === 'read');
    const denied = denyRules.find((rule) => matches(rule, specifier, anyCase));
    if (denied) return { behavior: 'deny', pattern: denied.pattern };
    return allowRules.some((rule) => matches(rule, specifier)) ? { behavior: 'allow' } : null;
  }

  const commands = splitCommand(specifier, shellSyntax);
  const denies = shellSyntax === 'powershell'
    ? (rule: ToolRule, cmd: string) => {
      const canonical = canonicalizePowerShellCommand(cmd);
      return matches(rule, cmd, true) || (canonical !== null && matches(rule, canonical, true));
    }
    : matches;
  const denied = denyRules.find(
    (rule) => denies(rule, specifier) || (commands?.some((cmd) => denies(rule, cmd)) ?? false),
  );
  if (denied) return { behavior: 'deny', pattern: denied.pattern };

  if (commands) {
    const allowed = commands.every((cmd) => allowRules.some((rule) => matches(rule, cmd)));
    return allowed ? { behavior: 'allow' } : null;
  }

  const allowsAnyCommand = shellRules(allowRules, toolName).some(isToolWideRule);
  // Tool-wide deny rules already matched above, so any left here have a glob.
  return allowsAnyCommand && !denyMightHide(denyRules, toolName, specifier, shellSyntax) ? { behavior: 'allow' } : null;
}

const splitCommand = (command: string, shell: ShellSyntax) =>
  shell === 'powershell' ? splitPowerShellCommand(command) : splitShellCommand(command);

/** The rules for a shell tool's commands, parsed. */
function shellRules(rules: readonly ToolRule[], toolName: string) {
  return rules.flatMap((rule) => {
    const parsed = parseToolRule(rule.pattern);
    return parsed && ruleTargetsTool(parsed, toolName, 'bash') ? [parsed] : [];
  });
}

/** Whether a shell command can't be split safely while there is a deny rule
 *  for shell commands: what the rule denies could be inside it, unseen. */
export function denyMightHide(denyRules: readonly ToolRule[], toolName: string, command: string, shell: ShellSyntax = 'bash'): boolean {
  return shellRules(denyRules, toolName).length > 0 && splitCommand(command, shell) === null;
}

/**
 * Creates an AsyncIterable from a ReadableStream so we can pass
 * it to query()'s prompt parameter for multi-turn conversations.
 */
export function readableStreamToAsyncIterable<T>(stream: ReadableStream<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const reader = stream.getReader();
      return {
        async next() {
          const { done, value } = await reader.read();
          if (done) return { done: true, value: undefined };
          return { done: false, value };
        },
        async return() {
          reader.releaseLock();
          return { done: true, value: undefined };
        },
        async throw(e: unknown) {
          void reader.cancel(e instanceof Error ? e.message : String(e));
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/**
 * Find the provider chain-entry UUID to fork at when rewinding to the user
 * message with the given (Grove-generated) uuid: the SDK uuid of the last
 * assistant-side event before that message in the agent's own conversation
 * (agent-conversation.ts). Returns null when the message isn't part of that
 * conversation (it went to another agent, or to one the agent no longer has)
 * or no provider content precedes it (e.g. a rewind to the first message),
 * in which case the caller should fall back to a fresh conversation.
 *
 * Only assistant-side events carry provider uuids: user_message events hold
 * Grove's own uuids and must not be used as fork points.
 */
export function findRewindForkPoint(
  events: import('../shared/types.js').AgentEvent[],
  targetUuid: string,
): string | null {
  const target = events.findLastIndex(
    (e) => e.type === 'user_message' && e.uuid === targetUuid,
  );
  let found = false;
  for (const i of ownEventIndexes(events)) {
    if (i === target) found = true;
    else if (i < target) {
      if (!found) return null;
      const uuid = turnUuid(events[i]);
      if (uuid) return uuid;
    }
  }
  return null;
}

/** The provider uuid of an assistant-side event, or null. */
function turnUuid(e: import('../shared/types.js').AgentEvent): string | null {
  return (e.type === 'assistant_text' || e.type === 'assistant_tool_use' || e.type === 'thinking')
    // A subagent's uuids are from its own transcript, not one to resume at.
    && !subagentParent(e) ? e.uuid || null : null;
}

/**
 * The provider uuid of the last assistant-side event since the last
 * `newConversation` marker, whichever agent it is from, or null.
 */
export function lastTurnUuid(events: import('../shared/types.js').AgentEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === 'status' && e.newConversation) return null;
    const uuid = turnUuid(e);
    if (uuid) return uuid;
  }
  return null;
}

/** Sign-in failures as the agent CLI and API word them. Whole words only:
 *  a bare "auth" also matched "author" (git identity errors) and "oauth". */
const AUTH_FAILURE_RE = /\bauth(entication|orization)?\b|\bunauthori[sz]ed\b|\b40[13]\b|invalid (x-)?api[ _-]?key|not logged in|\boauth token\b|\/login\b|credential/i;

/** Whether an agent failure reads as a sign-in problem, so the adapter's
 *  sign-in help is shown instead of the raw error. */
export function isAuthFailure(detail: string): boolean {
  return AUTH_FAILURE_RE.test(detail);
}
