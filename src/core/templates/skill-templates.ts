/**
 * Agent Skill Templates
 *
 * Exports the single minimal tspec skill template and command templates.
 */

import { TSPEC_SKILL_NAME } from '../config.js';
import type { SkillTemplate } from './types.js';

export type { SkillTemplate, CommandTemplate } from './types.js';
export { TSPEC_SKILL_NAME };

export function getTspecSkillTemplate(): SkillTemplate {
  return {
    name: TSPEC_SKILL_NAME,
    description:
      'Single workflow entry point for torcho-spec (tspec). Use when creating, checking, revising, implementing, validating, deciding, or archiving a tspec change or checking specs.',
    instructions: `Use \`tspec\` for offline specifications, Changes, Org tasks, FSMs, and local decision records. Runtime dispatch and execution authorization belong to \`torcho-core\`.

## Discovery

- Start with \`tspec --help\`, then \`tspec <scope> --help\` and the command's \`--help\`.
- Browse one level with \`tspec instruction --list\`. Query an ID for its description or use \`--content\` to read that page.
- Before creating a Change, read \`tspec instruction clarify --content\`. Apply baseline spec and FSM updates through a Change; see \`tspec instruction proposal --content\`.
- Inspect Change artifacts with \`tspec change show <name> --artifacts\` and tasks with \`tspec task tree --change <name>\`. Use stable task handles and pass \`--change\` explicitly.

## Boundaries

- Follow the CLI's \`next\` field or \`Next:\` line. For a pending decision, pause immediately and ask the user to choose from the reported options before resolving it.
- Executors submit to \`VERIFY\` and wait for independent acceptance. Never mark your own task \`DONE\`. Read \`tspec instruction tasks.acceptance --content\` for the workflow.
- Read \`tspec instruction specs.review --content\` for human review and \`tspec instruction fsm --content\` for FSM authoring. Queries and role guidance do not grant permission.`,
    license: 'MIT',
    compatibility: 'Requires tspec CLI.',
    metadata: { author: 'tspec', version: '1.0' },
  };
}

export { getOpsxExploreCommandTemplate } from './workflows/explore.js';
export { getOpsxNewCommandTemplate } from './workflows/new-change.js';
export { getOpsxContinueCommandTemplate } from './workflows/continue-change.js';
export { getOpsxApplyCommandTemplate } from './workflows/apply-change.js';
export { getOpsxUpdateCommandTemplate } from './workflows/update-change.js';
export { getOpsxFfCommandTemplate } from './workflows/ff-change.js';
export { getOpsxSyncCommandTemplate } from './workflows/sync-specs.js';
export { getOpsxArchiveCommandTemplate } from './workflows/archive-change.js';
export { getOpsxBulkArchiveCommandTemplate } from './workflows/bulk-archive-change.js';
export { getOpsxVerifyCommandTemplate, getVerifyChangeSkillTemplate } from './workflows/verify-change.js';
export { getOpsxOnboardCommandTemplate } from './workflows/onboard.js';
export { getOpsxProposeCommandTemplate } from './workflows/propose.js';
