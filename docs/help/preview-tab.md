# Preview Tab

The Preview tab (`Alt+5`, or the globe at the top of the thread) is a browser inside each thread, beside the messages. Use it to look at your app while the agent works on it, and to watch the agent check its own work.

## Two pages

Each thread has two pages. Switch between them with **Yours** and **Agent's** at the top left of the tab.

- **Yours** is a normal browser page you click around in. It opens any web address, and files inside the thread's worktree, such as a built HTML page. A file you open can load web files (HTML, CSS, scripts, images, fonts, media) from the worktree, but not others, such as `.json`, `.csv` or `.env`, so a page can't read your keys and send them off. A page that fetches a local `.json` needs a dev server. **Developer tools** shows what was blocked in its console
- **Agent's** is the page the agent drives with its browser tools. You see it update as the agent opens pages, clicks and types. It's view only. **Open in yours** (the person button beside the address) loads the same address in your page.

## Sign-ins

Every page in a project shares one set of cookies and site storage: both pages of every thread. Sign in to your app once and every thread in that project is signed in, the agent's page too. Sign-ins stay after a thread closes and after Grove Bench restarts. Other projects have their own.

- **Clear sign-ins** (the sign-out button at the right of the toolbar) signs out of every site in this project's Preview, in every thread. Open pages reload. **Remove project** clears them too
- Cookies are stored encrypted with your Windows account, as Chrome does. Other site storage (localStorage, IndexedDB) isn't encrypted on disk, the same as in Chrome. Some apps keep their sign-in there
- Requests from the agent's page to sites other than this computer go without cookies, and those sites can't set any. So a page the agent opens can't act on a site you signed in to in your page, or sign you in to one as someone else. The same goes for service workers your local pages start: Grove can't tell which page started them
- To test two users at once, use a private window in your system browser for the second one

## Opening a page

- Type in the address bar (`Ctrl+L`). `3000` opens `http://localhost:3000/`, `localhost:5173/login` works without `http://`, and a Windows path like `C:\repo\index.html` opens the file, with quotes around it or not. So does the name of a file in the thread's worktree, such as `dist/index.html`. An address with a port opens with `http://` unless you type `https://`
- Click a localhost link in the thread (in agent output, markdown or the Terminal tab). `Ctrl+click` opens it in your system browser instead
- When a dev server prints its address in the Terminal tab or in the agent's output, or the agent writes it in a reply, the address shows up in the empty Preview tab, one for each server. Click it to open it. When a page can't load, the others are listed there too

Pop-ups, and links that ask for a new tab, open in the same page. One from an embedded frame is blocked when Grove Bench can tell you didn't click in that frame, as is an address the page can't open. So is one a page opens empty to fill in later, such as a print view. The console in **Developer tools** says so. For those, use **Open in system browser**.

When a site asks for a name and password the browser's own way, the tab asks you for them. Grove Bench doesn't save them, and they work until it closes or you use **Clear sign-ins**. Only the page's own site can ask. A picture or script from another site goes without.

A page can't use your camera, microphone, location, notifications or full screen, lock the mouse, or read your clipboard. The console in **Developer tools** says when one tries. `prompt()` boxes don't open either. Alert and confirm boxes do, but only while the page is on screen. In another thread an alert is skipped and a confirm is answered Cancel.

When a page opens one box after another, you can tick **Don't let this page show more boxes**. From then on that site's alerts are skipped and its confirms are answered Cancel, so a button that asks first seems to do nothing. **Reload** doesn't bring the boxes back. **Close page** does: open the address again after it.

The toolbar has back, forward, reload, **Go to page**, **Open in system browser**, **Developer tools**, **Clear sign-ins** and **Close page**. **Close page** frees the page's memory and stops its sound. Your sign-ins stay, and the tab lists the addresses seen in the thread again. Right-click the page for copy, paste, back, reload and **Inspect Element**.

When a page can't load, the tab says why. For example, a refused connection usually means the dev server isn't running.

## Finding text

`Ctrl+F` finds text in your page: `Enter` goes to the next match, `Shift+Enter` to the previous one, and `Esc` closes it and leaves the match selected. It looks again when the page reloads or you go to another one. If a page is slow to show its content, press `Enter` once it's there. An app that has its own `Ctrl+F` doesn't get the key here. The agent's page is a picture, so it has no find.

## Using it from the keyboard

Your page is a view of its own, so `Tab` doesn't go from the toolbar into it. Press `Enter` on **Go to page** (the keyboard button after the address), or press `Alt+5` until it has the focus. Opening an address with `Enter` goes into the page too, once it shows. `F6` leaves the page for the next part of the window, `Shift+F6` for the previous one, and `Ctrl+L` goes to the address bar.

## Keys inside the page

| Shortcut | Action |
|----------|--------|
| `F5` or `Ctrl+R` | Reload |
| `Ctrl+F5` or `Ctrl+Shift+R` | Reload without the cache |
| `F12` or `Ctrl+Shift+I` | Developer tools |
| `Alt+Left` / `Alt+Right` | Back / forward |
| `Ctrl+L` or `Alt+D` | Go to the address bar |
| `Ctrl+F` | Find text in the page |
| `F6` / `Shift+F6` | Leave the page |
| `Alt+1` to `Alt+7`, `Ctrl+1` to `Ctrl+9`, `Alt+M`, `Alt+T`, `Alt+E`, `Ctrl+B`, `Ctrl+G`, `Ctrl+K`, `Ctrl+N`, `Ctrl+Shift+A`, `Ctrl+Shift+T`, `Ctrl+,`, `F1` | Grove Bench shortcuts, as usual |

Reload, back, forward, the address bar and `F12` work from the toolbar as well.

`Ctrl+R` reloads the page while the page has focus. Elsewhere in Grove Bench, the toolbar included, it still opens the thread finder.

## The agent's browser

The agent can open a local page, take a screenshot, read the page's text, click, type, press keys, hover over things and read console errors. Like the browser's developer tools, it can also:

- See the page's network requests, with their headers and bodies, to check what your app sent to its API and what came back
- Run JavaScript in the page, for example to read your app's state or an element's styles
- Switch the page to dark or light mode or reduced motion, slow its network (Fast 4G, Slow 4G, 3G, as in Chrome's developer tools) or take it offline, and slow its CPU. These stay until the agent changes them or the page closes, and only affect the agent's page. The bar under the agent's page shows any that are on, for example **Dark** or **Slow 4G**, so a dark or slow page doesn't look like a bug. Hover over one to see what it does

Ask for it in plain words, for example "start the dev server and check the signup form in the preview", or "check the settings page in dark mode on a slow connection".

- It only opens local addresses (`localhost`, `127.0.0.1`, `[::1]`) and HTML files in the thread's worktree. Links and redirects to other sites are blocked
- Opening, screenshots, reading, logs, network requests, hovering and the dark mode and speed settings run without asking. Clicking, typing, pressing keys and running JavaScript ask for permission like other actions, since they can change your app's data. **Always allow** stops asking for that action (for example every click) for the rest of the thread. This holds for every agent, also one that doesn't ask first by itself. If an agent asks and then does something other than what it asked, you are asked again
- In network requests, sign-in headers, headers that look like they carry a key or token (such as `X-API-Key`) and cookie values are hidden from the agent, which sees the cookies' names. Request and response bodies are shown as they are, so a sign-in form's body includes what was typed into it
- If the page shows an alert or a confirm box, it's answered OK unless the agent asked for Cancel, and the agent is told what it said
- Once you press **Stop**, or an action takes too long, nothing more of it goes to the page. The agent is told whether it had been sent already
- While a page loads, the agent's next step waits a few seconds for it. A page that still loads then can be used as it is, and the agent is told when it reads it. A slow server only takes longer: the agent can look again once it has answered
- If a page stops answering, the agent's next address opens in a new page with the same size and settings
- A click on something that lets the mouse through, such as an icon in a button, goes to what is around it, as yours would. The agent is told what got the click
- A page can't choose files, print or copy to your clipboard there, as that would open windows on your screen or replace what you copied. The agent is told when a page tries. In your page they work as usual
- Keys the agent presses there do use your clipboard: `Ctrl+C` and `Ctrl+X` replace what you copied, and `Ctrl+V` pastes it into the page, where the agent can read it. Pressing a key asks first, unless you picked **Always allow** for it
- Files load only from the thread's worktree, and only web files (HTML, CSS, scripts, images, fonts, media). A link to a page outside the worktree doesn't open in either page
- A dot on the Preview tab means the agent used its browser since you last looked
- The page is 1280×800 unless the agent picks another size, for example a phone size
- The agent's page closes when the thread goes to sleep, so it isn't left running. The agent opens it again next time it uses the browser. Your page and the project's sign-ins stay
- The agent is told to look at pages in this browser, not in a hidden one of its own (a Playwright script, say). It can still run your project's own browser tests

Turn the agent's browser off under **Settings → Agents (Grovekeepers) → Let the agent use the Preview browser**. The change applies to agents started after it.

Pages show on screen only while the Preview tab is open. When a Grove Bench menu or dialog opens over your page, a still picture of the page stands in until it closes. The page gets the keyboard back then, unless you pressed something in Grove Bench in between. For a notice, the page gets shorter so you can see both. In a small window that can leave too little of the page, and then the picture stands in until the notice goes.
