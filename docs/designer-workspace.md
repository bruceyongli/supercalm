# Designer sessions

Open a Designer session in an existing project. Story, the message composer, draft storage and file cards use the common session UI. Canvas is the design workspace. The composer settings show which engine will process the next request. The author on each earlier version describes the engine that created it.

## Engine choices

- Hermes with Spark uses the configured helper model. Hermes with Astra 6.3 uses the existing authenticated Codex proxy. Select Astra explicitly to send the brief, previous design, feedback and preview images through that provider.
- Both Hermes options use an isolated Hermes ACP process per turn. The reviewed community skill is [claude-design](https://github.com/NousResearch/hermes-agent/tree/main/skills/creative/claude-design) from the Hermes distribution. SuperCalm supplies the workflow around it. The hosted Anthropic product is separate.
- Spark direct provides one generation pass. The browser feedback loop is specific to the two Hermes entries. A failed request never switches providers automatically.

The controller looks for Hermes on the configured tool path, the reviewed skill in the Hermes checkout and Google Chrome in Applications. Set `AIOS_CHROME` to the absolute path of the Chrome executable for a nonstandard install. The skill is checked against reviewed file digests in `src/studio_hermes.js`. Compare any upstream changes before updating the list. Existing Hermes user settings, tools, memory, MCP servers and project files are outside the design turn.

## From request to handoff

1. Describe the intended activity, content and target widths. A reference image is optional. Reattach it when a later revision needs the same visual reference.
2. The host validates the returned sections and button targets. It renders the same sanitized HTML as Canvas in an isolated Chrome profile. It checks 1280, 720 and 390 pixel widths, including reachability, return paths, button centers, clipping and selected solid-color contrast ratios. A single contact sheet and the measurements go back to the same engine for revision.
3. Try the draft while refinement runs. Use the version selector to see a pending revision. Pending drafts are read-only. The controller stores the chosen version and check results, excluding screenshot data. The version with fewer measured problems wins, with the revision preferred on ties. Review shows if only the first pass completed.
4. Use Edit to select an element, change its content, presentation or destination, or add the selection to your message. Save changes as a new version before requesting further work. Manual edits start unapproved and do not inherit the previous browser check results. Compare uses matching screen names when available. On a narrow canvas, switch between the two versions in place.
5. Inspect the actual content, visual hierarchy, behavior, long pages and accessibility. Browser checks cover a subset of possible defects. The prototype supports two to six screens, basic form controls, disclosures and declarative navigation. It runs without model-authored JavaScript, external assets or a back end.
6. Approve a specific version in Review. Hand off opens a separate coding session launch dialog for that approved version. Workflow approvals remain separate.

Only versioned designs can be handed off. A restart marks an unfinished job interrupted and leaves previously saved versions intact. A draft can be retried explicitly in Story.
