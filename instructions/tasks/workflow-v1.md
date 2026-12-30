---
description: Configure decision, gate, revision-loop, and join nodes in workflow-v1.
---
The base task is `:KIND: task`. Optionally set `:KIND:` to `decision`, `gate`, or `join` and add the properties that the kind requires.

## Decision

A decision requires `:OPTIONS:` with finite semantic slugs. Bare letters such as `A`, `B`, or `C` and UUIDs are invalid option names. Optional `:REASON:` defaults to the title; optional `:RESUME_STATE:` defaults to the executing state. Each `:BRANCH_<slug>:` lists comma-separated downstream task UUIDs.

Reaching a decision sets the task to `WAITING` and writes a `format_version: 2` `pending` record to `decisions.yaml`. The record includes `node_id`, `title`, `blocker_source`, `decider: planner_or_coordinator`, `decider_status: auto_resolution_pending`, and the question from the direct body prose. `tspec task next` exposes the active summary in `pendingDecisions`.

Close the pending decision with an explicit outcome. Use `tspec decide <slug> --change <name> --reason <text>` for a decided outcome. For human escalation, record `decider_status: needs_you_active` with a `needs_you_id`, then replay the decision with `tspec decide --needs-you-id <id> --decider human --change <name> --reason <text>`.

## Gate

A gate requires `:CHECK:` for its automatic stage. Completion needs three passing evidence records distinguished by `:STAGE:`:

- `auto`: run by `tspec task gate check <selector> --change <name>`.
- `independent`: recorded with `tspec task evidence <selector> --change <name> --stage independent --recorder <id> --result pass`; the recorder differs from the guarded `:DEPENDS_ON:` leaf's `:DRIVER:`. When the guarded driver is absent, the stage uses manual verification.
- `manual`: recorded with `tspec task gate release <selector> --change <name> --reason "<why>"`.

## Revision loop

Tasks with `:REVISITS: <target-id>` create a loop to a target that is neither the task itself nor a descendant. Dependency-cycle reporting ignores this revision edge. Pair it with exactly one of `:MAX_ROUNDS: <n>` (positive integer) or `:UNTIL: <expression>`.

The CLI maintains `:ROUND:` on the target and keeps it read-only to authors. Advance the loop with `tspec task revise <selector> --change <name>`.

## Join

Incoming `:DEPENDS_ON:` edges form the branch set. `:JOIN_MODE:` accepts `all` (default) or `best_of_n`. In `best_of_n`, the first valid `DONE` branch unblocks the join and cancels remaining `TODO` or `DOING` branches with `join_best_of_n`. Join nodes act as wave barriers and stay out of their branches' wave.

Inspect consistency with `tspec task model --change <name> --json`.

Next: tspec instruction tasks.authoring --content
