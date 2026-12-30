import { messageStore } from './messages.svelte.js';

export interface ModelOption { value: string; label: string; contextWindow?: number }

/**
 * The models each agent offers its threads, and switching a thread's. Read
 * by the thread's message box (StatusBar), for its Agent settings and the
 * command palette.
 */
class AgentModelsStore {
  /** By agent; '' is the default agent, for a thread that doesn't say. */
  private byAgent = $state<Record<string, ModelOption[]>>({});

  get(agentType: string | undefined): ModelOption[] {
    return this.byAgent[agentType ?? ''] ?? [];
  }

  async load(agentType: string | undefined): Promise<void> {
    try {
      const models = await window.groveBench.getModels(agentType);
      this.byAgent[agentType ?? ''] = models.map((m) => ({ value: m.id, label: m.label, contextWindow: m.contextWindow }));
    } catch { /* keep the last list */ }
  }

  /** Have a thread's agent run on another of its models. */
  async switchTo(sessionId: string, modelId: string): Promise<void> {
    const prev = messageStore.getModel(sessionId);
    if (modelId === prev) return;
    // Reflect the choice immediately: the live SDK switch is slow (or a
    // no-op) while the session is idle between turns.
    messageStore.setModelOverride(sessionId, modelId);
    try {
      await window.groveBench.setModel(sessionId, modelId);
    } catch (e) {
      messageStore.setModelOverride(sessionId, prev);
      console.error('Failed to switch model:', e);
    }
  }
}

export const agentModelsStore = new AgentModelsStore();
