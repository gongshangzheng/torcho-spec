---
description: Author optional fsms/<slug>.mmd state machines and create them with tspec fsm create.
---
Author `fsms/<slug>.mmd` when the change involves multi-state transitions, waiting/retry/cancel/reject lifecycles, guard conditions, or concurrent branches. Skip it for pure configuration, copy, styling, or single-step CRUD.

Keep one machine per file. Multiple entry points must form one connected graph without counting the start and end markers as links. Start with:

`%% tspec-fsm: mode=<full|delta> slug=<kebab-id> lifecycle=<terminating|persistent>`

The `slug` matches the file name. Use `mode=full` for a complete machine. Use `mode=delta` with `%% ADDED`, `%% MODIFIED`, and `%% REMOVED` sections when revising an existing global `tspec/fsms/<slug>.mmd`.

Use Mermaid `stateDiagram-v2`. Separate internal state identifiers from display titles with `state "Title" as ID` or `ID : Title`. Write transition labels as `event [guard] / effect # note`; validation checks structure and `[guard]`. Describe states with `note right of ID ... end note`.

Ensure every state is reachable from an initial `[*]` transition, every non-terminal state has an outgoing transition or terminal exit, each state and event pair has one unambiguous outcome or explicit rejection, and every reachable state can reach a terminal `[*]`. Never create or edit `model.view.json`; canvas layout and visual preferences belong exclusively to the frontend.

Create a change-local machine with:

`tspec fsm create <slug> --change <name> --lifecycle <terminating|persistent>`

Inspect with `tspec fsm list --change <name>` and `tspec fsm show <slug> --change <name>`. Update the body with `tspec fsm edit <slug> --change <name> --body <mermaid>`.

Next: tspec instruction tasks --content
