---
description: Create and edit tasks with the CLI while preserving IDs, preview hashes, and structure.
---
Use `tspec task` mutations to write the task tree. The CLI assigns stable `:ID:` values, writes `#+TSPEC_TASK_MODEL: workflow-v1`, and records direct body prose.

For a new list, or a blank `tasks.org`, run `tspec task check-id <position> --change <name> --json`. Start at position `1` at the top level, or `1.1` under task `1`.

Create each task with `tspec task create --change <name> --title "<text>" --description "<org>" --criteria "<org>"` plus one placement:

- A new position uses `--id <position>`.
- A sibling insert uses `--before <selector>` or `--after <selector>`.
- A direct placement that uses `id:<orgId>` writes with `--json` directly; it requires no preview.

A reference by task position in a positional `--depends-on`, `--before`, or `--after` uses two steps:

1. Run the mutation with `--preview --json`.
2. Read the top-level `previewHash`, review the returned preview, then rerun the unchanged mutation with `--preview-hash <hash> --json`.

Use `id:<orgId>` instead of a position when the selector is already known. The two-step preview stays mandatory for positional selectors and for `tspec task split`.

`--title` is required. `create` and `edit` accept `--description` and `--criteria`; `--body` belongs to `tspec task evidence`. The JSON output of `create` has no top-level `id`: the new task's Org `:ID:` is `details.orgId`. Reuse that value as `id:<orgId>` or read it with:

`tspec task tree --identity-ids --change <name> --json`

Manage Criteria with `tspec task criterion add` and `edit`. Use `--verifier script:<path>` or `--verifier intelligence`; `--input` accepts one single-line JSON object for a script verifier. Read `tspec instruction task.criterion.script --content` for the execution protocol.

Use `tspec task property set` and `unset` for declared dispatch properties, and `tspec task dependency add`, `remove`, `set`, or `list` for relationships. For a cross-Change dependency, set `:DEPENDS_ON:` on the dependent task to the other Change's ID or the specific Task UUID; this keeps independent sibling tasks startable.

Prefer `tspec task edit`, `remove`, `reorder`, `move`, and `split` for later changes. `tspec task split` requires `--preview` followed by `--preview-hash`. Structural previews check structure; naming and acceptance boundaries remain authoring decisions.

Next: tspec instruction tasks.acceptance --content
