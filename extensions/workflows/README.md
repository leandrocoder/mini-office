# Workflows

Save terminal commands and requests to agents as steps, and run them with one click.

## What it adds

- **Its own screen**: the icon on the activity bar opens it. The side bar lists the offices; pick one
  to see its workflows, create one with **+ New workflow**, and run it with **Run**.
- **Agent page**: the **Workflows** button next to the agent's name opens a menu with the workflows
  of their office. Click one to run it as that agent.
- **Palette**: `⌘P` has **Run workflow: name** for every workflow.

## Steps

A workflow is a list of steps that run in order. If one fails, the rest is skipped.

- **Terminal**: a command that runs in the office folder with your login shell. It fails when the
  exit code is not 0, and stops after 30 minutes.
- **Agent**: a request to an employee of the office. It arrives as a request from you and the step
  waits until the agent finishes.

The output of a step goes on to the next one: `{{output}}` in an agent request, or the
`MINI_OFFICE_OUTPUT` variable in a command.

```
npm test
Agent: Fix the failing tests: {{output}}
npm test
```

## Who runs it

Each workflow has a **Runs as** agent:

- **Current agent** (default): the agent you run it from. On the agent page it is that agent; from
  the screen or the palette it is the agent whose conversation is open.
- **A fixed employee**: always the same agent.

Agent steps use the workflow's agent unless they pick another one. The avatars of the agents show
next to each workflow.

## Stop

**Stop** kills the running command and everything it started. On an agent step it only stops
waiting; the agent keeps working.
