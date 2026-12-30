# Portable session identity

## Long-term product objective

SuperCalm should let people keep one durable identity for a piece of work across changes of model, harness, profession and execution device. The session owns the project relationship, goal, decisions, Story, files, communication, managed children and workflow position. Each agent contributes a period of work with its own native conversation and capabilities. Future coding, design and professional adapters should share the composer and Story, adding task-specific surfaces such as a terminal or a canvas.

A successful handoff keeps collaborators, links and unfinished work reachable under the same session ID. Switching back should recover the exact earlier conversation and explain what happened in between. Session-level supervision, schedules, permissions and release authority must remain scoped to the same identity.

## Using a handoff

1. Open **Run settings → Agent** in a running Claude Code or Codex session.
2. Choose the other agent, or **Refresh context** to keep the current agent with a fresh conversation. Select a model and reasoning level. Supported Codex models also offer fast mode.
3. When returning to a previous agent, choose **Resume last chat** for its exact native conversation or **Fresh context** to start clean. Both receive a handoff. The original history remains in Story.
4. The default waits for the current turn. **Interrupt now** permits a single interruption after the replacement terminal is ready. Only submitting the form requests a change. Reopen the same menu to inspect or cancel a queued change.
5. Resolve open questions and terminal prompts first. Send or clear any terminal draft. A draft or attachment in the web composer stays in place. Once the agent is ready, send the next instruction as usual.

The handoff contains task status, recent decisions, blockers, child assignments, message excerpts and recent reports. It gives the agent a session-scoped search of stored messages. Historical goals and approvals are reference material. A switch sends no synthetic user message and does not start a completed goal. The new CLI needs its own working model credentials on the execution device.

## Ownership and recovery

The owning runtime accepts a request bound to the source pane, agent and generation. Settings, input, storage operations and launches share the existing session locks. Only an explicit request starts a transition. The replacement receives no task while the original is attached. The runtime verifies the checkout, native identities, permissions and empty input prompt before committing the replacement in SQLite. A launch failure leaves the original attached. Stop cancels a pending change.

On first use of a workspace, Codex may ask **Trust this folder?**. With Auto or Full autonomy, SuperCalm verifies the exact staged terminal, working directory, displayed folder and selected option before confirming once. Codex saves this trust decision even if a later check prevents the switch. With Ask autonomy, review the folder in Codex on the execution device before retrying. A handoff never answers a sign-in request, activates a paused goal or approves a plan.

The agent ledger retains the exact native file, its end cursor and the next launch contract. The original manifest stays on disk. Story pages cross these boundaries in order, including when a native file grows on a later return. Old questions remain historical. Claude uses an explicit session UUID. Fresh Codex binding requires a unique marker in developer instructions and a verified rollout. A missing binding never selects a same-directory conversation.

A durable queue distinguishes waiting, startup, retirement and failure. After a service restart, incomplete startup retires the staged pane. A committed change completes retirement of the previous pane. Inputs during startup wait for the result and use the normal delivery receipts. A disconnected sender should retry using the same client message ID.

## Scope

- SuperCalm-managed children keep their own processes and parent ID. A CLI's private subagents, background tasks, model memory, runtime timers and native goal scheduler belong to that CLI. Finish those tasks before switching.
- Resume a stopped session first. Parallel Studio runs and role-bound profiles retain their original harness. A new CLI may only write its transcript on its first message. Complete a turn before switching again if native history is still unverified.
- A change runs on the current owner, including paired execution devices. A subsequent host move is held until every native history, boundary and handoff can travel together. Copying only the latest thread would lose earlier work.
- The handoff uses bounded evidence. Check the workspace and consult earlier reports for details that fall outside the recent window.

## Regression coverage

Run `node test/agent_change_startup.test.js` for startup safeguards. With an installed Codex CLI and tmux, `node test/codex_input_native.mjs` verifies first-use trust and exact transcript binding in a disposable workspace with a loopback provider.

Run `node test/session_agents.test.js` for a private tmux rehearsal with fixture CLIs. Run `node test/workspace_flow_browser.test.js` for the shared composer, draft retention, pending changes and cancellation at desktop and mobile widths.
