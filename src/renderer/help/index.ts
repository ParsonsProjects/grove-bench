import gettingStarted from '../../../docs/help/getting-started.md?raw';
import sidebar from '../../../docs/help/sidebar.md?raw';
import sessionStates from '../../../docs/help/session-states.md?raw';
import threadTab from '../../../docs/help/thread-tab.md?raw';
import changesTab from '../../../docs/help/changes-tab.md?raw';
import checkpointsTab from '../../../docs/help/checkpoints-tab.md?raw';
import terminalTab from '../../../docs/help/terminal-tab.md?raw';
import previewTab from '../../../docs/help/preview-tab.md?raw';
import statusBar from '../../../docs/help/status-bar.md?raw';
import promptEditor from '../../../docs/help/prompt-editor.md?raw';
import settings from '../../../docs/help/settings.md?raw';
import memory from '../../../docs/help/memory.md?raw';
import agentMonitor from '../../../docs/help/agent-monitor.md?raw';
import followUps from '../../../docs/help/follow-ups.md?raw';
import managingThreads from '../../../docs/help/managing-threads.md?raw';
import keyboardShortcuts from '../../../docs/help/keyboard-shortcuts.md?raw';

export interface HelpTopic {
  id: string;
  title: string;
  section: string;
  content: string;
}

export const topics: HelpTopic[] = [
  { id: 'getting-started', title: 'Getting Started', section: 'Getting Started', content: gettingStarted },
  { id: 'sidebar', title: 'Sidebar & Projects', section: 'Interface', content: sidebar },
  { id: 'session-states', title: 'Thread States & Colors', section: 'Interface', content: sessionStates },
  { id: 'thread-tab', title: 'Thread Tab', section: 'Interface', content: threadTab },
  { id: 'changes-tab', title: 'Changes Tab', section: 'Interface', content: changesTab },
  { id: 'checkpoints-tab', title: 'Checkpoints Tab', section: 'Interface', content: checkpointsTab },
  { id: 'terminal-tab', title: 'Terminal Tab', section: 'Interface', content: terminalTab },
  { id: 'preview-tab', title: 'Preview Tab', section: 'Interface', content: previewTab },
  { id: 'status-bar', title: 'Status Bar', section: 'Interface', content: statusBar },
  { id: 'prompt-editor', title: 'Prompt Editor', section: 'Interface', content: promptEditor },
  { id: 'settings', title: 'Settings', section: 'Features', content: settings },
  { id: 'memory', title: 'Project Memory', section: 'Features', content: memory },
  { id: 'agent-monitor', title: 'Agent Monitor', section: 'Features', content: agentMonitor },
  { id: 'follow-ups', title: 'Follow-ups', section: 'Features', content: followUps },
  { id: 'managing-threads', title: 'Threads Managing Threads', section: 'Features', content: managingThreads },
  { id: 'keyboard-shortcuts', title: 'Keyboard Shortcuts', section: 'Features', content: keyboardShortcuts },
];
