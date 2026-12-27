# Profiles

> Manage the saved workflow profile preference (`core` or `custom`). For the 1.x migration, see [Upgrade to 2.0](../help/upgrade-to-2.md).

`torcho-spec` installs the single [`tspec`](../reference/skills.md#tspec) skill as the workflow entry point in your AI tool ([Set up your project](../start/setup.md#the-workflow-files-skills)). The profile setting stores which workflow set you prefer (`core` by default, or `custom` when you customize the selection).

## The core set

The `core` profile selects six workflows covering the loop from idea to archive:

| Workflow | What it's for |
|---|---|
| `explore` | Think through an idea before it becomes a change proposal |
| `propose` | Create a change proposal and generate all its planning artifacts in one step |
| `apply` | Implement a change proposal's tasks |
| `update` | Revise a change proposal's existing planning artifacts |
| `sync` | Merge a change proposal's spec updates into `specs/` without archiving it |
| `archive` | Move a finished change proposal to the archive |

All workflow operations are driven through the single [`tspec`](../reference/skills.md#tspec) skill and the `tspec` CLI ([CLI reference](../reference/cli.md)).

## Expanding the set: optional workflows

Six more workflows are defined beyond the core set. Three of them (`new`, `continue`, `ff`) create a change proposal artifact by artifact, instead of all at once like `propose`.

| Workflow | What it's for |
|---|---|
| `new` | Start a change proposal as an empty scaffold |
| `continue` | Create the next planning artifact in a change proposal, one at a time |
| `ff` | Create a change proposal and every planning artifact implementation needs, in one pass |
| `verify` | Check that the implementation matches the change proposal's artifacts |
| `bulk-archive` | Archive several change proposals at once |
| `onboard` | Learn the workflow by doing one real change proposal end to end |

To change the saved profile, run the interactive picker:

```bash
tspec config profile
```

The picker lists all twelve workflows as checkboxes, with the selected ones checked. Any selection that isn't exactly the core six is saved as the `custom` profile, so you can also uncheck core workflows you don't use.

## Switching profiles

Switching is two steps: change the profile on your machine, then update each project to refresh the `tspec` skill.

1. Change the profile:

   ```bash
   tspec config profile        # interactive
   tspec config profile core   # reset to the core six
   ```

2. Run the update in each project you work in:

   ```bash
   tspec update
   ```

When your current directory is an existing `torcho-spec` project, the interactive flow offers to run step 2 there for you.
