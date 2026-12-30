---
description: Validate and archive a completed change after specs and task evidence are ready.
---
`tspec change archive <name>` publishes effective Spec deltas and FSM changes, then moves the change into the archive directory. Run `tspec change validate <name> --strict --no-cache` and resolve every error first.

Confirm planning artifacts and implementation tasks are complete:

- Required artifacts are `created` or deliberately `skipped`.
- Every leaf task is closed with valid evidence, or cancelled with a recorded reason.
- `tspec task ready --change <name>` passes.
- Change dependencies are satisfied and no pending decision, review confirmation, or Research reverification blocks the change.
- Criteria and Evidence reference the approved Spec scenarios, and independent acceptance used a recorder distinct from `:DRIVER:`.

Update living artifacts when implementation changed the design or effective behavior. Then run:

`tspec change archive <name> --yes`

Use `tspec change show <name> --artifacts --json` and `tspec task ready --change <name>` to inspect unresolved state. Resolve blocking decisions with `tspec decide`, permission or confirmation gaps with `tspec decide --pending`, and missing task evidence with `tspec task evidence`.

Next: tspec change validate <name> --strict --no-cache
