---
description: Define dependencies between existing tasks without editing the task body.
---
Use `tspec task dependency add`, `remove`, `set`, and `list` for task relationships. For cross-Change work, express the dependency at the task level by putting the other Change's ID or a specific Task UUID in `:DEPENDS_ON:` on the dependent task. This gates only that task and keeps independent sibling tasks startable.

Next: tspec instruction task.dependency.example1 --content
