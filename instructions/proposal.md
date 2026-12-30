---
description: Write proposal.org for intent, scope, capabilities, review contracts, and quick-change routing.
---
Author `proposal.org` in Org syntax only. Keep the official template headings and make `Why` and `What Changes` substantive. Use `Non-Goals`, `Capabilities`, and `Impact` to bound the change; list every affected capability by its full path.

Use `tspec spec list` to check the current capability inventory. Each listed capability needs a `specs/<capability-path>/spec.org` delta. Set `skip_specs: true` in `.tspec.yaml` only when the change has no observable spec behavior change.

When `review_contract: true` is set in `.tspec.yaml`, also fill `Intent`, `Scope`, `Permissions Requested`, and `Acceptance`. Declare `requirement_refs` as `id` and `version` pairs that match confirmed nodes in `tspec/requirements/requirements.org`. Confirmation is version-bound. Facts, checks, and `decisions.yaml` records do not grant execution permission; `torcho-core` or a trusted channel enforces authorization. Ordinary changes may leave those four headings as template comments.

For lightweight spec or FSM-transition edits, use `tspec change quick <name> [--summary <org>] [--spec <capability>] [--fsm <slug>[=<terminating|persistent>]]`. `tspec change quick <name> --apply` accepts an existing quick change, checks current uncommitted workspace changes, rejects edits under `src/`, `schemas/`, `skills/`, `bin/`, `packages/`, `package.json`, or `pnpm-lock.yaml` and FSM state-node additions or removals, then validates, syncs, and archives non-interactively.

Wrap inline code, paths, commands, options, and identifiers in `~...~`; use `#+BEGIN_SRC <lang>` blocks and Org headings.

Next: tspec instruction specs --content
