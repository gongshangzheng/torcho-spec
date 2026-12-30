# Project configuration

> Make the workflows plan changes the way you want with a few lines in config.yaml.

`tspec/config.yaml` tells the workflows how you want changes planned.

For example, the following configuration updates the creation rules for the [tasks.md](../reference/schemas/spec-driven/index.md) artifact:

```yaml
rules:
  tasks:
    - End every task with a commit
```

When the agent runs, it pulls from these rules and ensures every task ends with a commit step.

Keep rules short. Everything here lands in the agent's context, and verbose rules can make the output worse.

## How it works

config.yaml holds instructions the agent receives when it creates artifacts or works through the workflow.

Here's what happens on every run:

1. You invoke the [`tspec`](../reference/skills.md#tspec) skill (e.g. `/tspec`).
2. The agent calls [`tspec change show`](../reference/cli.md) to read the artifact fields and [`tspec instruction`](../reference/cli.md) to read a semantic instruction page.
3. The command reads your context and rules from config.yaml.
4. `torcho-spec`'s built-in instructions and your customizations are combined into a single prompt for the agent.
5. The agent follows that prompt to write the artifact.

For example, with a `context` field and the rule from the top of this page, the agent reads each field for tasks.md with `tspec change show add-dark-mode --artifact tasks --detail <key> --json`:

```json
{
  "changeName": "add-dark-mode",
  "artifactId": "tasks",
  "schemaName": "spec-driven",
  "detail": {
    "key": "context",
    "value": "Designs and tasks must cover Windows, macOS, and Linux\nWrite all artifacts in Spanish"
  },
  "root": { "path": "/Users/you/projects/my-app", "source": "nearest" }
}
```

The `rules` detail returns the artifact rules from `config.yaml`, `instruction` returns the built-in guidance, and `template` returns the structure to fill in. Read them with separate `--detail` commands.

Your config arrives first, then `torcho-spec`'s built-in instruction and template. Rules add to the built-ins and never replace them. Edits to config.yaml reach the agent on the next run.

## The fields

Three fields shape what the agent receives. Each field's exact contract (types, limits, validation) is in [Project configuration (config.yaml)](../reference/configuration/config-yaml.md).

| Field | What it does | Injected into |
|---|---|---|
| `context` | Instructions the agent always receives | Everything: every artifact, `apply`, `archive` |
| `rules` | Extra instructions for one artifact | Only that artifact's creation |
| `operations` | Guidance for how a workflow step is carried out | Only `apply` and `archive` |

config.yaml's other fields (`schema`, `store`, `references`) select which schema and which `tspec/` root a project uses. The contract page covers them.

The last column is exact, so a field reaches only the steps listed there. In particular, `verify` never receives `rules`. It checks the implementation against the artifacts as written.

### context

`context` is background the agent receives when it creates an artifact, applies tasks, or archives a change.

```yaml
context: |
  We ship cross-platform. Designs and tasks must cover Windows, macOS, and Linux
  Write all artifacts in Spanish
```

Use `context` for facts and constraints that should shape workflow output. Keep durable project documentation in the project's documentation files, and leave out anything the agent can learn by reading the code.

**Another language**: because context reaches every artifact, you can add `Write all artifacts in Spanish.` to instruct the agent to write proposal, spec, design, and tasks artifacts in Spanish.

### rules

`rules` attach to one artifact, keyed by artifact id. Each line is added to that artifact's built-in guidance:

```yaml
rules:
  proposal:
    - Keep proposals under 500 words
  tasks:
    - Every UI task includes a Playwright test
```

Proposals now stay short and tasks.md always plans browser tests. Every other artifact is untouched.

### operations

`operations` guides how the agent carries out `apply` and `archive`, rather than what artifacts say:

```yaml
operations:
  apply:
    guidance:
      - Run the linter before marking a task complete
  archive:
    guidance:
      - Summarize what shipped before archiving
```

During apply, the agent lints as it completes tasks. During archive, it closes with a summary.

## When config.yaml isn't enough

Config adds instructions on top of the standard workflow, but it can't change which artifacts exist or how they're structured. When you want that level of control, or rules aren't steering behavior consistently, [fork a schema](schemas.md).
