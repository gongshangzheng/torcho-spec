/**
 * Workflow CLI Commands
 *
 * Commands for the artifact-driven workflow: instructions, templates, schemas, change new.
 */

export {
  instructionsCommand,
  applyInstructionsCommand,
  archiveInstructionsCommand,
} from './instructions.js';
export type { InstructionsOptions } from './instructions.js';

export { templatesCommand } from './templates.js';
export type { TemplatesOptions } from './templates.js';

export { schemasCommand } from './schemas.js';
export type { SchemasOptions } from './schemas.js';

export { newChangeCommand } from './new-change.js';
export type { NewChangeOptions } from './new-change.js';

export { DEFAULT_SCHEMA } from './shared.js';
