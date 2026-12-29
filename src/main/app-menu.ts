/**
 * The application menu. The window has no frame, so it never shows; it is
 * here for its shortcuts. Without one Electron adds its own, whose View menu
 * reloads the page on Ctrl+R and Ctrl+Shift+R: the first is Grove's key for
 * finding a thread, and either would throw away what is on screen.
 */
import type { MenuItemConstructorOptions } from 'electron';

export function appMenuTemplate(isPackaged: boolean): MenuItemConstructorOptions[] {
  return [
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...(isPackaged ? [] : [{ role: 'forceReload' } as const]),
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    // Not Electron's windowMenu: its Close shuts the app on Ctrl+W, which
    // deletes a word in the terminal.
    { label: 'Window', submenu: [{ role: 'minimize' }] },
  ];
}
