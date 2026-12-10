# Artifacts

The HTML pages of each office in one place:

- the pages the employees save in their artifacts folder;
- the HTML pages sent from the phone;
- the artifacts the Claude agents publish on claude.ai (found in their sessions).

## The screen

- The offices are on the side bar.
- The filter on top shows all, only the online ones or only the local ones.
- A click on a local page opens it right there. It reloads by itself when the file changes.
- A click on an online page opens it in the browser.
- `⇄` changes the agent or the office of an artifact. `📁` shows the file in its folder.

## For the agents

Every agent gets the `open_page` tool in the Mini Office MCP server. It opens a local HTML file
on this screen. If you are looking at that agent (or at its page), the screen opens by itself.

Each agent has an artifacts folder in the app's data (`data/artifacts/<agent id>`). The tool
tells the agent to save its pages there.

## Elsewhere in the app

- The office panel shows the latest artifacts.
- The palette (⌘P): **Artifacts: office**.
- The phone has an Artifacts tab, with "New artifact" to ask an agent for a page.

Turning this extension off takes all of this out of the app. The pages stay on the disk and the
index stays in `data/extension-data/artifacts/`.
