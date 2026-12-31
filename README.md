# Mini Office

An Electron terminal with a side list of Claude or Codex agents. Each agent has a name, a job
title, a working folder and personality/role instructions, and is a real shell (login zsh, via
node-pty) that starts Claude Code or the Codex CLI.

Agents are grouped by folder: each folder is an **office**, with an editable name and
description (first tab of **Settings**). The side list shows the team of the office picked on the
top bar, and the + above it hires someone there. Agents are reordered by dragging them on the list,
and offices by dragging them on the office list of the top bar. The order is saved.

Agents and offices are saved in `~/Library/Application Support/mini-office/data/` and come back
when the app reopens (see [Where the data lives](#where-the-data-lives)). The instructions go to
Claude via `--append-system-prompt`, together with the name and job title.

The job title is picked from a list of ready-made roles (`src/roles.js`): **Software Engineer**
(fullstack, frontend + backend + DevOps, draws implementation diagrams), **QA / Code Reviewer**
(hunts for flaws, writes tests, reproduces bugs, says clearly whether it approves), **Product
Manager** (clears up the request, rewrites it as a prompt for an Engineer and distributes the
team's work), **Artist** (images with Codex; hiring one picks Codex) and **Designer** (mockups
with Claude). Each role adds its own line of thought to the prompt, written in English only in
`prompt` in `src/roles.js` (the name and description in the form are in the locales); the
instructions still go on top. **Custom** keeps a free-text job title. Agents whose
typed title matched a role's name become that role.

When the agent has a previous conversation that still exists, the main button is **Continue the
last session where it left off** (`--resume`), and the link below it, **Start a new session**,
starts a new conversation. Without one, the button is **Start working** (new conversation). The app saves the ID of the agent's current session on every hook
event (`session_id`). So when the agent starts, resumes, compacts or runs `/clear` (which creates
a new session), "continue" points to the right session. The restart after editing the agent also
continues the conversation.

Model and effort are picked per agent (`--model` / `--effort`; "Claude default" passes nothing).
The combination becomes a seniority level, shown before the job title in the list ("Senior ·
Software Engineer", or just "Senior" with no title) and on the away screen. The score is the
model's (haiku 0, sonnet 2, opus 3, fable 4) plus the effort's (low 0 up to max 4), and the
default counts as opus/high. The levels are: 7 or more is **Principal**, 6 is **Staff**, 5 is
**Senior**, 3 or 4 is **Mid-level** and below that is **Junior**.

Each agent also has a pixel art look (skin, hair, beard, eyes, clothes, shoes and accessory),
edited in the form and shown in the side list. The art comes from
[Habblaud](https://github.com/marmottajr/habblaud) (MIT), copied into `vendor/habblaud/` and
built by `npm run build:avatar` (runs on its own before `npm start`).

## Current office

The button on the left of the top bar shows the office you are in, with how many employees wait
for you there. Click it or press ⌘O (Ctrl+Shift+O on Linux and Windows) to switch: the list has a
search, who is waiting in each office and "Open another folder as office", which picks a folder
and opens the hire form for it. ⌘1 to ⌘9 (Ctrl+1 to Ctrl+9) go straight to an office.

The pick is for the whole window, and each window has its own: the side list shows that office's team, and the first tab of Settings and
the extensions' screens (Tasks, Notes, Workflows, Artifacts, Employee of the month) show that
office, so they have no list of offices of their own. Opening an agent of another office (search,
a notification, the palette) switches to it. The foot of the side list says who waits for you in
the other offices; clicking it goes there. The app remembers the last office.

An office can have an **icon**, shown in the switcher in place of the initials
of its name: in **Settings > Office**, choose an image or type a site's address and the app gets its
favicon (`src/site-icon.js`: the icons the page declares, then `/favicon.ico`; the address of an
image works too). It is kept as a small PNG in `office.json`, so the site is not asked again.

## More than one window

**File > New Window** (`⇧⌘N`, `Ctrl+Shift+N` on Linux and Windows), the palette (**New window**) or the
Dock icon's menu opens another window. To open an office straight in another window, use `⌘`+click
(`Ctrl`+click) or ⧉ on it in the office list.

- Each window has its own office, conversation, panels and extension screen. The agents, offices and
  settings are the same in all of them: hiring, editing, starting or stopping someone in one window
  shows in the others.
- The agents belong to the app, not to the window. Closing a window (while another is open) or
  reloading it doesn't stop anyone. Closing the last window quits the app.
- The same conversation can be open in two windows. The terminal then has the size of the window you
  are using, and the other one shows it in that size.
- A window that opens an agent who is already working gets the screen and the last 2000 lines.
- The app opens again with the same windows, in the same places. Each open conversation comes back
  once.
- Sounds play in one window, and a notification opens the window that already shows that agent, or
  the one used last.

## Office settings

The first tab of **Settings** (the gear at the bottom of the activity bar, or ⌘,) is the office picked
on the top bar: name, icon, description, folder, Claude memory, setup and run scripts, working hours,
MCP servers and blocked tools. The other tabs are for the whole app. Clicking the office name on the
conversation bar opens it too.

The center is one main stage: it shows one thing at a time, the conversation or an extension's
screen (the office map, the board...). Opening a screen puts the conversation away, and clicking an
employee (in the list, the map or the search) closes it and shows the conversation. Going to an
office without employees puts the conversation away too.

The conversation has a bar on top with the employee's avatar and name (click opens their profile)
and a × that closes the conversation.

The time clock counts 10 s for every 10 s the employee is working (same rule as the map) and keeps
70 days in `data/ui.json`.

Also:

- **Command palette (⌘P)**: goes to any office or opens its memory (and what extensions add: board,
  notes, artifacts, ranking), talks to or starts an employee, turns on focus mode, sound and more.
- **Focus mode**: the 🌙 in the bottom bar silences the Dock bounce and notifications for 30 min,
  1 h or 2 h (each click steps forward). The dot in the list and the Dock number stay.
- **Sound**: a short chime when someone finishes or calls you (Settings > Alerts, or from the
  palette).
- **Confetti** when a card moves to Done.

## Autopilot work

- **Automatic queue** (Tasks > ⚙ Settings): whoever is in the office and free picks up the next card
  in their column on their own, top to bottom. Recurring and triggered cards follow their own
  schedule.
- **Approve without opening the conversation**: when someone asks for approval, their card on the
  map shows what they want to run, with **Approve** and **Deny**. On macOS
  the notification also has both buttons. Approve picks the "Yes" in the on-screen menu; deny picks
  "No" (the agent stops and waits for you to say what to do). A regular question still needs the
  conversation.
- **Stuck alert**: ⚠️ in the list and on the map when the employee calls the same tool with
  the same input 5 times in a row, or goes 20 min without any signal while the screen still shows
  it working. It notifies once and goes away when the agent moves on.
- **Handoff** (on the card, "When it's done"): up to 4 steps, for example Ana and then You. When
  whoever has the card finishes, it moves to the next one's column with the last message from who
  finished, and starts as soon as the next one is free (starts them if they are out). "You" ends
  the sequence.
- **Work hours** (office settings): time and weekdays. At the start, whoever is out comes in. At
  the end, whoever is free leaves and whoever is in the middle of a request leaves when done. Each
  end fires once a day, so you can still start someone outside work hours. Only works with the app
  open.
- **Idle employees leave** (Settings > Agents, on with 4 hours): whoever has nothing going on for
  that long leaves the office, and the conversation continues from where it was when you bring them
  back. A request being worked on, a background task, an answer from a colleague on the way and
  typing in the terminal count as activity; opening the conversation to read does not. Who waits for
  your approval or answer stays. Something the agent scheduled inside its own session (`/loop`) ends
  with it.

## Claude or Codex

Each agent picks the tool in the form, when created or later; the choice comes preset from the
**Default AI tool** setting. The command for each one is in the settings.

A conversation doesn't move from one tool to the other. On a switch, the current session, model and
effort are kept in the agent (`parked`), it starts a new conversation and, when switching back, it
continues the one it had there. If the agent is working, saving the switch restarts the session.

In Codex the same things work through other paths (`src/providers.js`):

- **Instructions**: `-c developer_instructions=...`. When continuing a session, Codex keeps the
  instructions it started with; edited instructions only apply to a new conversation.
- **Hooks**: `-c hooks.<event>=...`. The first time on each install, Codex itself asks if you trust
  them (and the folder, if it is new). Pick **Trust all and continue**. The command is always the
  same and reads the URL from `$MINI_OFFICE_HOOK_URL`, so the question doesn't come back. Without
  trusting them the agent works, but has no activity in the list and no "continue the last session".
- **Ready for a task**: Codex's `SessionStart` only fires on the first request, so the app waits for
  the `OSC 7501;state=idle` sequence it sends to the terminal.
- **Session**: Codex picks the id, which arrives in the hooks after the first request. With no
  request there is no session to continue. The files live in `~/.codex*/sessions/`.
- **Models**: the list comes from `models_cache.json`, Codex's own cache, read when the app opens.
  They count as opus for seniority.
- **Background tasks**: the ring with the number of tasks only exists for Claude.

## Other CLI

Besides Claude and Codex, an agent can use **Other CLI** (Gemini CLI, Aider, Amp, Cursor...). The
command lives in the agent (or the default, in Settings). `{model}` becomes the model typed in the
form (the option is dropped if it is empty) and `{persona_file}` a file with name, job title and
instructions. E.g.: `gemini -m {model}`, `aider --model {model} --read {persona_file}`, `amp`,
`cursor-agent`.

These CLIs don't send hooks, so the app reads the state from the terminal: ready when output stops
after opening, working after an Enter, finished after a few seconds with no output. With that,
activity, alerts, mobile, the board and task delivery work. There is no "continue the last session"
and no team tools (MCP).

## Activity and recent tasks

Each session gets Claude Code hooks via `--settings` (SessionStart, UserPromptSubmit, PreToolUse,
Notification, Stop, SubagentStop). They send the event with `curl` to a local HTTP server in the app
(`127.0.0.1`, random port, with a token). `src/activity.js` turns the event into a sentence with an
emoji, shown below the job title (e.g. `🧪 Running tests`, `🎨 Drawing styles.css`). Requests sent to
the agent become the "recent tasks" on the off-duty screen; for conversations older than this
feature, they come from the session's `.jsonl` history.

If you ever set up your own hooks in `settings.json`, check that they still run in Mini Office
sessions: the docs don't guarantee that the `hooks` from `--settings` add to the file's instead of
replacing them.

## Background tasks

When the agent leaves something running in the background (a command with `run_in_background`, an
async subagent or `Monitor`), a spinning green ring shows up next to the name, with the count if
there is more than one. Hovering shows which ones.

No hook fires when these tasks end, so `src/background.js` reads the session's `.jsonl` history
(every 2 seconds and on every hook event, only what came in since the last read). A task opens when
the tool result carries its id and closes when the `<task-notification>` with a final status
arrives, or when Claude calls `TaskStop`/`KillShell` on it. When the agent starts or stops the list
resets, because the tasks die with the session.

A task stopped from the Claude Code UI (without going through `TaskStop`) leaves no record in the
history, so there are two more checks:

- **Commands and `Monitor`**: their output goes to `tasks/<id>.output`, and the task's process keeps
  that file open while it runs. Every 5 seconds the app asks `lsof` who has those files open; if
  nobody does, the task is over. This check doesn't run in the first 5 seconds of each task.
- **Subagents**: they run inside the Claude process, so there is no file to check. For them the
  `SubagentStop` hook applies. If Claude Code doesn't fire that hook when the subagent is stopped
  from the UI, its ring stays until the session ends.

## Account usage

The panel above the side list footer shows how much of each subscription has been used in the 5
hour and 7 day limits, and how long until each one resets. The bar turns orange from 75% and red
from 90%. Hovering the bar shows the reset date and the last update; hovering the name shows the
email and the plan.

The status icon in the footer opens and closes the panel. Its color follows the highest limit
across all accounts, so the warning stays visible with the panel closed.

When the app opens, and then every 15 minutes, `src/usage-probe.js` looks for installs
(`~/.claude`, `~/.claude-*`, `~/.codex`, `~/.codex-*`, `$CLAUDE_CONFIG_DIR`, `$CODEX_HOME`) and asks
the CLIs themselves for the usage, without needing any agent:

- **Claude**: `claude auth status` and `claude -p /usage`. It is a local command, with no model turn
  and no cost. The app parses the text output, so a format change in the CLI shows up as "Could not
  read the usage".
- **Codex**: `account/rateLimits/read` from `codex app-server`.

The app doesn't read credentials or call the API. With agents running, Claude also updates it
through the `rate_limits` it hands to the status line command: each session gets a `statusLine` via
`--settings`, which sends that data to the app's local server and prints nothing. If you already
have your own status line in `settings.json` (from any profile or from the project), the app leaves
it alone and the agent doesn't send that data.

The ✎ next to the name (shows on hover) sets a label for the account. Labels and the last values
are kept in `~/Library/Application Support/mini-office/data/usage.json`.

## Alerts

When an agent stops and waits for you (asks for approval, asks a question or finishes what it was
doing), the app lets you know:

- **Number on the Dock icon**: how many agents are waiting for you.
- **Pulsing 💬 speech bubble** on the corner of the agent's avatar in the list: it has something to
  tell you.
- **Icon on the agent's card**, on the right: orange 💬 bubble when there is a new reply, ✋ when it
  asks for approval and 🙋 when it asks a question. It hides on hover to make room for `⋯`.
- **Bouncing Dock icon**, only with the window in the background: bounces until you come back to the
  app for an approval or a question, and once when the agent finished.
- **System notification**, also only with the window in the background. Clicking it opens the agent.

The alert goes away when you open the agent with the window focused or when it goes back to work.
If you are already looking at the agent, it doesn't alert.

The Electron installed by npm only has an ad hoc signature, and macOS refuses notifications from
such apps (`UNErrorDomain error 1`). When that happens, the app sends the notification through
`osascript`: it shows up normally, but as Script Editor, and clicking it doesn't open the agent. If
nothing shows up, allow Script Editor in System Settings → Notifications.

## Separate branch (worktree) and changes

In the agent form, **Work on a separate branch (git worktree)** gives the agent its own copy of the
repository, on a `mini-office/<name>-<id>` branch made from the branch the folder was on. It lives
in `~/Library/Application Support/mini-office/data/worktrees/`. If the agent's folder is a subfolder
of the repository, it works in the same subfolder inside the copy. This way two agents in the same
folder don't fight over files, index and branch. Turning it on or off starts a new conversation,
because the session is tied to the folder. The first time in a new copy Claude asks if you trust
the folder (you can answer from your phone too).

Turning it off removes the copy if there is nothing uncommitted, and the branch stays. Firing the
agent does the same.

`⋯` → **Changes…** shows what the agent changed: the file list and the diff. For an agent with a
worktree, it is everything since the branch left the base (commits and uncommitted work), plus the
branch's commits. For an agent without a worktree, only what is still uncommitted in the folder.
The buttons:

- **Commit all**: `git add -A` and a commit with the message from the field.
- **Push**: `git push -u origin <branch>`.
- **Open PR**: push and `gh pr create --fill` against the base branch, then opens the PR in the
  browser. If the branch already has a PR, opens that one. Needs the GitHub CLI logged in
  (`gh auth login`).
- **Merge into <base>**: worktree only. Runs `git merge --no-ff` of the agent's branch in the main
  folder. Refuses if the main folder isn't on the base branch or has uncommitted changes, or if the
  agent has uncommitted work. On a conflict, it aborts the merge and tells you.

## Checkpoints

On every request the agent gets, the app takes a snapshot of its working folder: committed and
uncommitted files (files ignored by `.gitignore` are left out). The snapshot is a loose commit in
`refs/mini-office/checkpoints/<agent>/`, so it doesn't touch the branch, the index or the stash. If
nothing changed since the last one, it doesn't create another. The 40 newest per agent are kept.

In **Changes…**, the **Checkpoints** list shows one per request, with its text. The ↺ puts the
files and the branch back to how they were at that time (agent commits after that leave the
branch). Before going back, the app takes a snapshot of the current state, so you can undo by going
back to it. If other agents work in the same folder (no worktree), their changes go back too.

## Office scripts

In the office details (✎):

- **Setup script**: runs once in each new agent worktree, in the agent's terminal, before it starts.
  E.g. `npm install` and `cp "$MINI_OFFICE_ROOT/.env" .`.
- **Run app script**: `⋯` → **Run app** opens it in a Terminal window, in the agent's folder.

Each agent has its own port. The agent, the setup script and the run script get `MINI_OFFICE_PORT`,
`MINI_OFFICE_ROOT` (the repository's main folder) and `MINI_OFFICE_AGENT`; the run script also gets
`PORT`.

## Work summary

When an agent finishes a request it saves a summary of what it has been working on with the
`set_work_summary` tool: free text it writes itself, up to 256 characters, about the work as a
whole and where it stands (done, waiting for you, blocked, next step). Each new summary replaces
the previous one. The agent's page shows it under **What they were working on**, with when it was
written, in place of the list of your last requests. A summary over 256 characters is refused and
the agent writes it shorter. Agents with a custom command don't get the tool.

## Extensions

Extensions add features without rebuilding the app. The **activity bar**, the thin bar on the left
edge of the window, works like VS Code's. Its first two icons pick what the side bar shows:
**Employees** (the list of agents, as always) or **Extensions**. Clicking an icon only goes to its
item, and clicking the selected one again changes nothing. Below them comes one icon per active extension with a screen (plus any buttons the
extension adds), and the Settings gear is at the bottom. An extension can put its icons on the top
bar instead, to the right of the search (`"bar": "top"` in its `extension.json`, like Open project);
**Icons on** in its details moves them between the two bars.

An extension can be available **per project**: in its details, **Available in** picks **All projects**
(the default) or **Only these projects**. One of only some projects shows up just while one of them
is the office picked on the top bar, with its icon below a second separator on the activity bar. In
the other offices its screen, buttons, palette commands and MCP tools are gone
(an open screen closes), but its `main.js` keeps running. The choice follows the office when its
folder is moved.

With **Extensions** selected, the side bar lists the extensions: a search field and the groups
**Installed**, **Disabled** and **Problems**, and on top buttons to install from a git repo, install
from a folder (copied to `<data>/extensions/<id>`), open the extensions folder and look for updates.
Clicking an extension opens its details in the center: icon, author, version, **Update** when there
is one, **Enable**/**Disable**, **Uninstall**, **Reload** after editing its files, **Show folder**,
its own **Settings** when it has any (for example, turning Stay active on or off),
**Show in**, **Icons on**, **Available in**, its README.md, where it came from, folder and status. All of this works with the app
open.

The conversation shows only with **Employees** selected. Clicking an extension's icon opens its own
screen, which takes the whole width, with its own side bar if it has one; a screen without one hides
the side bar, so it never shows another item's list. × or Esc closes the screen and the employees and
the conversation come back. Opening an agent (from the list, the search, a notification) also goes back to Employees. **Show in**
picks where each extension appears: its screen, its buttons, the palette (⌘P) or the agent page,
next to the agent's name. Extensions run with the same access as the app, so only install ones you
trust.

### Where extensions come from

The app has no extensions of its own. The official ones (Tasks, Notes, Artifacts, Workflows, Office
map, Employee of the month, Pull requests) live in their own repo, [mini-office-extensions](https://github.com/leandrocoder/mini-office-extensions). None of them
is installed by default. The app clones that repo in the background (`git clone --depth 1`, so git
must be installed) and the Extensions list shows the ones you don't have under **Recommended**, each
with an **Install** button (icon, name and description come from the clone). It checks the repo when
it opens and every 6 hours: a new extension in the repo shows up under Recommended, and an installed
official extension whose folder changed is updated by itself (a turned-off one stays off). An
uninstalled official extension goes back to Recommended, and an extension installed from a folder
or another repo with the same id is never replaced. Installs made before this change stay
installed.

**Install from a git repo** takes `owner/repo` (GitHub), a git URL (https, ssh, GitLab...) or a
local folder, and a **Branch** field for a branch or tag (empty = the repo's default branch;
`#branch` after the repo works too). After a search the field suggests the repo's branches, and
picking another one looks again. A repo can hold one extension (`extension.json` at the root) or
several (one per folder, or under `extensions/`): the app lists what it found and you pick which to
install. Private repos work with your own git login. Extensions from other repos are never updated by
themselves: when their folder changes in the repo they get an **Update** tag and button. Updates come
from the branch it was installed from. The details page of an extension that came from a repo has a
**Branch** picker to move it to another branch or tag of the same repo (an official one moved off the
default branch stops updating by itself and gets the **Update** button instead). How to write and publish one, and the full API, is in
[WRITING-EXTENSIONS.md](https://github.com/leandrocoder/mini-office-extensions/blob/main/WRITING-EXTENSIONS.md).

`MINI_OFFICE_EXTENSIONS_REPO` points the app at another official repo, such as a local clone while
working on the extensions. `npm run package` uses `../mini-office-extensions` by itself when that
folder exists, so its smoke test needs no network.

Extensions can do from `main.js` what the phone does with the agents (start, stop, answer a
permission, pick a menu option, type, read the screen, read and change the profile, hire), read
the accounts' usage and the time clock, call each other (`ctx.expose` and `ctx.extensions.call`;
Tasks and Notes expose their boards and notes) and give MCP tools to only some agents. An extension
can also list npm packages in its own `package.json`: the app installs them into that extension's
folder with the computer's npm (`--omit=dev --ignore-scripts`) before it starts, with no rebuild of
the app (`src/extension-deps.js`). And it can have a screen on the phone (`phone.js`, see Mobile).
In a window in a browser `ext.remote` is set (null otherwise): hide there what opens something on the
computer, and show `artifact://` pages with `ext.remote.showPage(iframe, url)`.

The host is `src/extensions.js` (main process: discovery, on/off state in `data/extensions.json`,
`ctx` and storage in `data/extension-data/<id>/`), `src/extension-sources.js` (clones in
`data/extension-repos/`, where each extension came from in `data/extension-sources.json`, official
installs and updates) and `src/renderer/extensions.js` (window: loads `renderer.js` and `style.css`
from `mo-ext://<id>/` and the `ext` API). The services extensions get (`ctx.shell.run`,
`ctx.agents.ask`...) are in `src/main.js`. The smoke test of `npm run package` installs all
the official extensions (`autoInstall`), waits for them, then checks that Workflows runs a workflow and the other screens
open.

### Workflows (official extension)

The Workflows screen (its icon on the activity bar) keeps, per office, lists of steps that run in
order with one click (▶ **Run**). While it is open the side bar lists the offices, with how many
workflows each has; click one to see its workflows in the center (it starts on the office of the open
conversation). An office with a workflow running is highlighted, and the icon on the bar shows how
many are running. There are two kinds of step:

- **Terminal**: a command that runs in the office folder with your login shell (`zsh -lc` on Mac,
  `cmd /c` on Windows). It fails when the exit code is not 0, and stops after 30 minutes.
- **Agent**: a request to one of the office's employees. It arrives as a request from you (the
  agent is started if it is out) and the step waits until the agent finishes. It fails if the agent
  is waiting for you to answer something or leaves the office.

Each workflow has a **Runs as** agent: **Current agent** (the default) or a fixed employee. The
current agent is the one you run it from: on the agent page it is that agent; from the
palette it is the agent whose conversation is open, if they are in the office (otherwise the run
is refused with a message). An agent step uses the workflow's agent unless it picks another one.
The avatars of the agents a workflow talks to show next to its name, on the screen and in the agent
page menu (◎ marks the current agent when there is none to show).

If a step fails the rest is skipped. **Stop** kills the running command (and everything it started);
on an agent step it only stops waiting, the agent keeps working. The output of each step shows
under it. The previous step's output goes on to the next one: `{{output}}` in an agent request, the
`MINI_OFFICE_OUTPUT` variable in a command. E.g. `npm test`, then an agent step with
`Fix the failing tests: {{output}}`, then `npm test` again.

On the agent page, next to the agent's name, the **⚡ Workflows ▾** button opens a menu with the
workflows of their office: click runs one, click again while it runs stops it, and the right side
shows how the last run ended. **Manage workflows…** opens the screen on that office. While something runs, the button
pulses and shows how many. Extensions > Workflows > **Show in** turns these buttons off.

Workflows are saved in the extension storage, per office; the last run of each stays in memory
until the app closes. The palette (⌘P) has **Run workflow: name** for each one. Code in
`workflows/` of [mini-office-extensions](https://github.com/leandrocoder/mini-office-extensions) (`runner.js` has the logic and is tested there).

### Office map (official extension)

Every office seen from above, in a pixel-art world, live. Each office is a room with one desk per
employee: who is working types at the computer, who is free sometimes gets up for a coffee, the sofa
or a chat with a coworker, who is calling raises a hand and who is away is not there (walks out and
in through the door). Its icon on the activity bar opens it on its own screen, and the palette (⌘P) has **Office map**.

Drag to move, scroll to zoom, `0` or **See all** shows every office, `+` and `-` zoom. Clicking an
employee opens a card with what they are doing, **Follow** (the camera follows them), **Approve** or
**Deny** when they ask for a permission, and **Open conversation** (double click does the same).
Esc closes the card, then the map.

**Room look**, on the map, picks the walls, floor and sofa of each room. It is saved with the office,
so it stays with the map turned off. Code in `office-map/` of
[mini-office-extensions](https://github.com/leandrocoder/mini-office-extensions); the room art is
`src/renderer/office-room.js`, given to extensions as `ext.art.room`.

## MCP servers per agent

In the office details (✎), **MCP servers in this folder** lists the servers a session there can
see: the ones from the folder's `.mcp.json` and Claude's (this folder only or all folders). Each one
is set to **All agents** or **Only the checked agents**. A restricted server doesn't go to new agents
in the office: you have to check who can use it. E.g. WhatsApp only for Nena.

For agents without access, the session gets a `deny` rule for `mcp__<server>` through `--settings`
(its tools disappear) and, if the server comes from `.mcp.json`, `disabledMcpjsonServers` (it doesn't
even connect). The folder's and Claude's files don't change. Agents already in the office need to
restart for it to apply, and the app offers to restart right away (the conversation continues).
Applies to Claude agents.

## Tool blocks

Claude Code deny rules, one per line (`WebFetch`, `Bash`, `Write`, `Read(~/.ssh/**)`...), on two
levels:

- in the office details (✎), **Tool blocks** applies to **every agent in the folder**;
- in each agent's settings, the field with the same name applies **only to that agent** and adds to
  the office's.

The rules go to each agent's session through `--settings`.

A `.claude/settings.json` in the folder applies to any session opened there, and in Claude Code a
deny beats any permission, so it can't be lifted for a single agent. Both fields have the **Bring N
rules from the folder's .claude/settings.json** button, which copies the deny rules from there; on
save, they are removed from the file (the rest of it stays the same) and only apply through the app.
E.g. in Nena's folder, who reads WhatsApp, the internet and terminal blocks live in her settings, and
the other agents in the folder use the internet. Agents that are working need to restart for it to
apply, and the app offers to restart right away.

## Token usage

The off-duty screen and the phone show how much the agent spent today, in the last 7 days and in
total, adding up all its sessions (the app keeps the list). Each finished card shows the tokens of
its run. The count is new input + output + cache writes, read from the sessions' history
(`message.usage` in Claude, `token_count` in Codex). Cache reads are left out, because they are
large and cheap. There is no dollar value.

## History search

The top search (`⌘K`), from 3 letters on, also searches the requests and replies of every session of
every agent and the cards (title and details), ignoring accents and case. Clicking a result opens the
agent or the board.

## Mobile

Phone access is the **Remote** extension (official, in the
[mini-office-extensions](https://github.com/leandrocoder/mini-office-extensions) repo): install it
in **Extensions**, open its screen on the left bar, turn on **Allow access from my phone** and scan
the QR code with the camera. The page opens already paired, on Wi-Fi or 4G, with nothing to install
on the phone. On iPhone, **Share → Add to Home Screen** opens it like an app. Whoever had phone
access on before it was an extension gets Remote installed on its own, with the same pairing (the
phones already paired keep working).

What stays in the app and what is the extension's:

- The app keeps the loader on GitHub Pages (`https://leandrocoder.github.io/mini-office/app/`,
  `src/remote/`, published by `.github/workflows/pages.yml`): it pairs and connects, and paired
  phones keep that address.
- The app keeps the API the phone uses (`src/remote-api.js` and `remoteApi()` in `src/main.js`):
  the agents, their screens, hiring and editing, files sent from the phone (`src/uploads.js`) and
  the extensions' phone screens. Extensions reach the phones with `ctx.remote.*`.
- Remote carries the connection (WebRTC through the PeerJS server, the token and its check),
  the push notifications and the phone page's UI, which the phone downloads from the computer after
  connecting. It passes the phone's requests to the app with `ctx.remote.request`, and the app tells
  the phones what changed through `ctx.remote.serve`. See the extension's README for how it
  connects and its security.

On the phone the first screen is the office: who needs you first, then the team, then who is out. A
tap on the title switches the office, on the extensions' screens too. The bar at the bottom has the team, the first three
extensions of the menu's order (Workflows, Tasks and Notes until you change it) and **More**, the menu
with every extension the computer runs. One with a `phone.js` opens its own screen there (Tasks, Notes, Artifacts, Workflows and Code have one), and the
phone downloads that file from the computer through `/api/extensions/ui`, so a new extension gets
a phone screen without an app update. **Manage extensions** sets the order of the menu, turns each
installed extension on and off, updates and uninstalls it, checks the repos for updates and adds
extensions from a git repo. Remote itself can only be updated from there (it carries the
connection): the phone drops for a moment and comes back with the new version. The extensions can also put actions behind the ⚡ next to the message
box in an agent's chat: the office's workflows are there, and one that is running stays above the box
with its step and a stop button.

The loader changed? Publish to Pages (push to `main`). If the `MoLoader` contract changes, bump
`LOADER_VERSION` in `loader.js` and `MIN_LOADER` in Remote's `ui.js`: the old loader shows "reload
the page".

To test the page without publishing: `npm run build:site`, serve the `site/` folder on
`http://localhost` (the microphone and WebCrypto need HTTPS or localhost) and open the app with
`MINI_OFFICE_REMOTE_URL=http://localhost:<port>/app/ npm start`.

On the page:

- **Agents**: the list by office, with each one's tool (Claude, Codex or CLI) next to the name and what they are doing. Whoever is waiting for you (approval,
  question or a menu open on screen) moves up to **Waiting for you**, and the page vibrates and
  alerts when someone new lands there.
- **One agent**: the tool it wants to use (the command, the file), the options of the open menu as
  buttons, the terminal screen, keys (`↑` `↓` `⏎` `Esc` `Tab` `⇧Tab` `^C`) and a text field. **Send**
  sends the text as a request from you (pastes and presses Enter, like a board task); **Type only**
  writes to the terminal without Enter. In a multiple-choice question a tap ticks an option and the
  **Send** / **Next** button under them submits; with a "Type something else" option open, the text
  field's **Send** answers the question with your text. The 🎤 next to it turns
  speech into text in the field, live (the browser's speech recognition); you check it and tap
  **Send**. When the agent is out of the office, you can start work or continue the last session.
- **Hire and edit**: the **+** in the list opens the new agent form and an agent's ⋮ has **Edit
  agent**. You can change look, name, job title, instructions, tool, model, effort and the other CLI
  command. Folder, worktree and blocks are only in the desktop app: the new agent joins an existing
  office (the worktree follows the settings default) and starts working right away, like in the app.
  If the edit needs a restart, the app restarts the session on its own.
- **Board**: the pending cards of each office, with **Start task** on the ones in an agent's column.

How an option gets picked: the app reads the terminal screen (a hidden copy of it in the main
process, `src/screens.js`, with `@xterm/headless`) and finds the open menu (`src/menu.js`). When you
tap an option, it moves with the arrow keys to it, checks on screen that the cursor got there and
only then sends Enter. A plain Enter would pick the highlighted option, which isn't always the top
one: in Claude Code's "trust this folder?" the highlighted one is **No, exit**. If the screen changes
midway, the choice is canceled and the page tells you. Works with Claude Code menus (approval,
questions, unnumbered menus) and Codex menus.

The page needs the Mini Office window open on the computer to start an agent that is out.

## Desktop mode in a browser

The whole window (agents and their terminals, settings, themes, the extensions) in a
browser on another computer. In the **Remote** extension, turn on **Allow access from a browser**, copy
the link and open it there. A new browser waits until it is approved on the Remote screen of this
computer, where both sides show the same code. This computer has to be awake, with the app open.

It is one more window of the app (see [More than one window](#more-than-one-window)): same data, same
sessions, and the last one that resized a terminal sets its size. What is different there:

- Folders are picked in a dialog of the app. Files dropped on a terminal and images pasted in it are
  sent to this computer first (up to 20 MB) and the agent gets their path.
- To speak, hold Space in a terminal or click the 🎤 at the top. That browser listens and writes the text
  in the terminal, without Enter (Chrome, Edge or Safari; their speech recognition may send the audio to
  Google, Microsoft or Apple). Claude Code's own voice would listen to the microphone of this computer.
- Links open in that browser. An address like `localhost` only exists on this computer.
- What opens something here is hidden: the Finder and editor buttons, and the app's own update.
- The browser keeps ⌘T, ⌘N and ⌘W. Use ⌥⌘T (hire) and ⌥⌘N (new window), or Alt+Shift+T and
  Alt+Shift+N on Windows and Linux. In full screen (menu on the green dot) Chrome and Edge pass the
  original ones. Closing the tab asks first.
- A lost connection comes back by itself, with what was typed meanwhile. After 10 minutes out the page
  loads again. On a slow one the terminals skip output and catch up with the current screen.

How it works:

- `src/remote/desktop/` is the page (`https://leandrocoder.github.io/mini-office/desktop/`). It connects
  like the phone's (WebRTC, see the Remote extension) and runs the app's own `src/renderer` in a frame.
  A service worker answers for its files: they come from this computer through the connection and stay
  in the browser until they change.
- `src/renderer/remote-shim.js` takes Electron's place under `src/preload.js` in that frame.
- `src/remote-window.js` is the window on this side: it runs the same IPC channels as a local one, except
  those that open something on this computer. Nothing runs twice when the connection comes back.
  `src/wire.js` is the format of the messages.
- Artifacts go as one text with the files next to them inside (`inline` in `src/pages.js`) and run in a
  frame isolated from the page.
- Who gets in is decided by the extension (`remote/desktop.js`). **An approved browser can do everything
  you do here**, commands in the terminal included. Only the approvals themselves stay on this computer.

To test it without publishing: `scripts/try-remote.sh` opens a second Mini Office with empty data, the
extensions of the clone next to this repo and the page on localhost. Open the link on the same computer.

## Current task

Under each agent's name (on the list card and on its page) there is a short label, up to 20
characters, with what it is doing right now (e.g. "Fixing login bug"). The agent writes it itself
with the `set_current_task` tool, when it starts a request and whenever its focus changes. Too long
is refused and the agent writes it shorter. Agents with a custom command don't get the tool. Tags
from older versions (typed by hand, with a link, or longer than 20 characters) are removed.

Clearing the conversation (the New conversation button, ⌘⇧K, or a `/clear` typed in the terminal)
would lose that task with the context, so it becomes a card in the agent's To do on the office's
board, with the work summary and the last request in its details, and the label is cleared. If the
agent already has an open card with the same title, no copy is made.

## Me

You also have an avatar, in the side list footer. Clicking it opens the name and look editor. The
first time, the name is the first name of your macOS account and the look is random. The data lives
in `data/app.json` and applies to every office.

## Tasks (official extension)

The task board is an official extension (`tasks/` in [mini-office-extensions](https://github.com/leandrocoder/mini-office-extensions)). Turned off (Extensions > Tasks), tasks leave the
whole app: the screen, the board tools the agents get, recurring and triggered cards, the automatic
queue and the board on the phone. Turned on again, everything is back,
since the data stays in its folder.

Its icon on the activity bar opens the board screen: the offices on the side bar (with the number of
open cards), the board of the selected one in the center. The palette (⌘P) has **Board: office**, and
the search hits for cards open it too. Each office has its own
board. The columns are **To do**, one per agent in the folder and **Done**. Type in the **To do** box
and press `Enter` to create a task, drag to change column or position, double click to edit. `Esc`
or clicking Employees closes the board.

**⚙ Settings** on the board opens the office's task settings: the automatic queue. The Jira
integration was removed in version 1.4.0 of the extension: cards that came from Jira stay as plain
cards, and the saved Jira connection is deleted.

The chips above the columns filter the board: click yourself or one or more agents to see only their
columns, and **All** to go back. **To do** and **Done** always stay visible and complete, because a
card in those columns doesn't keep which agent it came from. The filter applies per office while the
app is open.

Next to **To do** is the human's column, with your name and avatar. Since you don't belong to a
folder, it shows on every office's board. Drag a card to it to assign the task to yourself. It has no
**Start task**: when you are done, move the card to **Done**.

Dragging to an agent's column only records who will do it. For the agent to start, click **Start
task** on the card: the title and details reach the agent as a request from you. If the agent is out
of the office, the app starts a new session first. The delivery is refused, with a warning, if the
agent is stuck on an approval or a question for you. Moving the card to another column enables the
button again, and moving to **Done** stays manual.

If the agent is fired, its tasks go back to **To do**. An office with no agents stays in the list as
long as it has a pending task (any card outside **Done**) or notes (Notes extension). In place of the agents it
shows **Pending Tasks**, **Notes** or both: with tasks, clicking opens the board; with only notes, it
opens the notes. When nothing is left, it leaves the list. Done cards stay saved and show up again if
an agent joins that folder. The board is saved in `data/extension-data/tasks/boards/`, one file per
office, and follows the folder if it is renamed. Older versions kept the boards in the office's
`board.json` and the details in `task-details/`; the extension moves them to its folder on the first
launch, with the automatic queue of each office.

One click on the card opens the task, with the title and a long details text (up to 100 thousand
characters). Double click renames it right on the card. A card with details shows a lines icon.

### Card status

A card handed to an agent (**Start task**, recurring task or `send_task`) shows the run status,
updated by the hooks: **In line** (the agent is still finishing another request), **Working**,
**Waiting for you** (approval or question), **Finished, review** and **Stopped** (the session ended
first). The request is matched by its text when it reaches the agent, so a card handed over in the
middle of another request only starts when Claude takes it from the queue. Moving to **Done** stays
manual; moving to another column clears the status.

### GitHub triggers

On the card, **Run when…** makes the task run on its own when something happens on GitHub, in the
office's repository: **CI fails on a PR of mine** (again on every new commit to the PR), **A PR asks
for my review** or **An issue is assigned to me**. The app checks `gh` every 5 minutes. The first
check only records what already exists; anything that shows up later goes to the column's agent,
with the event title and link, when the agent is free (like recurring tasks). The card shows whether
it is watching, how many events are queued or the error (e.g. `gh` not logged in).

### Recurring tasks

To make a task run on its own every x time, open the card and check **Repeat this task**. Pick the
interval (minutes, hours, days or weeks) and the **Next run**, which also sets the time of the
following ones: with "every 1 day" and next at 09:00, it runs every day at 09:00. Then drag the card
to an agent's column. The card doesn't leave the column after running, and **Run now** runs it right
away without changing the schedule.

The app is in charge, so the schedule only moves with it open and the Mac awake. Rules:

- **Agent out of the office:** the app starts a new session, like **Start task**. While running, the
  task goes into the same conversation, which keeps piling up context.
- **Agent busy:** the task waits for it to finish the current request, for you to answer an approval
  or for you to finish typing in its terminal. Runs never overlap. If you interrupt the agent with
  `Esc`, the wait can last up to 10 minutes, because Claude Code doesn't report the interrupt. A draft
  of yours holds the delivery for up to 5 minutes; after that it would go along with the task.
- **App closed or Mac asleep:** whatever came due in that time runs once when it comes back, not once
  per missed time.
- **Delivery failure** (folder gone, agent didn't get ready): the card shows the reason, you get an
  alert and the app retries every 10 minutes, without changing the time of the next runs.
- **Pause:** move the card to **To do**, the human's column or **Done**. When it goes back to an
  agent, what was missed in between doesn't run. To turn it off, uncheck **Repeat this task**.

The schedule lives in the card itself, in the office's board file.

## Where the data lives

Everything the app writes is in a single folder, `~/Library/Application Support/mini-office/data/`
(on Windows, `%APPDATA%\mini-office\data\`; on Linux, `~/.config/mini-office/data/`), in JSON and
Markdown you can open in any editor:

```
data/
  settings.json               settings
  app.json                    your profile and the order of agents and offices
  agents/<id>.json            one agent
  offices/<hash>/office.json  office name, description and icon
  ui.json                     hours worked, widths, what was open
  usage.json                  account usage
  artifacts/<agentId>/        pages the agents generate (shown by the Artifacts extension)
  uploads/<agentId>/          files sent from the phone
  personas/<agentId>.md       "Other CLI" persona
  worktrees/                  agent worktrees
  extensions/<id>/            installed extensions (the official ones too)
  extensions.json             extensions turned off, places hidden, the bar of their icons
                              and the projects they are available in
  extension-sources.json      the repo each extension came from, pending updates
  extension-repos/            clones of those repos
  extension-data/<id>/        what each extension saves (the workflows, the task boards in
                              tasks/boards/ with the long text of each card in tasks/details/,
                              the notes in notes/notes/, the artifacts index in artifacts/)
  corrupt/                    files that could not be read
```

The rest of the `mini-office/` folder (Cache, Local Storage, GPUCache...) belongs to Electron and
holds none of your data. To back up, just copy `data/`. The conversations with the agents live in
Claude Code (`~/.claude/projects/`), outside the app.

Older versions kept these files loose in `mini-office/` and the agents in `mini-office/store/`. On
first launch the app moves everything to `data/`. Old worktrees stay where they are, because git
stores their path; new ones go to `data/worktrees/`.

Saving only rewrites the files that changed. An unreadable file goes to `data/corrupt/`, the app
warns you and loads everything else. On first launch, the old `agents.json` is converted and kept as
`agents.json.v1.bak`. If the conversion fails, the app keeps using `agents.json` and tries again on
the next launch.

## Checklists (official extension)

Checklists per office (`checklists/` in [mini-office-extensions](https://github.com/leandrocoder/mini-office-extensions)),
made by you or by the employees (`create_checklist`, `update_checklist`, `read_checklists`,
`delete_checklist`). **☑** next to the agent's name opens them in a panel on the right of the
conversation, both on screen together; the icon on the activity bar opens the full screen.
Items can have a description and be split into groups. The checklists are on the phone too (`phone.js`).

The panel is a place any extension can use (`ext.panel`, in `src/renderer/extensions.js`). One shows at
a time, it can be resized by its edge, and the open one and its width are kept in `ui.json`. Each
extension's details page can hide it (**Show in**).

## Notes (official extension)

The notes are an official extension (`notes/` in [mini-office-extensions](https://github.com/leandrocoder/mini-office-extensions)). Turned off (Extensions > Notes), they leave the
whole app: the screen, the `read_notes`/`edit_notes` tools, the item in
the agent's menu and its screen on the phone. Turned on again, everything is back.

Its icon on the activity bar opens the notes screen: the offices on the side bar (with how many
notes each has), the notes of the selected one in the center. Each note shows the avatar of who wrote
it (you or an employee); the first line becomes the title. A note opens rendered (headings, tables,
task lists, code, links); **Edit** or a double click shows the Markdown in the editor, and **View**
or Esc goes back. **+ New note** creates a note of yours, opened in the editor, and a new note left
empty disappears. The dots above the list filter by author. `⋯` → **Notes…** on
the employee's card opens the list already filtered to their notes; the palette (⌘P) has **Notes:
office**. It saves on its own while you type. At the bottom of the side bar you pick which notes the
agents can read and edit.

An office with notes stays in the side list even without agents, with a **Notes** link. Notes are
saved in `data/extension-data/notes/notes/`, one file per office, follow the folder if it is renamed
and stay there if the author is fired. Older versions kept them in the office's `office.json` and the
access in the settings; the extension moves both on the first launch.

## Artifacts (official extension)

The artifacts are an official extension (`artifacts/` in [mini-office-extensions](https://github.com/leandrocoder/mini-office-extensions)). Turned off (Extensions > Artifacts), they
leave the whole app: the screen, the `open_page` tool and its screen on
the phone. Turned on again, everything is back.

Its icon on the activity bar opens the screen: the offices on the side bar, the HTML pages of the
selected one in the center, with the avatar of who made each. It lists the pages the employees save
in their artifacts folder, the HTML pages sent from the phone and the artifacts published on
claude.ai (found in the Claude sessions). Click opens a local page right there, and it reloads when
the file changes; 📁 opens the folder; `⇄` changes the agent or the office. When an employee uses
`open_page` while you are looking at them, the screen opens on that page. A local `.html` path
clicked in the terminal opens there too. The palette (⌘P) has **Artifacts: office**.

The pages stay in `data/artifacts/<agentId>`. The index (office and agent of each artifact) is in
`data/extension-data/artifacts/`; older versions kept it in `data/artifacts.json`, and the extension
moves it on the first launch.

## Employee of the month (official extension)

The ranking is an official extension (`employee-of-the-month/` in [mini-office-extensions](https://github.com/leandrocoder/mini-office-extensions)). Its icon on the activity bar opens
the screen: the offices on the side bar (with who leads each one), the podium and the table of the
selected office, and `‹`/`›` to see other months. Points: 1 for each 15 minutes worked (the time
clock) plus what other extensions give (Tasks: 10 per card finished). The leader of each office gets
a 👑 after their name in the side list. Turned off, the
screen and the crowns leave the app. It saves nothing of its own.

## Claude memory

The file icon on the office header opens the memory Claude Code saved for its folder
(`<profile>/projects/<folder>/memory`), across all profiles (`~/.claude`, `~/.claude-personal`...).
On the left is the list in `MEMORY.md` order, with name, description and type; memories mentioned in
the index with no file show up dimmed, and the ones not in the index go to the end. On the right, the
whole file like in the VS Code editor, with Markdown colors and line numbers (it isn't a preview).
Read only. The screen updates on its own when the files change, and ↻ reloads.

## Top bar

The top bar is the window's drag handle. On the left are **back** and **forward** (`⌘[` and `⌘]`),
which step through agents in the order you opened them.

In the middle is the agent search (`⌘K` or `Ctrl+K`), by name, job title, office and current task.
Type the name and press `Enter` to open the agent; `↑`/`↓` picks another result and `Esc` closes.

## Team: agents handing off tasks

Each agent gets these Mini Office tools (MCP, no approval needed):

- `list_agents`: lists the coworkers, including the ones out of the office;
- `send_task`: hands a task to a coworker. If they are out, the app starts a new conversation and
  sends it. The task starts right away and, with the Tasks extension on, becomes a card in their
  In progress on the board ("from <who asked>"). When they finish, whoever asked gets their final reply as a new request, starting with
  `[Mini Office reply]`. The reply waits for the asker to be free (no request in progress, no open
  question for you, no draft of yours in the field). With `reply: false`, nothing comes back. If the
  coworker leaves the office before finishing, the asker is told.
- With the Tasks extension on, the board tools:
- `add_task`: creates a card on the agent's office board, with a title and optional Markdown
  details, without starting the task. Without `assignee` it goes to the Backlog; with `me` or an
  agent id it goes to that person's To do. Returns the card id;
- `list_tasks`: lists the cards of the office board, with id, title, status (`backlog`, `todo`,
  `in_progress`, `review`, `done`), assignee, details and dates;
- `update_task`: changes a card's title and/or details;
- `move_task`: moves a card to a status (`backlog`, `todo`, `in_progress`, `review`, `done`) and,
  optionally, to another person (`assignee`). Moving doesn't start the task;
- `delete_task`: deletes a card and its details;
- `read_notes` / `edit_notes`: read and write the office notes (or another office's, by folder).
  Without `note_id`, `edit_notes` creates a new note with the agent as author; with `note_id` it
  replaces the whole text, appends to the end or deletes (empty text). With the Notes extension on;
  on its screen you pick whether the agent edits only the notes it wrote, all notes in its office or
  the ones in any office.
- `set_current_task`: the agent's own label under its name, what it is doing now, up to 20
  characters. Empty text clears it.

In **Settings → Agents** you pick whether each agent sees every agent or only the ones in the same
folder (which notes it can read and edit is on the Notes screen). Agents that
were already running when these tools came in need to restart to get them.

To avoid a chain, an agent whose last request came from another agent can't pass the task along.
The delivery is also refused, and the sender is told, when the coworker is stuck on an approval or a
question for you, because the task's Enter would answer it.

## Run

```sh
npm install
npm start
```

Only one Mini Office runs per profile. Opening it again (or `npm start` while the installed app is
open, since both use the same data folder) just brings its last used window to the front.

To build the `.app` and install it in `/Applications` (closes the open app, swaps in the new one and
reopens it), in a separate Terminal window:

```sh
./build.sh              # dev build
./build-production.sh   # protected build
```

The dev build doesn't protect the code.

Under the hood they call `npm run install:app` and `npm run install:app:production`.
`npm run package` and `npm run package:production` only build the app into `dist/`
(`scripts/package.js`). `node-pty` stays outside `app.asar` because `spawn-helper` has to be a real
file.

### Linux

Tested on Ubuntu 26.04 (x64, GNOME/Wayland). From a fresh clone, one command does everything:

```sh
npm run setup:linux
```

It checks the prerequisites (Node.js, `build-essential`, `python3`; it warns if the Claude Code
CLI is missing), runs `npm install` (which compiles `node-pty` for Electron), builds
`dist/Mini Office-linux-x64`, installs it and offers to enable the Chromium sandbox. That last step
asks for your sudo password once. Then open **Mini Office** from the applications menu, or run
`mini-office` in a terminal.

The steps one by one:

```sh
sudo apt install build-essential python3   # if missing
npm install                                # also compiles node-pty for Electron
npm run install:app                        # build + install to ~/.local/opt/mini-office (no sudo)
npm run linux:sandbox                      # once, sudo: AppArmor profile for the sandbox
```

`./build.sh` and `./build-production.sh` also work: on Linux they build in the current terminal,
install and reopen the app. The app goes to `~/.local/opt/mini-office`, with `mini-office` in
`~/.local/bin` and an entry in the applications menu (`scripts/linux/install.sh`).

**If the app doesn't open** and a terminal run shows *"The SUID sandbox helper binary was found,
but is not configured correctly"*, the sandbox step is missing: run `npm run linux:sandbox`. Run it
again if you move the repository folder, because the profile also covers the repository's
`node_modules/electron` (used by `npm start`).

What differs from the Mac:

- **node-pty** has no Linux prebuild, and npm 11 blocks its install script. `scripts/postinstall.js`
  compiles it for Electron with `@electron/rebuild`.
- **Sandbox**: Ubuntu 24.04+ blocks unprivileged user namespaces for apps without an AppArmor
  profile, and Electron aborts with "The SUID sandbox helper binary was found, but is not configured
  correctly". `scripts/linux/apparmor.sh` (`npm run linux:sandbox`) installs a profile that only allows
  `userns` for the installed app and for `node_modules/electron` (`npm start`). It doesn't confine
  the app otherwise. This is the same approach Ubuntu uses for other Electron apps. The build's smoke test runs with
  `--no-sandbox` (temporary profile, opens and quits).
- **Shell**: agents run in `$SHELL` (bash on a default Ubuntu), not zsh. `config.json` has a
  `platforms.linux` block with a plain `claude {args}` (the Mac command uses zsh's `whence`), `~` as
  the default folder and Linux monospace fonts.
- **Run script** (▶): opens the first terminal found (Ptyxis, GNOME Terminal, Konsole, …) instead of
  Terminal.app (`src/platform.js`).
- **Your name** comes from the GECOS field of `/etc/passwd` instead of `id -F`.
- **Not available on Linux**: Approve/Deny buttons in notifications (clicking opens the agent),
  Dock bounce and, depending on the desktop, the badge count. The `EnableEmbeddedAsarIntegrityValidation`
  fuse is flipped, but Electron only enforces it on macOS and Windows.

### Build protection

The code is proprietary (see `LICENSE`). `npm run package:production` protects the app:

- **Bytecode**: the main process files (`src/*.js`) become V8 bytecode (`.jsc`, with `bytenode`),
  compiled by Electron itself. The app only ships the `.jsc` files and a stub that loads each one.
- **Obfuscation**: renderer and preload are obfuscated (`javascript-obfuscator`), and so is the
  phone loader on GitHub Pages (`npm run build:site`).
- **Electron Fuses**: doesn't run as Node (`ELECTRON_RUN_AS_NODE`), ignores `NODE_OPTIONS` and
  `--inspect`, only loads the app from `app.asar` and checks its digest on launch. If someone changes
  a byte of `app.asar`, the app doesn't open (`ASAR Integrity Violation`), even after re-signing.
- **Local signature** (no Developer ID for now). Anyone downloading through the browser has to
  allow it in System Settings → Privacy & Security → **Open Anyway** the first time.

Both builds (dev and production) are signed on the Mac with **Mini Office Local Signing**, a
self-signed certificate in the login keychain. `scripts/mac/signing-identity.sh` creates it on the
first build and trusts it for code signing (macOS asks for your password once). With the same
certificate on every build the app keeps its identity, so macOS keeps the permissions you gave it
(folders, notifications, keychain) after an update. If the certificate can't be set up, the build
falls back to an ad-hoc signature, which changes every build and makes macOS ask again.

At the end, the script opens the packaged app in a temporary profile (`MINI_OFFICE_SMOKE=<folder>`),
checks that the window and the official extensions (Remote included) loaded without errors and fails
the build if not.
`MINI_OFFICE_SKIP_SMOKE=1` skips this check. `update.sh` sets it, so updating doesnt run the UI test
on the machine of whoever is updating.

None of this makes the code impossible to read, only expensive. The real protection is the license.

## Usage

- `+` or `⌘T`: new agent (name, job title, folder and instructions)
- `⋯` on the agent: Edit, End shift (ends the Claude session and keeps the agent in the list) and
  Fire (removes the agent from the list)
- Double click: starts a new session if the agent is out of the office; if it is already working,
  edits the agent
- `⌘,`: settings
- `⌘K` or `Ctrl+K`: search for an agent; `⌘[` / `⌘]`: back and forward between agents
- An off-duty agent shows "is not in the office", the **Continue the last session** button and the
  **Start a new session** link (only **Start working** when there is no previous session); Claude
  only starts when you click one of them
- Dragging files into the terminal: pastes the escaped path
- `Shift+Enter`: new line in the Claude Code prompt

## Languages

The app ships in English and can be switched to Portuguese or Spanish in **Settings → General →
Language**. The switch applies right away, without restarting the sessions.

Each language is a file in `src/locales/<code>.json`, with flat keys (`"menu.fire": "Fire"`).
`{name}` in the text is replaced by the value when shown
(`"away.title": "{name} is not in the office"`). `en.json` is the default: a key missing in another
language shows in English.

To add a new language, copy `en.json` to `<code>.json` (e.g. `fr.json`), change `_meta` (`name`
shows in the picker, `locale` formats dates and times) and translate the values. It shows up in the
language list on its own.

Every new text has to go into **all** language files. In HTML, use `data-i18n` (text),
`data-i18n-title`, `data-i18n-placeholder`, `data-i18n-aria-label` or `data-i18n-html`; in code,
`t('key', { ... })`. `npm run check:i18n` checks that all languages have the same keys and that
every key used in the code exists. It runs on its own before `npm run package` and blocks the build
if any is missing.

The text the app sends to Claude along with the agent's instructions (`persona.*`) also follows the
chosen language.

## Updates

Every 3 hours (and 20 seconds after opening) the app reads
`https://leandrocoder.github.io/mini-office/version.json`. The Pages workflow
(`.github/workflows/pages.yml`) runs on every push to main and `scripts/build-site.js` writes that
file with the last commit on main: date, short hash, and the PR title, number and branch when it was
a merged PR. The app compares it with the commit it was built from (`committedAt` in the
`build.json` written by `scripts/package.js`, or `git log` when running with `npm start`). When main
is newer, an "Update available" button shows up on the right of the top bar. Settings → About shows
what changed, a "See changes" link to the GitHub compare page and a "Check now" button. The check can
be turned off there. The code is in `src/updates.js`.

Clicking "Update available" (or "Update now" in Settings → About) asks first, then opens a new
terminal window running `./update.sh` in the repo the app was built from (`source.json`, written by
`scripts/package.js`). It runs `git fetch origin`, switches to main from any branch
(`git checkout -f -B main origin/main`), runs `git reset --hard origin/main`, `npm i` and
`./build.sh --run`, which closes the app, builds, installs and reopens it (without the UI test of
the build). This throws away
uncommitted changes and local commits on main in that repo. A production build updates with
`--production`. On Windows, or when the repo can't be found, the app only explains how to update by
hand. You can also run `./update.sh` yourself from the repo folder.

The app reopens the conversations that were open when it closed, so after an update (or a normal
quit, or a crash) you continue where you stopped. The main process keeps the list of agents with a
running session in `ui.json` (`openSessions`), and on launch the interface starts them again with
`--resume`. An agent you sent home before closing stays out.

They come back in a queue, two at a time: the conversation on screen first, then its office, then
the other offices. The next one starts when the previous is ready (its `SessionStart` hook) or after
12 seconds. Each one starts Claude Code, reads its whole history and opens its MCP servers, and
starting them all at once froze slower machines. Agents waiting in line show **Reopening…** in the
list; opening one puts it first in line. **Settings → Agents → Conversations that reopen with the
app** picks all of them (default), only the ones in the current office or only the one on screen.
The others stay paused and continue where they left off when you open them.

To test the flow, push any commit to main and wait for the Pages workflow to finish. "Check now" in
Settings → About picks it up right away.

## Settings

The ⚙︎ at the top of the list (or `⌘,`) opens the app settings:

- **Agents**: the Claude and Codex commands, the tool, the suggested folder for new agents and the
  model/effort preselected in the new agent form.
- **Terminal**: font, size, scrollback lines and blinking cursor. Changes right away in every open
  terminal.
- **General**: **Theme** (Mini Office, Mini Office Light, Dracula, Nord, Gruvbox, Catppuccin, Solarized
  Dark and Light, or System, which follows the computer's light/dark). A click applies it right away in
  every window, the extensions and the agents' terminals; also in the palette (`⌘P`, "Theme: ..."). The
  agents keep working: Claude Code runs with its `auto` theme and repaints itself (unless you picked a
  theme of your own there, such as a colorblind one); Codex takes the new colors the next time its
  session starts. The themes are in `src/renderer/themes.js`. Also here: language and **Keep the computer
  awake**: never, while there are recurring or triggered tasks in an agent's column, or always while
  the app is open (only prevents idle sleep: the screen can still turn off, and closing the lid still
  puts it to sleep). It doesn't count as you using the computer, so chat apps still show you as away.
- **Permissions** (Mac): whether Full Disk Access, Accessibility and the microphone are on, with a button
  that opens each one in System Settings. macOS has no permission for everything at once and only you
  can turn them on. They apply to the whole app, agents and extensions included, and stay after an
  update because every build is signed with the same certificate.
- **Git**: whether new agents start on a separate branch, the worktrees folder (applies to new
  copies), the branch prefix (`mini-office/` by default; applies to new branches), opening PRs as
  drafts, and whether the app takes a checkpoint on every request and how many it keeps per agent.
- **Alerts**: turns the Dock number, the bouncing icon and the system notification on or off. The 💬
  bubble on the avatar and the icon on the card always show.

Settings are saved in `~/Library/Application Support/mini-office/data/settings.json`. **Restore
defaults** goes back to the values in `config.json`.

### `config.json`

Initial setting values (applies to whatever wasn't changed on the settings screen):

- `agentCommand`: command each agent runs when it opens. `{args}` is replaced by the agent's
  arguments (name, instructions, session). It runs inside an interactive zsh, so aliases and
  functions from `.zshrc` work.
- `defaultCwd`: suggested folder in the picker.

## Structure

- `src/main.js`: window, PTYs and IPC (main process)
- `src/windows.js`: what each window keeps for itself and which one reopens each conversation
- `src/i18n.js` and `src/locales/*.json`: app languages
- `scripts/check-i18n.js`: checks that all languages have the same keys
- `src/mcp.js`: minimal MCP server for the team tools
- `src/updates.js`: checks `version.json` on GitHub Pages and tells the window when main is newer
- `src/remote-api.js` and `src/remote/`: the API the phone uses and the phone page's loader (the connection is the Remote extension's)
- `src/remote-window.js`, `src/wire.js`, `src/renderer/remote-shim.js` and `src/remote/desktop/`: the window in a browser (see [Desktop mode in a browser](#desktop-mode-in-a-browser))
- `src/tokens.js`, `src/checkpoints.js`, `src/triggers.js`, `src/search.js`: usage, checkpoints, GitHub triggers and history search
- `src/runs.js`: tracked runs (card status and the `send_task` reply)
- `src/extensions.js` and `src/renderer/extensions.js`: extension host (see [Extensions](#extensions))
- `src/extension-sources.js`: installs extensions from git repos, lists the official ones as recommended and keeps the installed ones up to date
- `src/extension-deps.js`: installs an extension's npm packages into its own folder
- `src/worktrees.js`: per-agent worktree, diff, commit, push, PR and merge
- `src/screens.js` and `src/menu.js`: copy of each terminal's screen and reading of the open options menu
- `src/background.js`: each agent's background tasks (read from the session history)
- `src/preload.js`: safe bridge between the UI and the main process
- `src/renderer/`: UI (side list + xterm.js)
- `build/icon.png` and `build/icon.icns`: app icon (the `.png` goes to the Dock on `npm start`; the `.icns` is the packaged app's icon)
- `src/renderer/assets/logo.png`: logo at the top of the side menu
- `docs/`: the project landing page, published on GitHub Pages (English only; not part of the app)
- `scripts/postinstall.js`: downloads Electron and fixes the permission of node-pty's
  `spawn-helper` (npm 11 blocks install scripts)
