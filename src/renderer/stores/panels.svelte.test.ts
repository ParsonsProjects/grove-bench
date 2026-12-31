import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockGroveBench } from '../__mocks__/setup.js';
import { panelStore } from './panels.svelte.js';

beforeEach(() => {
  vi.clearAllMocks();
  panelStore.collapsed = {};
});

describe('panelStore', () => {
  it('starts with every panel open', () => {
    expect(panelStore.isCollapsed('sidebar')).toBe(false);
    expect(panelStore.isCollapsed('changesFiles')).toBe(false);
  });

  it('loads the saved flags', async () => {
    mockGroveBench.getCollapsedPanels.mockResolvedValueOnce({ sidebar: true });
    await panelStore.load();
    expect(panelStore.isCollapsed('sidebar')).toBe(true);
    expect(panelStore.isCollapsed('checkpointList')).toBe(false);
  });

  it('toggles one panel and saves every flag', () => {
    panelStore.toggle('checkpointFiles');
    expect(panelStore.isCollapsed('checkpointFiles')).toBe(true);
    expect(panelStore.isCollapsed('changesFiles')).toBe(false);
    expect(mockGroveBench.setCollapsedPanels).toHaveBeenLastCalledWith({ checkpointFiles: true });

    panelStore.toggle('checkpointFiles');
    expect(mockGroveBench.setCollapsedPanels).toHaveBeenLastCalledWith({ checkpointFiles: false });
  });

  it('keeps a toggle made while the saved flags were loading', async () => {
    let resolve: ((v: Record<string, boolean>) => void) | undefined;
    mockGroveBench.getCollapsedPanels.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    const loading = panelStore.load();
    panelStore.toggle('sidebar');
    resolve!({ sidebar: false, changesFiles: true });
    await loading;
    expect(panelStore.isCollapsed('sidebar')).toBe(true);
    expect(panelStore.isCollapsed('changesFiles')).toBe(true);
  });

  it('saves a toggle made while loading with the saved flags, once they are read', async () => {
    mockGroveBench.getCollapsedPanels.mockResolvedValueOnce(null).mockResolvedValueOnce({ changesFiles: true });
    const loading = panelStore.load(0);
    panelStore.toggle('sidebar');
    expect(mockGroveBench.setCollapsedPanels).not.toHaveBeenCalled();
    await loading;
    expect(mockGroveBench.setCollapsedPanels.mock.calls).toEqual([[{ changesFiles: true, sidebar: true }]]);
  });

  it('stays usable when the flags can\'t be read, and saves nothing over them', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockGroveBench.getCollapsedPanels.mockResolvedValue(null);
    await panelStore.load(0);
    panelStore.toggle('sidebar');
    expect(panelStore.isCollapsed('sidebar')).toBe(true);
    expect(mockGroveBench.setCollapsedPanels).not.toHaveBeenCalled();
    // The next launch.
    mockGroveBench.getCollapsedPanels.mockReset().mockResolvedValue({});
    await panelStore.load(0);
    warn.mockRestore();
  });
});
