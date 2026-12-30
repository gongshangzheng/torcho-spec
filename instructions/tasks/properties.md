---
description: Reference every workflow-v1 task, dispatch, criterion, evidence, and loop property.
---
Place task properties in the task's `:PROPERTIES:` drawer. Use uppercase property names. Properties marked read-only are maintained by the CLI or an independent recorder; author them through the documented command.

| Property | Owner | Contract |
| --- | --- | --- |
| `:ID:` | Task | Unique stable UUID on every task heading. `tspec task create` generates it. |
| `:HANDLE:` | Task | Change-unique slug used as a stable human selector. The CLI assigns or migrates it. |
| `:DEPENDS_ON:` | Task | Comma-separated dependency UUIDs. For a cross-Change dependency, place the other Change's ID or the specific Task UUID on the dependent task; this gates that task while independent sibling tasks remain startable. |
| `:ACCEPTANCE_FOR:` | Task | Parent task UUID on an acceptance leaf. The leaf must transitively depend on every other child of that parent. `tspec task split` writes it on the generated acceptance leaf. |
| `:FILES:` | Leaf dispatch | Optional comma-separated relative picomatch patterns. Entries starting with `!` exclude paths; at least one positive entry is required. This is coarse write-scope metadata validated for write-scope conflict checks and never creates dependencies. Omit it for serial single-worker tasks. |
| `:RESOURCES:` | Leaf dispatch | Comma-separated exclusive shared resource names. |
| `:DRIVER:` | Leaf dispatch | Non-empty implementer identity required before `tspec task submit`. The independent acceptance recorder differs from it. |
| `:ROLE:` | Leaf dispatch | Optional free-form, single-line role hint with no comma. Read it verbatim; it does not select a role contract or alter delivery. |
| `:EFFORT:` | Leaf dispatch | Optional free-form, single-line effort hint with no comma. Read it verbatim; it does not alter delivery. |
| `:PRIORITY:` | Leaf dispatch | `high`, `normal`, or `low`; omitted means `normal`. It orders `task next`, `--runnable`, and `--waves` by priority, then position, then `:ID:`, and does not change readiness or delivery. |
| `:SLUG:` | Criterion / Evidence | Stable lowercase hyphenated slug unique within the task entry list. |
| `:VERIFIER:` | Criterion | `intelligence` or `script:<relative-path-under-Scripts>`. Required on every Criterion. |
| `:INPUT:` | Criterion | Optional single-line JSON object passed to a `script:` verifier. Omit it on `intelligence` Criteria. |
| `:RESULT:` | Evidence | CLI-written record result: `pass`, `fail`, `partial`, `blocked`, or `reopened`. |
| `:CRITERIA_SHA256:` | Evidence | CLI-written digest binding a record to the current task criteria. |
| `:RECORDED_AT:` | Evidence | CLI-written ISO-8601 timestamp. |
| `:STAGE:` | Gate evidence | CLI-written gate stage: `auto`, `independent`, or `manual`. |
| `:RECORDER:` | Gate evidence | Independent recorder identity for gate or acceptance evidence. |
| `:VERIFICATION_MODE:` | Gate evidence | `manual` when a manual gate pass is recorded. |
| `:VERDICT_*:` | Criterion verdict | Read-only CLI-written fields: variant of `:VERDICT_CRITERION_ID:`, `:VERDICT_CRITERION_SLUG:`, `:VERDICT_RESULT:`, `:VERDICT_RECORDER:`, `:VERDICT_SESSION_ID:`, `:VERDICT_SNAPSHOT_SHA256:`, `:VERDICT_CRITERION_SHA256:`, `:VERDICT_SCRIPT_VERSION:`, `:VERDICT_INPUT_SHA256:`, and `:VERDICT_IDEMPOTENCY_KEY:`. |
| `:KIND:` | Workflow node | `task` (default), `decision`, `gate`, or `join`. |
| `:OPTIONS:` | Decision | Required comma-separated finite semantic option slugs. |
| `:REASON:` | Decision | Optional suspension reason; defaults to the node title. |
| `:RESUME_STATE:` | Decision | Optional resume state token; defaults to executing. |
| `:BRANCH_<slug>:` | Decision | Comma-separated downstream task UUIDs for one decision option. |
| `:CHECK:` | Gate | Non-empty command run in the change root for the automatic gate stage. |
| `:REVISITS:` | Revision loop | Target task UUID for the revision edge. The target is neither the task nor its descendant. |
| `:MAX_ROUNDS:` | Revision loop | Positive integer bound. Mutually exclusive with `:UNTIL:`. |
| `:UNTIL:` | Revision loop | Termination expression. Mutually exclusive with `:MAX_ROUNDS:`. |
| `:ROUND:` | Revision loop | Read-only non-negative counter maintained by the CLI on the target task. |
| `:JOIN_MODE:` | Join | `all` (default) or `best_of_n` over incoming dependency branches. |

Dispatch properties are leaf-only. `:ID:`, `:HANDLE:`, `:DEPENDS_ON:`, and `:ACCEPTANCE_FOR:` define identity and graph structure. `:DRIVER:` participates in acceptance; `:ROLE:` and `:EFFORT:` are advisory hints; `:PRIORITY:` affects ordering.

Next: tspec instruction tasks.workflow-v1 --content
