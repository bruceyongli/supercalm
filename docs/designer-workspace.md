# Agents and the Canvas workspace

## Start a session

In **New session**, choose a device, project, agent, model, autonomy and effort. Enter the task and launch. Coding and Design group the available agents. Every agent uses the standard session controls, project checkout and message composer.

Hermes claude-design, OpenDesign and Impeccable each supply reviewed design instructions to the Codex CLI. They have the same model catalog and permissions as Codex. The profile asks the agent to inspect the actual project before redesigning an existing flow. The usual project context and wiki settings apply.

**Add agent** can search by role and add multiple agents. It checks the CLI on the selected device and verifies each profile. You can change the default model and effort there. Remove takes an agent out of New session and keeps the CLI, its settings and all existing work. Use Add agent to restore it.

## Compare approaches

Open **Agent Studio → Parallel runs**, select a project and device, and choose at least two agents. Select the same model and effort in each row for a controlled comparison. Each session gets its own Git branch from the same commit. Codex and Claude Code use Ask during a parallel run. Pi requires explicit permission for Full access. Changes stay on their branches until you choose how to integrate them.

## Use Canvas

For the three design profiles, the workspace tabs are Story, Canvas and Split. **Workspace tools → Background terminal** opens the live terminal. Use the normal message box for instructions, attachments and screenshot comparisons. The three-dot menu acts on the session.

The Canvas viewer imports the session owner's `$AIOS_SESSION_ARTIFACTS/canvas.html` when you open the workspace and as the agent works. Each changed prototype becomes a version. Only the viewer's own interaction code runs in the sandbox. Select a version to edit, compare, play, download or review it. **Approve** applies to the selected version. A handoff still requires a separate launch.

**Agent Studio → Workflows → Saved canvases** lists saved work in the selected project. Existing links to older canvases open the same editor with their version history and approvals. **Continue in New session** prepares a draft using the displayed prototype. Check the project, agent and permissions before launching. Opening a link alone starts no process.

## Implementation

The session stores the runtime in `tool` and the profile ID in `agent_profile`. A separate snapshot of the verified instructions travels with device launches and moves. The worker checks its identity and content before use. Public session data contains the profile ID and label. The source stays out of the operator's task, title and message history.

The prototype file contains CSS in a style block, two to six sibling sections with unique `data-screen` names, and acceptance criteria in a checks block. Buttons use `data-go` to point to screens. Canvas rebuilds the supported elements in an inert document before rendering. The artifact reader uses a fixed session path and rejects links, non-regular files and oversized data.
