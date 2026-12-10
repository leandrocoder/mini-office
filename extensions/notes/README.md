# Notes

A list of notes per office. Each note has an owner: you or an agent.

## The screen

- The offices are on the side bar, with how many notes each has.
- **+ New note** creates a note of yours. The first line is the title.
- A note opens rendered: headings, tables, lists, task lists, code, quotes and links. Links open in
  the browser.
- **Edit** (or a double click on the note) shows the Markdown in the editor; **View** or Esc goes
  back. A new, empty note opens in the editor.
- It saves by itself while you type. A new note left empty goes away.
- The round buttons above the list filter by author.
- **Owner** changes who the note belongs to.

## For the agents

Every agent gets two tools in the Mini Office MCP server:

- `read_notes`: reads the notes of its office, or of another office by folder.
- `edit_notes`: creates a note, or changes one (replace, append, or empty text to delete).

At the bottom of the side bar you pick what they can touch: only the notes they wrote, all notes of
their office, or also the notes of other offices. They only touch notes of others when you ask.

## Elsewhere in the app

- The office panel shows the latest notes.
- The agent's `⋯` menu has **Notes…**, with only that agent's notes.
- The palette (⌘P): **Notes: office**.
- An office with notes stays in the side list even without agents.
- The phone has a Notes tab.

Turning this extension off takes all of this out of the app. The notes stay in
`data/extension-data/notes/` and are back when you turn it on.
