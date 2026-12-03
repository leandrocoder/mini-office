# Mini Office

An Electron terminal with a side list of Claude or Codex agents. Each agent has a name, a job
title, a working folder and personality/role instructions, and is a real shell (login zsh, via
node-pty) that starts Claude Code or the Codex CLI.

Agents are grouped by folder: each folder is an **office**, with an editable name and
description (✎ on the header; the + on the header creates an agent already in that folder).
Clicking the header collapses/expands the office. Offices and agents are reordered by dragging
(agents only inside their own office). The order and the collapsed state are saved.

Agents and offices are saved in `~/Library/Application Support/mini-office/data/` and come back
when the app reopens (see [Where the data lives](#where-the-data-lives)). The instructions go to
Claude via `--append-system-prompt`, together with the name and job title.

**Start working** always starts a new conversation. Below it, the link **Continue the last
session where it left off** resumes the previous conversation (`--resume`); it only shows up if
that conversation still exists. The app saves the ID of the agent's current session on every hook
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

## Office panel

Clicking the office name in the side list opens its panel in the center, with the conversation on
the right (the ▾ arrow still collapses the office). Everything about the office lives there: tasks,
notes, artifacts, Claude memory, settings and "hire". Esc or × closes the panel.

The conversation has a bar on top with the employee's avatar and name (click opens their profile)
and a × that closes the conversation, leaving the panel full screen. Clicking an employee brings the
conversation back. The border between the two can be dragged to change the width. Opening another
employee with the panel open switches the panel to their office.

- **Top**: the room drawn with the office colors, greeting, name, description and folder. Clicking
  the room opens the office map focused on this office.
- **Numbers**: who is working, open tasks and tasks done today, open PRs (warns if CI fails) and
  hours worked today with the day's tokens.
- **Overview**: one card per employee with status, what they are doing, hours today and tokens.
  **Message** sends a text straight to them without opening the conversation (it arrives as a
  request from you). Next to it, a summary of the board, the latest notes and the PRs. **Changes**
  opens the employee's diff.
- **Tasks**: the office board.
- **Notes**: the office's note list (see [Notes](#notes)).
- **Artifacts**: the HTML pages from every employee in the office, with the avatar of who made it.
  Click opens the page right there; 📁 opens the folder. When an employee uses `open_page`, the
  panel opens on this tab.
- **Timeline**: what each employee did, with time, grouped by day (arrived, tools, finished, asked
  for approval, finished a card, got a message, left). Stays on the device, last 500.
- **Employee of the month**: podium and ranking for the month (10 points per finished card, 1 point
  per 15 min worked). The first in each office gets a 👑 in the side list.

The time clock counts 10 s for every 10 s the employee is working (same rule as the map) and keeps
70 days in `data/ui.json`. A card gets `doneAt` when it moves to Done.

Other features tied to the panel:

- **Command palette (⌘P)**: opens the panel, board, notes, timeline, ranking or memory of any
  office, talks to or starts an employee, turns on focus mode, sound and more.
- **Focus mode**: the 🌙 in the bottom bar silences the Dock bounce and notifications for 30 min,
  1 h or 2 h (each click steps forward). The dot in the list and the Dock number stay.
- **Sound**: a short chime when someone finishes or calls you (Settings > Alerts, or from the
  palette).
- **Confetti** when a card moves to Done.

## Autopilot work

- **Automatic queue** (office settings): whoever is in the office and free picks up the next card
  in their column on their own, top to bottom. Recurring and triggered cards follow their own
  schedule.
- **Approve without opening the conversation**: when someone asks for approval, their card in the
  office panel and on the map shows what they want to run, with **Approve** and **Deny**. On macOS
  the notification also has both buttons. Approve picks the "Yes" in the on-screen menu; deny picks
  "No" (the agent stops and waits for you to say what to do). A regular question still needs the
  conversation.
- **Stuck alert**: ⚠️ in the list, the panel and the map when the employee calls the same tool with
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

## Coordinator

In the office details (✎), **Coordinator** picks one employee of the office to manage the others for
you, so you don't have to approve every step:

- **Approvals and questions**: when a colleague asks for approval or asks a question (including
  multiple-choice ones), it goes to the coordinator instead of calling you, with the tool, the command,
  the menu options and the last lines of the screen. The coordinator decides with `answer_approval`,
  `choose_option` or `message_agent`. Its persona tells it to approve normal project work and to deny,
  or call you, for anything destructive or irreversible (deleting outside the project, force push,
  main, deploys, production, secrets) and whenever it is not sure.
- **Stuck alerts** (loop or no signal) go to it too; it can look with `read_screen`, stop with
  `interrupt_agent` and redirect with `message_agent`.
- **Rounds** (every 10, 15, 30 or 60 min, or off): a summary of the team (free, working, waiting,
  stuck, out) and the open cards. It is only sent when something needs attention and the situation
  changed since the last round: cards in To do while someone is free, cards running for over 2 h,
  finished cards waiting for review, someone waiting or stuck. The coordinator hands out cards with
  `move_task`/`send_task`, reviews finished ones and helps whoever is stuck.
- **You are still called** when the coordinator uses `call_user`, when it is itself waiting for you,
  or when a request it got stays unanswered for 5 min.

Messages pile up while the coordinator is busy and go in one message when it is free; an approval
brings it to the office if it is out, a round does not. What it decides shows in the office
timeline. Its tools (`team_status`, `read_screen`, `answer_approval`, `choose_option`,
`message_agent`, `interrupt_agent`, `call_user`) only exist for the coordinator and only reach
colleagues in its own office. Works with Claude and Codex; whoever takes or leaves the role restarts.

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

## Skills and plugins

**Library** (Settings > Skills): skills written in the app, each with a name, a "when to use it"
description and Markdown instructions. They are saved in `data/skills/<name>/SKILL.md`.

Who gets what is picked on two levels, like tool blocks:

- in the office details (✎), the checked library skills apply to **every agent in the folder**, and
  each installed plugin or skill can be turned on or off for all of them;
- in the agent's **Skills** tab, the agent adds more library skills and can change any installed item
  just for themselves ("As in the office" keeps the office's choice).

**Installed** items are what Claude Code or Codex already has: plugins from
`~/.claude/plugins/installed_plugins.json`, skills in `~/.claude/skills/` and in the folder's
`.claude/skills/`, and Codex skills in `~/.codex/skills/`, `~/.agents/skills/` and the folder's
`.agents/skills/`. Your config files are not changed; everything applies only to the session:

- **Claude**: the agent's library skills go into a local plugin built at every start
  (`data/agent-skills/<agentId>/`, passed with `--plugin-dir`), so they show up as `/office:<name>`.
  Plugins turned on or off go in `enabledPlugins` and skills in `skillOverrides` (plus a
  `Skill(<name>)` deny when off), all in `--settings`.
- **Codex**: it only reads skills from its own folders, so the app copies the library skills that some
  Codex agent uses to `~/.codex/skills/mini-office-<name>/` (and removes them when nobody uses them).
  Each Codex agent gets `-c skills.config=[...]` turning off the ones it doesn't have and the
  installed ones turned off for it.
- The "Other CLI" gets neither.

Agents that are working need to restart for a change to apply; the app offers to restart.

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

In **Settings → Mobile** you turn on phone access and a QR code shows up. Scan it with the camera and
the page opens already paired, on Wi-Fi or 4G, with nothing to install on the Mac or the phone. On
iPhone, **Share → Add to Home Screen** opens it like an app.

How it connects: GitHub Pages (`https://leandrocoder.github.io/mini-office/app/`, published by the
`.github/workflows/pages.yml` workflow) only hosts the loader (`src/remote/index.html`, `loader.js`):
it pairs and connects. The UI (`src/remote/ui`) ships inside the app and the phone downloads it from
the Mac through the `/api/ui` route after connecting (`src/remote-ui.js`). The phone caches the UI
and the Mac only sends it again when it changes, so the phone screen always matches the installed
app, with no deploy wait. The build time and commit of the app show at the end of the agent list.
The QR code carries the Mac's id on the signaling server and the access token in the link's `#`,
which never leaves the phone. The Mac (a hidden window, `src/remote-host`) and the phone meet on the
public PeerJS server (`0.peerjs.com`) and open a direct WebRTC data channel, encrypted with DTLS.
When the network doesn't allow a direct connection, the data goes encrypted through the PeerJS TURN
relay. The API (`src/remote.js`) is the same as before, just over the data channel.

Only the UI changed (`src/remote/ui`)? Just reinstall the app. The loader changed? Publish to Pages
(push to `main`). If the `MoLoader` contract changes, bump `LOADER_VERSION` in `loader.js` and
`MIN_LOADER` in `src/remote-ui.js`: the old loader shows "reload the page".

To test the page without publishing: `npm run build:site`, serve the `site/` folder on
`http://localhost` (the microphone and WebCrypto need HTTPS or localhost) and open the app with
`MINI_OFFICE_REMOTE_URL=http://localhost:<port>/app/ npm start`.

On the page:

- **Agents**: the list by office, with what each one is doing. Whoever is waiting for you (approval,
  question or a menu open on screen) moves up to **Waiting for you**, and the page vibrates and
  alerts when someone new lands there.
- **One agent**: the tool it wants to use (the command, the file), the options of the open menu as
  buttons, the terminal screen, keys (`↑` `↓` `⏎` `Esc` `Tab` `⇧Tab` `^C`) and a text field. **Send**
  sends the text as a request from you (pastes and presses Enter, like a board task); **Type only**
  writes to the terminal without Enter, to answer an "Other" in a question. The 🎤 next to it turns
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

Security:

- The token never goes over the network. When the channel opens, the Mac sends a nonce, the phone
  replies with an HMAC of the token over the nonces and the DTLS fingerprints of both ends, and the
  Mac replies with its own HMAC. Without the token you can't get in, and the phone only sends
  requests after checking the Mac's proof. If the signaling swapped the SDPs to sit in the middle,
  the fingerprints seen on each side would be different and the proofs wouldn't match.
- The token and the Mac's id are kept in
  `~/Library/Application Support/mini-office/data/remote.json`. **Generate new code** swaps the
  token and drops whoever was connected right away.
- It depends on the free PeerJS servers for both ends to find each other (and on the relay when the
  network blocks a direct connection). If they go down, the phone doesn't connect until they are
  back.

Limits: the page only gets alerts while it is open (no push notification with the phone locked) and
needs the Mini Office window open on the Mac to start an agent that is out.

## Current task

In `⋯` → **Current task…** you put a tag on the agent with a text and, optionally, a link (e.g. the
Linear card or the PR). The tag shows on the list card and on the away screen, and clicking it opens
the link in the browser. If you paste only the link in the task field, the text is suggested from
it. The tag is saved with the agent and doesn't restart the session.

## Me

You also have an avatar, in the side list footer. Clicking it opens the name and look editor. The
first time, the name is the first name of your macOS account and the look is random. The data lives
in `data/app.json` and applies to every office.

## Task board

Each office has its own board, opened by the columns icon on its header (shows on hover). The
columns are **To do**, one per agent in the folder and **Done**. Type in the **To do** box and press
`Enter` to create a task, drag to change column or position, double click to edit. `Esc` or clicking
an agent closes the board.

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
long as it has a pending task (any card outside **Done**) or project notes. In place of the agents it
shows **Pending Tasks**, **Notes** or **Pending Tasks and Notes**: with tasks, clicking opens the
board; with only notes, it opens the notes. When nothing is left, it leaves the list when you close
the board or the notes. Done cards stay saved and show up again if an agent joins that folder. The
board is saved in the office's `board.json`, and follows the folder if it is renamed.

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

The schedule lives in the card itself, in `board.json`.

## Where the data lives

Everything the app writes is in a single folder, `~/Library/Application Support/mini-office/data/`
(on Windows, `%APPDATA%\mini-office\data\`; on Linux, `~/.config/mini-office/data/`), in JSON and
Markdown you can open in any editor:

```
data/
  settings.json               settings
  app.json                    your profile and the order of agents and offices
  agents/<id>.json            one agent
  offices/<hash>/office.json  office name, description and notes
  offices/<hash>/board.json   board cards
  task-details/<cardId>.md    long text of each task, as plain text
  ui.json                     panel: timeline, hours worked, widths, open tab
  usage.json                  account usage
  remote.json                 phone access token
  artifacts/<agentId>/        pages the agents generate
  uploads/<agentId>/          files sent from the phone
  personas/<agentId>.md       "Other CLI" persona
  skills/<name>/SKILL.md      skill library
  agent-skills/<agentId>/     local plugin with the agent's skills (rebuilt at every start)
  worktrees/                  agent worktrees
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

## Notes

Each office has a list of notes, in the **Notes** tab of the office panel. Each note shows the avatar
of who wrote it (you or an employee); the first line becomes the title. **+ New note** creates a note
of yours, and a new note left empty disappears. The dots above the list filter by author. `⋯` →
**Notes…** on the employee's card opens the list already filtered to their notes. It saves on its
own while you type.

Notes live in the office's `office.json`, follow the folder if it is renamed and stay there if the
author is fired. The old notes (one text per project and one per agent) become list notes on first
launch, with the right author.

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
  sends it. The task starts right away and becomes a card in their column on the board ("from <who
  asked>"). When they finish, whoever asked gets their final reply as a new request, starting with
  `[Mini Office reply]`. The reply waits for the asker to be free (no request in progress, no open
  question for you, no draft of yours in the field). With `reply: false`, nothing comes back. If the
  coworker leaves the office before finishing, the asker is told.
- `add_task`: creates a card in the To-do column of the agent's office board, with a title and
  optional Markdown details, without starting the task. Returns the card id;
- `list_tasks`: lists the cards and columns of the office board, with id, title, column, details and
  dates;
- `update_task`: changes a card's title and/or details;
- `move_task`: moves a card to To-do, Done, the human's column or an agent's column. Moving to an
  agent's column doesn't start the task;
- `delete_task`: deletes a card and its details;
- `read_notes` / `edit_notes`: read and write the office notes (or another office's, by folder).
  Without `note_id`, `edit_notes` creates a new note with the agent as author; with `note_id` it
  replaces the whole text, appends to the end or deletes (empty text). In Settings → Agents you pick
  whether the agent edits only the notes it wrote, all notes in its office or the ones in any office.
- `set_current_task`: sets the current task (short text + optional link) shown below an agent's
  name. Without `agent_id` it is the agent's own; with the id, a coworker's. Empty text and link
  clear it.

In **Settings → Agents** you pick whether each agent sees every agent or only the ones in the same
folder, and which notes it can read and edit: only its own; its own and the project's (default); also
the other project agents' notes; or also the ones from other projects and their agents. Agents that
were already running when these tools came in need to restart to get them.

To avoid a chain, an agent whose last request came from another agent can't pass the task along.
The delivery is also refused, and the sender is told, when the coworker is stuck on an approval or a
question for you, because the task's Enter would answer it.

## Run

```sh
npm install
npm start
```

To build the `.app` and install it in `/Applications` (closes the open app, swaps in the new one and
reopens it), in a separate Terminal window:

```sh
./build.sh              # dev build
./build-production.sh   # protected build
```

The dev build doesn't protect the code and writes a `dev.json` into the app with the repo's
`src/remote/ui` folder. The app reads the phone UI from there, so changing its `app.js` or
`styles.css` only needs a page reload on the phone, no build. The production build doesn't have that
file and only reads the UI bundled in the app.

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
- **Obfuscation**: renderer, preloads and the phone window are obfuscated (`javascript-obfuscator`).
  The phone UI (`src/remote/ui/app.js`) is obfuscated in the app, and so is the loader on GitHub
  Pages (`npm run build:site`).
- **Electron Fuses**: doesn't run as Node (`ELECTRON_RUN_AS_NODE`), ignores `NODE_OPTIONS` and
  `--inspect`, only loads the app from `app.asar` and checks its digest on launch. If someone changes
  a byte of `app.asar`, the app doesn't open (`ASAR Integrity Violation`), even after re-signing.
- **Ad-hoc signature** (no Developer ID for now). Anyone downloading through the browser has to
  allow it in System Settings → Privacy & Security → **Open Anyway** the first time.

At the end, the script opens the packaged app in a temporary profile (`MINI_OFFICE_SMOKE=<folder>`),
checks that the window and the hidden phone window loaded without errors and fails the build if not.

None of this makes the code impossible to read, only expensive. The real protection is the license.

## Usage

- `+` or `⌘T`: new agent (name, job title, folder and instructions)
- `⋯` on the agent: Edit, End shift (ends the Claude session and keeps the agent in the list) and
  Fire (removes the agent from the list)
- Double click: starts a new session if the agent is out of the office; if it is already working,
  edits the agent
- `⌘,`: settings
- `⌘K` or `Ctrl+K`: search for an agent; `⌘[` / `⌘]`: back and forward between agents
- An off-duty agent shows "is not in the office", the **Start working** button (new conversation)
  and the **Continue the last session** link; Claude only starts when you click one of them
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

## Settings

The ⚙︎ at the top of the list (or `⌘,`) opens the app settings:

- **Agents**: the Claude and Codex commands, the tool, the suggested folder for new agents and the
  model/effort preselected in the new agent form.
- **Terminal**: font, size, scrollback lines and blinking cursor. Changes right away in every open
  terminal.
- **General**: language and **Keep the Mac awake** while there are recurring or triggered tasks in an
  agent's column (only prevents idle sleep; closing the lid still puts it to sleep).
- **Git**: whether new agents start on a separate branch, the worktrees folder (applies to new
  copies), the branch prefix (`mini-office/` by default; applies to new branches), opening PRs as
  drafts, and whether the app takes a checkpoint on every request and how many it keeps per agent.
- **Mobile**: turns on phone access and shows the QR code.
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
- `src/i18n.js` and `src/locales/*.json`: app languages
- `scripts/check-i18n.js`: checks that all languages have the same keys
- `src/mcp.js`: minimal MCP server for the team tools
- `src/remote.js`, `src/remote-ui.js` and `src/remote/`: server, loader (`src/remote/`) and UI (`src/remote/ui`) for phone access
- `src/tokens.js`, `src/checkpoints.js`, `src/triggers.js`, `src/search.js`: usage, checkpoints, GitHub triggers and history search
- `src/runs.js`: tracked runs (card status and the `send_task` reply)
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
