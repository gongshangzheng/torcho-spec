---
description: Example of declaring one task-level dependency, including cross-Change work.
---
** WHEN ** the evaluator must not start before training completes
** THEN ** declare a dependency from `evaluator` to `training` before starting either task.

** WHEN ** a task depends on work in another Change
** THEN ** put the other Change's ID or the specific Task UUID in `:DEPENDS_ON:` on the dependent task; independent sibling tasks stay startable.

Next: tspec instruction tasks.properties --content
