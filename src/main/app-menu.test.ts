import { describe, it, expect } from 'vitest';
import { appMenuTemplate } from './app-menu.js';

function roles(isPackaged: boolean): string[] {
  return appMenuTemplate(isPackaged).flatMap((menu) => [
    ...(menu.role ? [menu.role] : []),
    ...(Array.isArray(menu.submenu) ? menu.submenu.flatMap((item) => item.role ?? []) : []),
  ]);
}

describe('appMenuTemplate', () => {
  it('has nothing that reloads the installed app', () => {
    // viewMenu is Electron's own, with both reloads in it
    for (const role of ['reload', 'forceReload', 'viewMenu']) expect(roles(true)).not.toContain(role);
  });

  it('leaves Ctrl+R to Grove in development too', () => {
    expect(roles(false)).not.toContain('reload');
  });

  it('has nothing that closes the window on Ctrl+W, which deletes a word in a terminal', () => {
    // fileMenu and windowMenu are Electron's own, with Close or Quit in them
    for (const role of ['close', 'windowMenu', 'fileMenu']) expect(roles(true)).not.toContain(role);
  });

  it('keeps the shortcuts for editing, zoom and the window', () => {
    for (const role of ['editMenu', 'zoomIn', 'zoomOut', 'resetZoom', 'minimize']) expect(roles(true)).toContain(role);
  });
});
