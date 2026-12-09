# Tasks

A task board per office. Columns: **To do**, you, one per agent of the office, **Done**.

## The board

- Type in the **To do** box and press `Enter` to add a task.
- Drag a card to change its column or position. Double click renames it, one click opens it.
- In an agent's column, **Start task** hands the card to that agent as a request from you. If the
  agent is out of the office, the app starts it first.
- The card follows the work: in line, working, waiting for you, finished, stopped.
- **Filter by agent** shows only the columns you pick.

## In the card

- **Details**: a long text in Markdown that goes to the agent with the title.
- **Repeat this task**: runs every x minutes, hours, days or weeks while the card is in an agent's
  column.
- **Run when...**: runs when something happens on GitHub (CI fails on your PR, a review is asked,
  an issue is assigned to you). Needs `gh` logged in.
- **Then to**: when the agent finishes, the card goes to the next agent with their last answer, up
  to 4 steps, or back to you.

## Settings (⚙ on the board)

- **Automatic queue**: whoever is in the office and free takes the next card of their column, top
  to bottom.
- **Jira issues as cards**: the issues of a filter show up on the board. Title and description come
  from Jira and are read-only; moving the card moves the issue.
- **Jira connection**: site, e-mail and API token. The token is encrypted by the system.

## For the agents

Every agent gets these tools in the Mini Office MCP server: `add_task`, `list_tasks`,
`update_task`, `move_task` and `delete_task`. A task one agent passes to another with `send_task`
shows up as a card in the other's column.

## Elsewhere in the app

- The office panel: open tasks, done today, a board summary and the points in Employee of the month.
- The palette (⌘P): **Board: office**.
- The search in the top bar finds cards.
- The phone shows the board.

Turning this extension off takes all of this out of the app. The data stays in
`data/extension-data/tasks/` and is back when you turn it on.
