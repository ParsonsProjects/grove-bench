import type { AgentEvent } from '../shared/types.js';

export type ToolCall = Pick<Extract<AgentEvent, { type: 'assistant_tool_use' }>, 'toolName' | 'toolInput' | 'toolCategory' | 'toolView'>;

/** Each tool call as the thread shows it, by its event: with the updates
 *  applied that fill it in as it runs (ACP agents send its name and input
 *  that way). An update goes to the latest call with its id, as an agent
 *  that restarts can use an id again. */
export function toolCalls(events: readonly AgentEvent[]): Map<AgentEvent, ToolCall> {
  const byEvent = new Map<AgentEvent, ToolCall>();
  const latest = new Map<string, ToolCall>();
  for (const e of events) {
    if (e.type === 'assistant_tool_use') {
      const call: ToolCall = { toolName: e.toolName, toolInput: e.toolInput, toolCategory: e.toolCategory, toolView: e.toolView };
      byEvent.set(e, call);
      latest.set(e.toolUseId, call);
    } else if (e.type === 'tool_update') {
      const call = latest.get(e.toolUseId);
      if (!call) continue;
      if (e.toolName !== undefined) call.toolName = e.toolName;
      if (e.toolInput !== undefined) call.toolInput = e.toolInput;
      if (e.toolCategory !== undefined) call.toolCategory = e.toolCategory;
      if (e.toolView !== undefined) call.toolView = e.toolView;
    }
  }
  return byEvent;
}
