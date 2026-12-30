---
description: Write an optional design.org with Context, Architecture & Module Breakdown, Approach, and Risks & Boundaries.
---
Author `design.org` only when the change needs human-facing architectural explanation. Scaffold the official template with `tspec change init <name> design`, then keep these four level-one Org headings in order:

- `* Context`
- `* Architecture & Module Breakdown`
- `* Approach`
- `* Risks & Boundaries`

Keep state-machine topology in `fsms/<slug>.mmd` and behavioral contracts in `specs/<capability-path>/spec.org`. Read `tspec instruction specs --content` for spec deltas and run `tspec change validate <name> --strict` before finishing.
