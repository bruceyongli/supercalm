# Working on SuperCalm

Follow the repository's [run and deploy instructions](CLAUDE.md#run--deploy).
For SuperCalm itself, a requested fix or update includes testing, gated release and live
verification unless the operator asks to wait, review first or avoid deployment.
Follow-up fixes keep that authorization across versions. Do not ask for a separate
routine approval for each commit.

Work on your own isolated branch. Use the current session's release context and the
[controller submission procedure](docs/wiki/release-system.md#controller-submission)
from any execution device. The controller imports the verified commit and runs the
full checks on local storage. Diagnose ordinary failures, repair them and verify again.
Respect safety holds and disabled permissions. Never bypass a release check, change
the release policy, or run the controller's deployment script from an agent checkout.
