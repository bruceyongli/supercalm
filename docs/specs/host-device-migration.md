# Host Device Migration

Open **Projects → project settings → Host Device Migration**, immediately after **Acceptance**.
The same panel opens from the session sidebar. Use the controller's local browser or private
operator Tailscale URL. The inspection button is read-only. The project form's **Save changes**
has no effect on migration.

| Goal | Where to start |
| --- | --- |
| Pair another Mac | Settings → Execution devices |
| Choose a browser preference for future sessions | Directory → Run on |
| Launch new work from a prepared local repository while retaining old sessions | [Register a launch home](execution-devices.md#a-device-local-home-for-new-sessions) |
| Move stopped controller sessions or verify an existing host | Host Device Migration |
| Change production authority, retire originals or relocate a separate application store | Use that project's reviewed procedures and independent evidence |

## 1. Plan the working set

Use the project ID. Similar names, merged navigation and parent projects can describe separate
repositories. The panel lists merged project links and desktop chats grouped in the sidebar
outside this move. Follow each project link to check its own inventory. Desktop chats stay on
the Mac that owns them. Include every session with this project ID, including parked, exited and nested
helpers. Investigate children registered to other projects independently. A worker-owned source
needs a separate device-to-device handoff. The panel never exports a controller shadow as live data.

Before committing disk space, write down the source, destination, expected contents, verification
method and recovery owner for each group.

| Group | Device move | Additional checks for the operator |
| --- | --- | --- |
| Conversations | Exact Codex or Claude identity, messages, related session state, logs and uploads | Open the original Story and resume a previously waiting conversation on its original ID when safe. Keep stopped work stopped. |
| Git | Worktree, staged and unstaged edits, untracked files, source Git objects and registered archives | Compare refs, index, dirty bytes, nested repositories, local alternatives and isolation between agents. Confirm upstream fetch with device-local credentials. |
| Reports | Session artifacts and registered artifact archives under the transfer policy | Open an old absolute link, a relative asset, a helper's shared deliverable, a media range request and a new download. Keep cross-project access denied. |
| Application state | Arrange separately | Find owner data outside the checkout, external imports, settings, recordings, models and caches. Use a consistent SQLite backup including committed WAL data. Compare business rows, journal prefixes and changes since the snapshot. |
| Runtime | Arrange separately | Check real shell paths, CLI authentication, pinned SDKs, offline dependencies, model route, application services and login supervision. Rebuild and install in isolation. |
| Release and recovery | Existing contract retained | Keep the previous installation, original source and release lease accessible. Rehearse rollback privately. Record who can publish and which host still serves production. |

Check physical free space on both ends. Include packaged bytes, simultaneous unpacked data,
working files, temporary Git objects and build peak. The receiver protects **10 GiB** during import.
A green space check only proves the floor. Apply project-specific margins too. Shared filesystem
blocks make logical file totals unreliable as a forecast of reclaimed space. Keep a verified backup
and test a selective restore before any later cleanup.

## 2. Check and move

1. Choose the paired destination. **Run checks** reads current inventory, destination disk, installed
   Codex/Claude versions and session identities. For local candidates it checks source or registered
   workspace availability and native history. Open flagged sessions directly from the inventory.
   An offline worker, conflicting owner, missing native history or running source blocks the batch.
   A waiting source is live. Coordinate a safe stop separately. A live session already on the
   destination can be inspected without interrupting it.
2. Review the peak estimate and backups. Optional dependency rebuilding leaves eligible generated
   outputs at source. See the [copy policy](execution-devices.md#paused-session-handoff) for exclusions.
   History-only preservation, reduced media copies and custom cold paths require separate review
   through the lower-level workflow. The panel never silently downgrades a conversation.
3. **Move** runs one session at a time on the controller. Closing the browser does not cancel a
   transfer. Reopen to see the current phase. **Pause after current** prevents dispatch of the next
   session. Each import still checks the terminal, open writers, storage lease, Git evidence,
   archive boundaries and transfer receipts. These checks can reject a move after initial inspection.
4. Each successful handoff moves its individual owner and leaves the session stopped. The project
   default stays unchanged. Avoid launching new sessions or editing project configuration during
   the batch. Changes to membership or pending session revisions require another check.

## 3. Verify and switch new launches

Run checks again. The controller compares the worker's project, full session membership,
parent identities, worktree registrations, Git markers, any registered launch repository HEAD, history mode and Codex/Claude transcript
identities. Inspect history-only counts separately. An identity check cannot prove login or the
correct behavior of an application. Exercise a representative task and verify the four handoff
items. For an inapplicable item, record the exception. Enter a short evidence reference without
credentials, tokens or personal information.

**Use … for new sessions** records the review and selects the project owner together. A project
already on that device offers **Save review**. The latest review is bound to that device and
inventory. A new or reassigned session requires a fresh review. Review records live on the
controller and carry no production acceptance credit. Existing release scripts, source path,
branch and permissions remain unchanged. Verify a subsequent real launch uses the intended
local repository. Check the displayed launch host independently if a launch home was registered.

## Recovery

| Observation | Safe response |
| --- | --- |
| Network drop, low space or interrupted copy | Reconnect, recheck free space and inspect the exact operation. Failed moves retry the same ID and copy policy. Do not clear the import directory. |
| Controller restart | The durable in-flight operation reconciles when its device returns. Recheck and explicitly continue the unstarted remainder. A fresh batch skips sessions already on the target. |
| Activation pending | Ownership is committed. Recover activation on the same worker. Never start the source copy. |
| Some sessions moved | Treat each owner independently. Keep both copies and the original project default until verified. Pause after the current transfer before troubleshooting. |
| Broken worktree, missing data or stale Live view | Check the executing device, local Git dependencies, storage aliases, external store and actual worker turn. An HTTP success, preview shell or heartbeat alone cannot prove progress. |
| New device unusable | Preserve new writes and stop further moves. Restore into isolation, reconcile changes and plan an explicit reverse handoff. Changing a launch preference cannot reverse session ownership. |

## Interfaces

The controller serves `GET /api/project/:id/host-migration` with optional `device` and
`inspect=1`. The worker inventory is private to the paired transport. The panel submits
`move`, `pause` and `verify` to the same controller path with the browser operator check.
Move and verify repeat inspection and compare the reviewed inventory token. Follow individual
receipts via `GET /api/session/:id/move`. No endpoint accepts user-supplied shell commands or
filesystem roots for this workflow.

See [the Morph migration retrospective](morph-migration.md) for the difference between session
handoff, working application recovery and production acceptance.
