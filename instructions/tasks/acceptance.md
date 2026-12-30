---
description: Submit, verify, accept, reject, evidence, reopen, cancel, and ready-check workflow-v1 tasks.
---
Only leaf tasks execute. Their normal delivery path is `TODO -> DOING -> VERIFY -> DONE`.

Start work with `tspec task next --start --change <name> --json` and follow the reported role contract. When implementation and checks finish, record them with `tspec task submit <id> --change <name>`. Submission moves the leaf to `VERIFY`; `:DRIVER:` must be present.

A Core-bound independent recorder whose identity differs from the task `:DRIVER:` closes a passing leaf with:

`tspec task accept <id> --change <name>`

Acceptance appends a `CRITERIA_SHA256`-bound pass record in the same write and moves the leaf to `DONE`. A failing review uses:

`tspec task reject <id> --change <name> --reason "<why>"`

Rejection returns the leaf to `DOING` and appends a fail record that invalidates older pass records.

Record standalone evidence with:

`tspec task evidence <id> --change <name> --result pass|fail|partial|blocked --body "<text>"`

Use `tspec task reopen <id> --change <name> --reason "<why>"` to return a completed leaf to `TODO` for rework while preserving history; add `--continue` when prerequisites remain satisfied and the leaf should return directly to `DOING`. Use `tspec task cancel <id> --change <name> --reason "<why>"` to close an unfinished leaf without claiming delivery. Aborting ends an executing leaf without delivery.

Do not mark a task `DONE` by hand. A leaf reaches `DONE` through independent acceptance with a recorder distinct from its `:DRIVER:`; `torcho-core` enforces that boundary. Do not submit a task whose prerequisites remain unfinished or that needs splitting.

Inspect Criteria and Evidence directly with `tspec task list <id> --change <name> --sections criteria,evidences`, then expand entries with `tspec task show <id> --change <name> --criterion <slug,...>` or `--evidence <slug,...>`.

Before handoff or archive, run `tspec task ready --change <name>` and confirm every task passes.

Next: tspec instruction apply --content
