# Release system — versioning, deploy, channels, and autonomous deploy

*How a change goes from a commit to the live service, how releases are versioned + notified, and the
plan to let agents deploy themselves safely. Companion to [`CLAUDE.md`](../../CLAUDE.md) (the deploy
rules) and [[design-decisions]].*

## TL;DR
- **One version, one source:** `package.json` `version`. **`bin/version` is the ONLY thing that edits
  it** (bump → commit `release: vX.Y.Z` → annotated tag). The server reads it once at boot
  (`config.js` `VERSION`) and serves it at `/api/version` · `/healthz` · `/api/state`.
- **Two release paths:** `bin/deploy` = every-release (routine, frequent); `bin/release` = **stable**
  (test-gated, GitHub Release, marks the channel). Both bump + push + restart; deploy is Git-only.
- **Release channels** let a user choose when the new-version toast nudges them: **Stable only**
  (default) · Every release · Off — so frequent auto-deploys don't spam the dashboard.
- **Push works headless** via the `GITHUB_PAT_AIOS` credential helper (§4); never report agent pushes as
  broken.
- 🟢 **Autonomous integrate-&-deploy** (agents ship their own branch, gated by a deterministic + AI check
  pipeline, with auto-rollback + a circuit breaker) is **BUILT (v0.3.152, off by default)** — see §6 + spec:
  [`docs/specs/autonomous-deploy-plan.md`](../specs/autonomous-deploy-plan.md).

---

## 1. The version is single-source ⛔
`package.json` `version` is the only place the version lives; **nothing else hardcodes it**
(`config.js` comment enforces this). `bin/version <patch|minor|major|X.Y.Z>`:
- `npm version --no-git-tag-version` rewrites `package.json` + `package-lock.json`,
- (when `COMMIT=1`) commits `release: vX.Y.Z` + annotates tag `vX.Y.Z`,
- prints the bare version on stdout.

`bin/deploy` calls it on **every** deploy, so deploying inherently increments + propagates the version
everywhere. **Never hand-edit the version.**

## 2. Two release paths

| | `bin/deploy` (every-release) | `bin/release` (stable) |
|---|---|---|
| **Purpose** | routine ship (the common path; the autonomous pipeline will use it) | a blessed, milestone release |
| **Gates** | clean tree · not a linked worktree · branch `main` · secret scan · ff-sync to origin | all of those **+ the full `npm test` suite** (`RELEASE_SKIP_TESTS=1` emergencies only) |
| **Version** | `bin/version <level>` (default patch) | `bin/version <level>` |
| **Push** | `git push origin main --follow-tags` (PAT helper, §4) | same |
| **GitHub Release** | no | **yes** (`generate_release_notes`) — what upstream `bin/update` checks poll |
| **Channel marker** | none → `every` | writes `data/release_channel.json` `{version, channel:"stable"}` → `stable` |
| **Restart** | on-host: `launchctl kickstart -k` locally; else ssh + ff-merge + restart | scoped local restart |
| **Evidence** | — | appends to `data/release-evidence.log` |

`bin/deploy` **refuses from a linked worktree / non-`main` / `AIOS_NO_DEPLOY=1`** (multi-agent safety),
detects it's on the deploy target (`pwd == realpath(~/aios)` + the launchd service) and restarts locally
rather than ssh-ing. Deploy from **one** machine — it fast-forwards to `origin/main` first.

## 3. Release channels + the new-version toast
Autonomous deploy makes releases frequent, so an undifferentiated reload toast would spam anyone watching.
Each release now carries a **channel**, and the toast filters by the user's preference.

- **Marking:** a release is `stable` only when `bin/release` blessed **that exact version** (it writes
  `data/release_channel.json`). `config.js` `RELEASE_CHANNEL` reads it at boot; routine `bin/deploy`
  every-releases leave it `every`. **Fail-safe:** any missing/mismatched/corrupt marker → `every`.
- **Surfaced:** `GET /api/version` → `{ version, channel }`.
- **The toast** (`web/version-badge.js`) records the version at page-load, polls `/api/version` (30s +
  on focus/visibility/online), and:
  - **Stable only** (default): reload nudge only when a **stable** release lands; routine auto-deploys
    are silently skipped (the loaded page keeps running against the newer backend — accepted skew).
  - **Every release**: nudge on any bump (the original behavior).
- **Off**: no reload nudge, no upstream nudge.
- **Post-upgrade orientation:** after a browser first loads a newer eligible build, a compact Settings
  pointer is shown once for that version and auto-dismisses after 8 seconds. It obeys the same channel
  preference, so the default stable-only mode does not surface it for routine `every` deploys. Closing
  it synchronously disables hit-testing and removes the node/click handler; a dismissed toast cannot
  intercept footer-composer controls.
- **Control:** Settings → Preferences → **Release notifications** (`localStorage aios_release_notify`,
  default `stable`).
- 🟡 **Producer swap (planned):** today "stable" = human `bin/release`. When the autonomous pipeline's
  deploy-ledger + health verification land, a **soaked-green** release (live N hours, no rollback) can be
  auto-promoted to `stable` by writing the same marker — API / settings / toast are unchanged, only the
  producer of the stable bit swaps. This is the right signal for an autonomous world (proven-in-prod, no
  human needed) — see [[design-decisions]].

## 4. Headless GitHub push (PAT) ⛔
`origin` = `https://github.com/bruceyongli/supercalm.git` (HTTPS). The osxkeychain helper needs a GUI/TTY,
so agent shells authenticate via a **repo-local credential helper** that reads `GITHUB_PAT_AIOS` from
`~/.dev.vars` at push time (token never in argv/output). `bin/deploy` **self-heals** the helper before
every push. **Plain `git push origin main --follow-tags` works from any headless agent shell — never
report it as broken.** SSH is NOT on GitHub (only gitlab, the retired pre-scrub lineage — do not push it).

## 5. Multi-session deploy safety
An isolated session edits its own checkout and branch. On the controller, isolated launches carry
`AIOS_NO_DEPLOY=1` to prevent direct use of SuperCalm’s canonical `bin/deploy`. The same protection
applies to hosts with the controller checkout, temporary projects and uncertain checkout ownership.
Verified project checkouts on dedicated execution devices use the live package guard without adding
that flag. Running processes retain their original environment. Both launch formats check the current
project policy at command time. Worktree isolation alone does not sandbox filesystem access.

Read `context.workflow` from `GET /api/session/:id/release-context` before reporting a release blocker.
The flag alone says nothing about the readiness of another project's release.

| Route | How to proceed |
|---|---|
| `self_integration` | Submit the verified SuperCalm commit through the integration pipeline. |
| `reviewed_package` | From the approved package directory, run `<release_runner.node> <release_runner.script> --check npm run SCRIPT` for a read-only check. The authorized command without `--check` rechecks the source and live grant under the project lock. |
| `repository` | No AIOS package automation is configured. Consult the project's own reviewed procedure and operator authorization. Identify any failed checks or missing inputs. |
| `manual` or `incomplete` | Respect the declared release source and restrictions. Automation cannot proceed with a disabled or incomplete grant. |

A successful check grants no future permission. An agent must never change the release contract or
clear an isolation flag to get past a refused command.

## 6. 🟢 Autonomous integrate-&-deploy (BUILT — v0.3.152, off by default)
**Any agent session ships its branch to `main` without a human doing the merge**, the human gate replaced
by a strict procedure + an adversarial check pipeline, with **auto-rollback** as the safety net. Built as a
**durable state machine** (survives the self-deploy restart via fencing + boot recovery), MVP-first —
*deterministic gates before AI reviewers, safe before smart*. Flow: `POST /api/session/:id/integrate` →
orchestrator (single-active) → **breaker** guard → **deterministic gate** (rebase-onto-main + tests +
secret-scan + protected-path sentinel) → optional **AI reviewer panel** → **publish** (detached exact-SHA
deploy) → the reborn server runs **sustained health** verify → `GREEN` (or **auto-rollback** → `ROLLED_BACK`,
or `HELD`). **Turn it on:** Projects view → *Autonomous deploy* (`autoPublish` flag) + per-project
*multi-session isolation*; optional *aiReviewers*. Modules: `src/{integrations,integrator,publisher,
deploy_breaker,deploy_orchestrator,deploy_reviewers,deploy_api}.js`. Full design + stages + the 7-step build
order (all ✅): **[`docs/specs/autonomous-deploy-plan.md`](../specs/autonomous-deploy-plan.md)**.

### Controller submission

For this project, a requested update or fix includes testing, gated publication and live verification
unless the operator asks to hold, review first or keep it private. Routine follow-up fixes have the
same scope. A release does not consume an approval. This policy applies to SuperCalm only.

Keep your existing session on its device. Verify and commit the intended changes on its own branch.
Use its local `AIOS_URL` for all four calls. The release context supplies the paths relative to that URL.

| Method and path | Result |
|---|---|
| GET `/api/session/:id/release-context` | Confirm `workflow.route` is `self_integration` and check `workflow.blocker`. |
| POST `workflow.check` | Check the registered branch, clean HEAD, controller and local scratch without queueing or importing. Compare `candidateSha` with your commit. |
| POST `workflow.submit` | Submit the clean session HEAD once. The controller verifies it again, imports missing Git objects and queues the full checks. Save `integration.id`. |
| GET `workflow.status?id=<integration-id>` | Read the controller's decision on either device. Without an ID, the response contains the latest entry for this session. |

The execution device never receives publishing privileges. Its paired connection carries the bound
session and project identity. The controller reads the current checkout on that device. A recovered
local clone can supply its commit directly. The controller keeps the Git index, branches, remote refs
and other sessions' working files intact. The integration worktree parent `_gate` stays on the
controller SSD. Its location is independent of session storage and the availability of network mounts.

If a connection drops after submission, look up the receipt before retrying. The controller retries
transient read failures and can recreate a missing local check directory. It never replays publication
on a timeout. When ordinary tests fail, diagnose and fix the failure, retest and submit the corrected
commit. Do not ask for another routine publish authorization. Respect disabled automation, safety
holds, protected files and the circuit breaker. Request a decision only when the specific action
needs human review. Check the deployed version and requested behavior after `GREEN`.

## Quick reference
- Deploy: `bin/deploy [patch|minor|major|X.Y.Z]` · Stable release: `bin/release [level]`
- Version now: `curl -sS http://127.0.0.1:8793/api/version` → `{version, channel}`
- Health: `curl -sS http://127.0.0.1:8793/healthz`
- Restart: `launchctl kickstart -k gui/$(id -u)/ai.aios.server`
