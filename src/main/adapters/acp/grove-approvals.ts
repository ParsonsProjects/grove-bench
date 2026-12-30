/**
 * Matching a yes to one of Grove's own tools with the call it was for.
 *
 * An agent asks over ACP and then calls Grove's server over HTTP, and nothing
 * ties the two together, so they are matched by the tool and all of its
 * arguments. A yes is good for one call. A call no yes matches is asked about
 * by itself (AcpQuery.groveToolGate): a yes to one script never runs another.
 */
import { z } from 'zod';
import { groveToolOf, type GroveServerName } from '../../../shared/grove-tools.js';
import type { GroveServer } from '../grove-tools.js';
import type { AcpToolCall } from './protocol.js';

type Args = Record<string, unknown>;

/** Whether an agent's title for a call, sent without its arguments, shows
 *  that they are exactly `args`. `fields` are the names the tool takes. */
export type TitleShowsArguments = (title: string, tool: string, args: Args, fields: readonly string[]) => boolean;

/** JSON with every object's keys in order, so equal arguments read the same. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
    : v));
}

export class GroveApprovals {
  private approved: Array<{ server: GroveServerName; tool: string; covers: (args: Args) => boolean }> = [];

  constructor(private readonly titleShows?: TitleShowsArguments) {}

  /** Remember a yes to `call`, named `toolName`, if it is one of `servers`' tools
   *  and says what its arguments are. */
  add(toolName: string, call: AcpToolCall, servers: readonly GroveServer[]): void {
    const named = groveToolOf(toolName);
    const tool = named && servers.find((s) => s.name === named.server)?.tools.find((t) => t.name === named.tool);
    if (!tool) return;
    const { title, rawInput } = call;
    const { titleShows } = this;
    let covers: (args: Args) => boolean;
    if (rawInput != null) {
      // As the server reads them: checked, without fields the tool doesn't take.
      const read = z.object(tool.shape).safeParse(rawInput);
      if (!read.success) return;
      const args = canonical(read.data);
      covers = (called) => canonical(called) === args;
    } else if (titleShows && typeof title === 'string') {
      covers = (called) => titleShows(title, tool.name, called, Object.keys(tool.shape));
    } else {
      return;
    }
    this.approved.push({ ...named, covers });
  }

  /** Whether a yes covers this call, which uses it up. */
  use(server: GroveServerName, tool: string, args: Args): boolean {
    const i = this.approved.findIndex((a) => a.server === server && a.tool === tool && a.covers(args));
    if (i >= 0) this.approved.splice(i, 1);
    return i >= 0;
  }

  clear(): void {
    this.approved = [];
  }
}
