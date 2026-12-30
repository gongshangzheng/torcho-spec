---
description: Execute approved Spec scenarios through workflow-v1 tasks, evidence, and independent acceptance.
---
Read the change context and its effective Spec deltas. Approved Spec scenarios are the behavioral contract; `proposal.org` supplies background. Read `tspec instruction tasks.acceptance --content` for the delivery lifecycle and `tspec instruction tasks.workflow-v1 --content` for decision, gate, revision, and join behavior.

Start or advance the current task with:

`tspec task next --start --change <name> --json --role <role>`

Read the returned role contract and start guidance before implementation. Use `id:<orgId>` for evidence and other writes. View runnable tasks and parallel waves with `tspec task next --runnable --waves --change <name> --json`; advance non-conflicting leaves of one wave in parallel.

Use `tspec task tree [id] [--depth <n>] --change <name>` for the document tree (top-level depth 1 by default) and `tspec task show <handle|short-id> --change <name>` for one task. `--identity-ids`, `--hierarchy`, and `--dispatch` add named fields. Use `tspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.

Manual `tspec task start <id> --change <name> --json` returns the same start guidance and a role-contract hint. Follow the same scope review and contract.

Only leaf tasks execute and carry evidence; parent tasks derive delivery from descendants. Treat each Criterion as the verification method and matching Spec scenario, together with the implementation diff and independent evidence. When the implementation and checks finish, submit with `tspec task submit <id> --change <name>`. A Core-bound independent recorder accepts or rejects the leaf; follow `tspec instruction tasks.acceptance --content`.

Pause for re-confirmation or adjudication on version changes or permission gaps. Facts, checks, and `decisions.yaml` records never grant permission; `torcho-core` or a trusted channel owns execution authorization. Update Specs through the normal change workflow when behavior changes.

Change documents are living. When new facts, constraints, errors, or unforeseen work appear, update `proposal.org`, `design.org`, `fsms/<slug>.mmd`, `specs/**/*.org`, and `tasks.org` together. Insert new tasks with clear acceptance criteria and dependencies. Task-graph writes belong to solo or planner roles; executor and verifier report them.

Use preview and preview-hash when a task mutation requires a structural preview. For scope edits, splits, or reorders, run the corresponding `tspec task` mutation with `--preview` and `--preview-hash` where the CLI requires them.

For `workflow-v1`, inspect model consistency with `tspec task model --change <name> --json`, resolve decisions with `tspec decide <slug> --change <name> --reason <text>`, run gate stages with `tspec task gate check` and `tspec task gate release`, and advance revision loops with `tspec task revise`. Follow the page returned by `tspec instruction tasks.workflow-v1 --content`.

Confirm every task passes `tspec task ready --change <name>` before handoff or archiving.

Next: tspec instruction archive --content
