---
description: Plan workflow-v1 tasks.org with parent-leaf ownership, criteria, review rules, and CLI-first authoring.
---
Use `tasks.org` with the default `workflow-v1` task model. Start with these directives:

```org
#+STARTUP: num
#+TSPEC_TASK_MODEL: workflow-v1
#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED
```

Set `task_model: workflow-v1` in `.tspec.yaml` and use the matching `#+TSPEC_TASK_MODEL: workflow-v1` directive in `tasks.org`. Omitted `task_model` metadata defaults to `workflow-v1`; mismatches and legacy `#+OPENSPEC_TASK_MODEL:` declarations are rejected.

Derive tasks from approved Spec scenarios and effective deltas. Use optional `design.org` and `fsms/<slug>.mmd` when present; use `proposal.org` as background. Order tasks by dependency.

Express cross-Change dependencies at the task level: put the other Change's ID or a specific Task UUID in `:DEPENDS_ON:` on the dependent task. This gates that task while independent sibling tasks remain startable.

Every level in the task tree is a task heading with a unique `:ID:`. Parent tasks organize subtrees, define entry gates, and derive delivery from their descendants. Leaf tasks execute, carry `Criteria`, and record `Evidences`. A child task does not depend on its own parent because ownership already orders the two.

Write each task description as direct body prose after the `:PROPERTIES:` drawer and before the first child heading. Keep section headings `Criteria` and `Evidences` in English; body prose follows the project language.

Each leaf covers the smallest coherent behavior that can be implemented and accepted as one unit with concrete paths. Name the one behavior a passing leaf proves. When outcomes need separate acceptance decisions, split the work into leaves or a parent with component leaves.

Keep tasks as Org headings with property drawers. Record parallel boundaries in `design.org` when present; a coarse directory or module range is sufficient. Wrap inline code, paths, commands, options, and identifiers in `~...~`; write source blocks as `#+BEGIN_SRC <lang>` and `#+END_SRC`; Org asterisks form headings, while backticks and Markdown fences are plain characters.

`Criteria` state how to prove the behavior and which Spec scenario it references. `Evidences` hold verification records. Use the CLI to manage `Criterion` and `Evidence` entries. Every leaf needs concrete criteria; `tspec task evidence` refuses a task without them. Read `tspec instruction task.criterion.script --content` for the script protocol.

For `review_contract: true`, include a leaf that carries `requirement_refs`, review properties, and `Constraint:` blocks through sync and archive. A `MODIFIED` Requirement that omits an existing review property keeps that property and reports a warning. Capability retirement audits Requirement and Scenario drawers as accounted content. Criterion and Evidence records contain no legacy bridge fields; body Org links are read-only projections and never grant acceptance.

Use CLI mutations for structure: `tspec task create`, `edit`, `remove`, `reorder`, `move`, `split`, `dependency`, and `property`. Read `tspec instruction tasks.authoring --content` for create and preview rules. Do not hand-write UUIDs; the CLI generates stable `:ID:` values.

Change documents are living. When facts, constraints, errors, or unforeseen work appear, update `proposal.org`, `design.org`, `fsms/<slug>.mmd`, `specs/**/*.org`, and `tasks.org` together. Insert new tasks with clear acceptance criteria and dependencies. Task-graph writes belong to solo or planner roles; executor and verifier report them.

Read `tspec instruction tasks.properties --content` for the complete property map, `tspec instruction tasks.workflow-v1 --content` for node kinds and loops, and `tspec instruction tasks.acceptance --content` for the verification lifecycle.

Next: tspec instruction tasks.properties --content
