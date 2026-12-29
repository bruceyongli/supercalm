# Adding agents and starting a design session

Open **New session → Add agent** or **Agent Studio → Capabilities → Add agent**. Choose **Coding** or **Design**, or describe the role in the search field. Find agents suggests a selection that you can change before pressing Add. You can add several agents from one role at once. The launcher preserves your draft.

Designer is a role. A new installation starts with no designers selected. Each added designer gets a named launcher button and opens Canvas in an existing project. Story, messages, drafts and file cards use the shared session UI. Coding agents open a terminal workspace on the selected execution device.

**Capabilities** lists Coding and Design agents in the same expandable rows. Each row shows availability, version, launch default, effort and a New session button. Expand it for the model catalog, supported effort levels, flags, skills and workspace. The version is the CLI version for a terminal agent or the profile version for a canvas agent.

**New session** uses the same Model, Autonomy, Effort, Task and Launch controls for both groups. Device and access settings reflect the agent's runtime. Canvas runs on the controller with **Canvas only** access. Pi requires explicit approval for Full access. In **Add agent**, ready agents with a configurable model or reasoning level can save defaults for future launches. Reset a coding agent to follow its automatic defaults again. These choices leave CLI configuration and current sessions unchanged.

## Selecting a designer

- [Hermes claude-design](https://github.com/NousResearch/hermes-agent/tree/main/skills/creative/claude-design) uses the community skill from the Hermes distribution. Older versions without recorded skill metadata retain their Hermes label.
- [OpenDesign](https://github.com/nexu-io/open-design/tree/ed27ee546ea8a3a99e8842dbf118c4ecce8073e1/plugins/_official) uses the OD Next prototype guidance, orchestration and selected planning instructions.
- [Impeccable](https://github.com/pbakaus/impeccable/tree/4216d6b1d942f86182a098b63badabaff4019138/.hermes/skills/impeccable) uses the Hermes instructions and six references for new work, refinement and polish.

All three profiles run on the controller in isolated Hermes ACP processes with SuperCalm's output contract and browser feedback loop. The integration reads verified instructions only. It does not launch the OpenDesign desktop app, run external hooks, or manage a user's Hermes skills, memory or MCP configuration.

Existing Astra 6.3 sessions retain medium effort unless changed. Spark is the initial default for new profiles. The picker groups available image-capable chat models by provider and shows effort only when supported. The selected provider receives the brief, included context, earlier prototype, feedback and images. A failed request never switches providers. Spark direct remains a single generation pass.

Open **Project context** to preview the background or exclude it. By default each designer gets the project name and the same bounded context document as coding agents when project injection and the document are enabled. The SuperCalm checkout also supplies a description of the product, including New session, the connected agents and the destinations for coding and design. This comes from a maintained product description and the current agent list. Designers have no direct file access or access to other conversations.

Use **Additional context** for the current workflow, audience and constraints. Up to 4,000 characters of notes stay with this canvas, separate from the brief and title. A blank canvas retains its launch choices. The message box shows the selected model. Open **Run settings** or use `/model` and `/effort` for model and reasoning choices. Select the session title or the three-dot menu for **Session details**. Change the agent or project notes there, or use `/engine` and `/context`. Unsent changes stay in the tab. The server saves the choices on submission and uses them during generation, repair, browser refinement and review.

To compare alternatives, select a designer, check **Ask all designers** and enter one brief. Each gets a separate session in the same project with the same model, effort and notes. The controller processes them one at a time. The selected designer opens first. Sidebar titles show the task. Hover for the agent name or open session details. If a launch response is lost, retry the same request in the open dialog to reuse its IDs. The **Agent** field in Session details lets another designer take the next revision. Earlier versions retain their authors.

Remove a designer from Add agent to hide it from the launcher and future runs. Saved designs, approvals and the shared runtime stay in place. Re-add it to resume work with the same profile or choose another designer explicitly.

## Running one task with multiple agents

In **Agent Studio → Parallel runs**, choose at least two agents under **Coding**, **Design**, or both. Each group has a Select all button. The initial selection is empty. Unavailable agents remain visible with a reason. Use **Add agent** to connect a designer or install a supported CLI without losing the task.

Select an agent to see its model and effort choices. To compare designers with identical settings, check **Use the same model and effort**. This copies the first selected row's choices to the other designers and keeps subsequent edits in sync. Clear it to choose separately.

Designers share one brief of up to 3,000 characters and the same design context. In mixed runs, additional design notes go only to designers. Each gets an independent Canvas session. The controller queues the designs and generates them one at a time. A design-only run needs a project and works without an online coding device or a Git commit.

Coding agents start on separate branches from the same commit on the selected device. Codex and Claude Code use Ask. Pi needs explicit full-tool consent. Antigravity does not support this launch mode. In a mixed run the coding agents and designers receive the same task and work independently. To implement a specific design, open its canvas, approve a version and use Hand off.

Use **Recent runs** to open each canvas or coding session. If a launch response is lost, retry the same request to check the original sessions. Only runs consisting entirely of coding sessions can be imported as branch steps in Workflows.

## Setup and maintenance

Find and Add ask the Spark helper to match catalog entries and plan supported operations. The helper receives the search text or selected catalog entries. It receives no project files or CLI login data. The server validates the plan against the exact selection and known operations. If the helper is unavailable or its plan fails validation, the dialog reports use of the built-in catalog. Only Add can provision tools. No model-generated commands are executed.

- The controller checks Google Chrome and Hermes ACP. Set `AIOS_CHROME` to the absolute executable path for a nonstandard Chrome installation. A missing Hermes runtime can be provisioned with `uv` and Python 3.12 in the controller's private data directory. This requires operator authorization and access to package registries. Existing installations must pass the ACP check.
- SuperCalm loads a reviewed local claude-design skill when available. Other files are fetched from GitHub when added and verified before storage and before use. Review upstream changes before updating the digests in `src/designer_profiles.js` or `src/studio_hermes.js`. Only identity and defaults appear in the launcher API.
- The coding setup catalog covers Codex, Claude Code and Pi. The selected device verifies an existing CLI or installs a pinned release into a private directory, checks it and rolls back a failed installation. Use the authorized controller browser or private Tailscale URL for device setup. Existing logins remain under each CLI's control. A provider may still require sign-in. Pi requires an explicit Full access choice at launch.
- New adapters need a catalog entry, a verified setup operation and a workspace that understands the agent's launch and resume behavior. The coding tool list also includes existing launchers without an automatic installer.

## From request to handoff

1. Describe the intended activity, content and target widths. A reference image is optional. Reattach it when a later revision needs the same visual reference.
2. The host validates the returned sections and button targets. It renders the same sanitized HTML as Canvas in an isolated Chrome profile. It checks 1280, 720 and 390 pixel widths, including reachability, return paths, button centers, clipping and selected solid-color contrast ratios. A single contact sheet and the measurements go back to the same engine for revision.
3. Try the draft while refinement runs. Use the version selector to see a pending revision. Pending drafts are read-only. The controller stores the chosen version and check results, excluding screenshot data. The version with fewer measured problems wins, with the revision preferred on ties. Review shows if only the first pass completed.
4. Use Edit to select an element, change its content, presentation or destination, or add the selection to your message. Save changes as a new version before requesting further work. Manual edits start unapproved and do not inherit the previous browser check results. Compare uses matching screen names when available. On a narrow canvas, switch between the two versions in place.
5. Inspect the actual content, visual hierarchy, behavior, long pages and accessibility. Browser checks cover a subset of possible defects. The prototype supports two to six screens, basic form controls, disclosures and declarative navigation. It runs without model-authored JavaScript, external assets or a back end.
6. Approve a specific version in Review. Hand off opens a separate coding session launch dialog for that approved version. Workflow approvals remain separate.

Only versioned designs can be handed off. A restart marks an unfinished job interrupted and leaves previously saved versions intact. A draft can be retried explicitly in Story.
