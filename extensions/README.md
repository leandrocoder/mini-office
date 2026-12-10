# Writing a Mini Office extension

An extension is a folder with an `extension.json`. Mini Office loads it at startup, and you can
install, turn on/off, reload and uninstall it from **Extensions** (the icon on the activity bar, at the
left edge of the window, that turns the side bar into the list of extensions) without rebuilding or
restarting the app. Extensions run with the same access as the app (Node in the main process), so
only install ones you trust.

Clicking an extension in that list shows its `README.md` on the details page (headings, lists,
code, quotes, links, bold and italic), so write one.

Where they live:

- `extensions/` in this repo: bundled with the app. They can be turned off but not uninstalled.
- `<data>/extensions/<id>/`: installed by the user (**Install from folder…** copies the folder
  there, skipping `node_modules` and `.git`). An installed extension with the same id as a bundled
  one replaces it, so you can copy a bundled extension, edit it and install it.

While developing, edit the files in `<data>/extensions/<id>/` (**Show folder** opens it) and click
**Reload**. That restarts the main part and loads the window part again.

`extensions/workflows/` is a complete example.

## Files

```
my-ext/
  extension.json
  main.js          optional, main process
  renderer.js      optional, window
  style.css        optional, window
  locales/en.json  optional, texts (en is the fallback; add pt-BR.json, es.json...)
```

`extension.json`:

```json
{
  "id": "my-ext",
  "name": { "en": "My extension", "pt-BR": "Minha extensão" },
  "description": "What it does, shown in the Extensions list.",
  "version": "1.0.0",
  "author": "You",
  "main": "main.js",
  "renderer": "renderer.js",
  "style": "style.css",
  "icon": "icon.svg"
}
```

`id` uses lowercase letters, numbers and `-`. `name` and `description` can be a string or one
text per language. Files listed must exist inside the folder. `icon` is the extension's icon on the
activity bar: an image in the folder (`.svg`, `.png`, `.jpg`, `.gif`, `.webp`; about 24×24, light
strokes on transparent look best on the dark bar) or a short text such as an emoji.

## Main part (`main.js`)

```js
module.exports = {
  activate(ctx) {
    ctx.handle('hello', (name) => ctx.t('hello', { name }));
  },
  deactivate() {}, // optional
};
```

`ctx` has:

- `id`, `dir`, `dataDir`, `appVersion`, `lang()`
- `t(key, vars)`: text from `locales/` in the app's language. `{name}` is replaced by `vars.name`.
- `handle(channel, fn)`: answers `ext.invoke(channel, ...args)` from the window. `fn` can be async.
- `send(channel, payload)`: event to the window (`ext.on(channel, cb)`).
- `storage.get(key, fallback)`, `storage.set(key, value)`, `storage.keys()`: JSON saved in
  `<data>/extension-data/<id>/storage.json`. `set(key, null)` removes the key.
- `agents.list(cwd?)`, `agents.get(id)`: `{ id, name, cwd, running, provider }`.
- `agents.ask(agentId, prompt, { signal })`: sends the prompt to the agent as a request from you
  (starts it if it is out) and resolves when it finishes with `{ output }` (its last message) or
  `{ error, output }` (`noAgent`, `busy`, `waiting`, `stopped`, `cancelled`, `folderMissing`,
  `notReady`, `left`). Aborting the signal stops waiting; the agent keeps working.
- `offices.list()`, `offices.get(cwd)`, `offices.open(cwd)` (opens the office panel): `{ cwd, name, description }`.
- `shell.run(cwd, command, { env, signal, timeoutMs })`: runs the command with the login shell in
  `cwd` and resolves `{ code, output }` (stdout and stderr together). Aborting the signal kills it
  and everything it started. Default timeout is 30 minutes.
- `agents.deliver(agentId, message, { meta })`: hands a request to the agent (starts it if it is
  out) and resolves `{ error }` (null when delivered). The run is followed: the `run` event below
  tells each state, with the `meta` you passed.
- `agents.state(id)`: `{ running, ready, leaving, free }`. `free` is true when the app can hand it
  something (no request going, no question for you open, nothing being typed in its terminal).
- `agents.lastReply(id)`: the agent's last answer in its conversation.
- `agents.onDelegate(fn)`: an agent passed a task to another with `send_task`. `fn({ sender,
  target, task })` returns a `meta` to follow that run (it shows up in `run` events) or null.
- `me()`: `{ name }` of the person using the app.
- `mcp.tool({ name, description, inputSchema, run(caller, args) })`: a tool every agent gets in
  the Mini Office MCP server. `caller` is `{ id, name, cwd }` of the agent; return the text of the
  answer, or throw an `Error` with the message the agent should see. `description` can also be a function
  `(caller) => text`, for a text that changes per agent.
- `agents.artifactsDir(id)` (the agent's folder for the pages it makes, created on demand),
  `agents.artifactsRoot()`, `agents.uploadsDir(id)` (files sent from the phone) and
  `agents.claudeSessionFiles(id)` (the `.jsonl` of its Claude Code sessions).
- `pages.resolve(input, cwd)`, `pages.allow(file)` (returns the `artifact://` URL the window can
  show in a frame), `pages.watch(key, file, fn)`, `pages.unwatch(key)`, `pages.fromUrl(url)`: local
  HTML pages shown in the window (the Artifacts extension uses them).
- `shell.reveal(file)` shows a file in its folder; `shell.openPath(file)` opens it with the default app.
- `search.provide((query, limit) => hits)`: results for the history search in the top bar. A hit
  is `{ icon, title, meta, snippet, at, ...anything }`; clicking it calls the window's
  `search.onOpen`. `search.fold(text)` and `search.snippet(text, query)` help matching.
- `remote.handle(name, fn)`, `remote.broadcast(topic, payload)`: the phone. Today the app asks the
  Tasks extension for the board (`boards`, `card`, `startCard`, `addCard`, `editCard`, `moveCard`,
  `deleteCard`) and the Notes extension for the notes (`notes`, `setNote`). The Artifacts extension answers `artifacts`, `artifactHtml` and
  `artifactRequest`. Without them the phone hides that tab.
- `power.keepAwake(on)`: keeps the computer awake while true (only with "Keep the computer awake"
  on in Settings).
- `secrets.available()`, `secrets.encrypt(text)`, `secrets.decrypt(b64)`: text encrypted by the
  system (Keychain on macOS), for tokens kept on disk.
- `toolEnv()`: resolves the environment command line tools need (PATH with `gh`, `git`...).
- `notify(title, body)`: system notification, only when the window is not in front.
- `on(event, fn)`: app events:
  - `officeRelinked (from, to)`: an office folder moved.
  - `agentRemoved ({ id, cwd })`: an agent left the app.
  - `run ({ owner, agentId, meta, state, tokens, lastMessage })`: a run from `agents.deliver` or
    `onDelegate` changed. `owner` is the extension id (check it is yours). `state` is `running`,
    `waiting` (an approval or a question for you), `review` (finished), `stopped` (the session
    ended first) or `failed` (it did not arrive).
- `onDispose(fn)`: runs when the extension is turned off, reloaded or uninstalled.
- `log(...args)`: `console.log` with the extension id.

Everything registered through `ctx` goes away when the extension is turned off.

## Window part (`renderer.js`)

The script is loaded from `mo-ext://<id>/renderer.js` and starts with:

```js
MiniOffice.extension((ext) => {
  ext.view.set({
    title: () => ext.t('title'),
    render(body) {
      body.append(ext.ui.section(ext.t('title')));
    },
    keep: () => false, // true skips a repaint (e.g. while a form is open)
    leave() {}, // the screen was closed
  });
  // Optional: its own side bar, shown while the screen is open.
  ext.side.set({
    render(body) {
      body.append(ext.ui.button('side-item', 'Item', () => {}));
    },
  });
});
```

Every extension's screen is its own: an extension that calls `view.set` gets its icon on the
activity bar, the thin bar on the left edge of the window (like VS Code). Clicking the icon opens the
screen in the center with the whole width (the conversation shows only with Employees selected);
× or Esc closes it and goes back to the employees and the conversation (clicking the icon again
changes nothing). A screen without its own side bar hides the side bar while it is open. Only one
screen is in the center at a time: opening the office panel or the map closes it, and the other way
around. The screen that was open when the app closed opens again on the next launch.

An extension can also have its own side bar with `side.set`: while its screen is open, the app's side
bar (where the employees and the extensions list go) shows the extension's name on top and the
content `render(body)` puts below, with scroll. Use it for what picks what the screen shows (Workflows
lists the offices there). `side-item` rows look like the app's lists: add `on` to the selected one,
and a `side-item-label` and `side-item-count` inside.

`ext` has:

- `id`, `t(key, vars)` (extension texts), `appT(key, vars)` (app texts), `locale()`
- `invoke(channel, ...args)`: calls `ctx.handle` in `main.js`, returns a promise.
- `on(channel, cb)`: events from `ctx.send`.
- `view.set({ title, render, keep, leave, escape })`: the extension's screen (see above). `render(body)`
  gets the empty body of the screen; it is called when the screen opens and on `view.rerender()`.
  `escape()` is called on Esc first: return true when it used the key (e.g. closed a card) and the
  screen stays open.
  `view.open()`, `view.close()`, `view.isOpen()`, `view.rerender()`. `view.setBadge(text)` puts a
  small badge on the icon (e.g. how many are running); empty or 0 hides it.
- `side.set({ render, keep, leave })`: the extension's side bar (see above), with the same rules as
  the screen. `side.rerender()`, `side.isShown()`. It follows the **Side bar** place of the screen.
- `palette.add(() => [{ icon, label, hint, run }])`: commands in the palette (⌘P). The function is
  called every time the palette opens.
- `agentBar.add((agent) => [{ icon, label, title, run, busy, state, menu }])`: buttons on the agent
  page, next to the agent's name at the top of the conversation. `agent` is the open agent
  (`{ id, name, cwd, running, status }`). `busy: true` pulses the icon; `state: 'done' | 'failed'`
  colors the border. With `menu` instead of `run`, the button opens a dropdown like the app's menus:
  `menu` is a list (or a function that returns one) of `{ icon, avatar, label, hint, title, run,
  busy, state, disabled, danger }` or `{ separator: true }`; `avatar` is an image URL or a list of
  them (stacked), `hint` shows on the right. Call
  `agentBar.refresh()` when what you return changes; an open menu updates with it.
- `offices.list()`, `offices.get(cwd)`: `{ cwd, name, look }` (`look` is the room picked in the
  office form). `offices.setRoomAction(fn)`: clicking the room on the office panel calls `fn(cwd)`
  (the office map opens there); it comes with the screen. Without it the room is only a picture.
- `agents.list(cwd?)`, `agents.get(id)`: `{ id, name, cwd, running, status, avatar, profession,
  appearance, doing, approval, stuck }`. `status` is `working`, `idle`, `calling` or `away`;
  `avatar` is an image URL; `doing` is what it is doing now; `approval` is true while it waits for
  a permission. `agents.active()` is the agent whose conversation is open (or null);
  `agents.open(id)` opens the conversation. `agents.answer(id, allow)` answers a permission request
  (resolves to an error text or null). `agents.onChange(fn)`: something about the agents changed.
- `art.room`: the app's pixel-art office room (the same the office panel draws): `preview(canvas,
  key, idx, look)`, `themeFor(idx, look)`, `palette`, and the drawing pieces (`drawRoom`,
  `drawDesk`, `drawChairBack`, `drawChairSeat`, `drawPlant`, `skyColor`, `px`, `T`, `ROOM_W`,
  `DESKS_PER_ROW`). `art.avatar`: the pixel avatars of the employees (`normalizeAppearance`,
  `bustCanvas` and the sprite parts). The Office map extension is built on both.
- `offices.keep(cwds, { label, open })`: offices the side list keeps even without agents (Tasks
  keeps the ones with open cards, Notes the ones with notes). In an empty office the list shows
  `label`, a link that calls `open(cwd)`, one per extension. Call it again with the new list when it changes.
- `hub.tile(fn)`, `hub.section(fn)`, `hub.score(fn)`, `hub.refresh()`: parts of the office panel.
  `fn(cwd)` returns null to show nothing there. A tile is `{ icon, value, label, sub, open }`; a
  section is a node for the overview (use `ui.section`); `score(cwd, agentId, month)` returns how
  many tasks the agent finished that month ('YYYY-MM'), 10 points each in the ranking. Call
  `hub.refresh()` when what they return changes. To read the points: `hub.scoreOf(cwd, agentId,
  month)` (the sum of every extension's score) and `hub.hasScores()`. `hub.onRefresh(fn)`: told when
  an extension called `hub.refresh()`.
- `clock.workedInMonth(agentId, month?)`: milliseconds the agent worked in the month, from the app's
  time clock (it keeps 70 days).
- `agentMarks.add((agent) => ({ text, title }) | null)`: a mark after the agent's name in the side
  list (Employee of the month puts the 👑). `agentMarks.refresh()` when what it returns changes.
- `search.onOpen(fn)`: a hit from this extension's `search.provide` was clicked.
- `agentMenu.add((agent) => [{ label, run(agentId) }])`: items in the agent's `⋯` menu in the
  employees list (Notes adds **Notes…**).
- `me()`: `{ name, avatar }` of the person using the app.
- `ui.el(tag, className, text)`, `ui.button(className, text, onClick, title)`,
  `ui.section(title, extraNode)`, `ui.chime('reply' | 'call')`, `ui.confirm(text)`,
  `ui.confetti()`, `ui.openExternal(url)`, `ui.when(iso)` ("3 min ago"), `ui.tokens(n)` ("12k"),
  `ui.tildify(path)`, `ui.markdownEditor(node, { onChange })` (the app's Markdown editor, with
  `value`, `setValue`, `setPlaceholder`, `focus`, `toEnd`, `scrollTop`), `ui.markdown(text)`
  (Markdown, GitHub flavor, to HTML: text is escaped and raw HTML shows as text, so it can go in
  `innerHTML`; links keep only http(s) and mailto): helpers that match the
  app's look. Classes like `hub-action`, `hub-flash` and `hint` are available, and
  the CSS variables (`--bg`, `--border`, `--text`, `--muted`, `--accent`, `--ok`).
- `onDispose(fn)`

Return a function from the setup to clean up anything else when the extension is turned off.

### Places

`view.set`, `palette.add` and `agentBar.add` put the extension in a place of the window (`view`,
`palette`, `agentBar`). On its details page every extension gets a **Show in** checkbox for
each place it uses, so the user can hide, for example, the agent page buttons and keep the icon on
the side bar. All places start on. The choice is saved in `data/extensions.json` (`options`) and
applied right away: the extension doesnt need to do anything, its icon, commands or buttons just
come and go.

The window's Content Security Policy only lets scripts, styles, images and fonts come from the app
and from `mo-ext://`; a window part cannot load code from the internet.
