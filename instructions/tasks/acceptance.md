---
description: Submit, verify, accept, reject, evidence, reopen, cancel, and ready-check workflow-v1 tasks.
---
Only leaf tasks execute. Their delivery path is `TODO -> DOING -> VERIFY -> DONE`. `VERIFY` means pending independent acceptance; downstream dependencies remain blocked.

Start work with `tspec task next --start --change <name> --json` and follow the reported role contract. When implementation and checks finish, record them with `tspec task submit <id> --change <name>`. Submission moves the leaf to `VERIFY`; `:DRIVER:` must be present.

Independent reviewers check the implementation, matching Spec scenarios, and Criterion evidence. In the standalone CLI, an independent reviewer supplies a recorder ID different from the task `:DRIVER:`:

`tspec task accept <id> --change <name> --recorder <id>`

Acceptance appends a `CRITERIA_SHA256`-bound pass record in the same write and moves the leaf to `DONE`. A failing review uses:

`tspec task reject <id> --change <name> --criterion <slug> --reason "<why>" --recorder <id>`

Rejection returns the leaf to `DOING` and appends a fail record that invalidates older pass records. For a task with only a prose Criteria block, omit `--criterion`.

Record standalone evidence with:

`tspec task evidence <id> --change <name> --result pass|fail|partial|blocked --body "<text>"`

Use `tspec task reopen <id> --change <name> --reason "<why>"` to return a completed leaf to `TODO` for rework while preserving history; add `--continue` when prerequisites remain satisfied and the leaf should return directly to `DOING`. Use `tspec task cancel <id> --change <name> --reason "<why>"` to close an unfinished leaf without claiming delivery. Aborting ends an executing leaf without delivery.

Executors submit their own work and must never mark it `DONE` or call `accept` or `reject`. The standalone CLI checks the recorder ID against `:DRIVER:`. Runtime authentication and enforcement of reviewer independence belong to `torcho-core`.

Inspect Criteria and Evidence directly with `tspec task list <id> --change <name> --sections criteria,evidences`, then expand entries with `tspec task show <id> --change <name> --criterion <slug,...>` or `--evidence <slug,...>`.

Before handoff or archive, run `tspec task ready --change <name>` and confirm every task passes.

Next: tspec instruction apply --content
