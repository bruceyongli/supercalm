# Morph migration retrospective

The first move preserved all 53 conversations. It took a second inventory and a private
installation rehearsal to recover the whole development environment. The central mistake was
using session counts as a proxy for application readiness. The
[host migration workflow](host-device-migration.md) now separates device checks, application
evidence and the decision to place future work on the destination.

## Timeline and lessons

| Stage | What surfaced | What worked |
| --- | --- | --- |
| Plan | Two similarly named projects, a controller, execution workers and a separate cold archive made the scope ambiguous. Pairing and launch placement could both look like a move. | Inventory by exact project ID, native ID and parent. Write down which host owns new launches, live work, historical storage and production. |
| Transfer | A shared working folder could mix edits and make an unrelated session appear to hold a release slot. Some work lived in nested trees or independent checkouts. | Preserve the original Git objects and index. Isolate 52 formerly shared checkouts, preserve the independent commit and 19 changes, then inspect the 16 extra worktrees separately. |
| Conversation verification | Three roots alone would have missed 50 helpers. A working terminal cannot establish correct history. | Match 36 Codex and 17 Claude identities and 12,784 messages. Open each Story. Resume only the seven formerly waiting sessions, leaving 46 stopped. |
| Storage | The expanded historical set was roughly 211 GB. Full extraction exceeded free space. Shared blocks made deleted logical bytes a poor estimate of capacity. | Keep a deduplicated archive, index, restore tool and sample hash. Verify selected working inputs independently. Preserve active jobs and cold originals. Check peak use at each phase. |
| Files and network | Reports used old absolute roots and relative media. Some downloads depended on the archive or a helper. A relay and an unavailable mount obscured the actual failure. | Verify the registered path chain, owner and sharing evidence. Test downloads, rendered HTML, media ranges and a private interactive service. Check the network route, Git identity and archive access separately. |
| Owner state | A repository plus reports omitted the application store, external inputs, map history, Python rollback installation and adjacent repositories. | Back up committed database state. Rebind local repositories and caches, verify business data and append-only history, and compare receipts again after startup. |
| Build and access | A reachable worker lacked upstream authorization. Scripts assumed the prior home, a particular session, SDK and lock location. | Use a device-local restricted key, confirm the trusted host and upstream read, restore pinned runtimes and run a locked offline build. Keep the original release contract and a single heavy-job slot. |
| Live behavior | Old controller transcripts, idle helper heartbeats and preview servers gave conflicting activity signals. Recording into the old journal risked changing historical evidence. | Query the executing device's native turn, compare fresh events, start a separate writer and verify the old reader can see new events. Treat stale connectivity as unknown. |
| Installed rehearsal | An early private run passed 36 of 49 checks. Three Live freshness checks, eight Compare expectations and two shutdown checks failed. | Keep the failed receipts intact. Correct interpreter discovery, observation and lifecycle independently. Rerun against separately verified inputs. A bundle hash cannot confer release credit. |
| Handoff | Long-context retries and two service shells looked like migration failures. An offline package test also assumed the wrong filename and object prototype. | Separate runtime health from active assignments. Verify a real lead-to-helper exchange, installed file contents, CLI behavior and a fresh report. Keep product and distribution blockers visible. |

## Evidence boundaries

The later application transfer covered **303,211 files**, **59 SQLite integrity checks**, nine
registered projects and 26 saved map revisions. All 120 original journal prefixes survived.
Fifty Git cache references were rebound locally. A separate set of six saved-map registrations
still needs its source repositories for new Git-history analysis. Historical, supplemental and
application inventories overlap and must be reported independently.

The integrated internal build subsequently passed 65 source and assembly tests, 31 installed
tests and verification of 850 installed files. Those checks cover a different candidate and
scope from the failed 49-check rehearsal. Production remained with the original authority.
The handoff did not establish a clean distribution dataset, a working replacement viewer,
a full lifecycle pass or a production switch. Keep the release decision separate from the
development host decision.
