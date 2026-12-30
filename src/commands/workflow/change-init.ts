import path from 'node:path';
import { rm } from 'node:fs/promises';

import { resolveSchema } from '../../core/artifact-graph/index.js';
import { getSchemaDir } from '../../core/artifact-graph/resolver.js';
import {
  resolveRootForCommand,
  toRootOutput,
  withStoreFlag,
  type RootOutput,
} from '../../core/root-selection.js';
import { resolveSchemaForChange } from '../../utils/change-metadata.js';
import { FileSystemUtils } from '../../utils/file-system.js';
import {
  artifactAuthoringNext,
  parseArtifactIds,
  planCreationTemplates,
} from './change-templates.js';
import { printJson, statusFromError, validateChangeExists } from './shared.js';

export interface ChangeInitOptions {
  store?: string;
  json?: boolean;
}

interface ChangeInitOutput {
  change: string;
  schema: string;
  artifacts: Array<{ id: string; outputPath: string }>;
  next: string;
  root: RootOutput;
}

export async function changeInitCommand(
  name: string | undefined,
  artifactArgs: string[],
  options: ChangeInitOptions
): Promise<void> {
  try {
    if (!name) {
      throw new Error('Missing required argument <name>');
    }
    if (artifactArgs.length === 0) {
      throw new Error('Missing required argument <artifact...>');
    }

    const root = await resolveRootForCommand(options, {
      json: options.json,
      failurePayload: { change: null, schema: null, artifacts: [] },
    });
    if (!root) {
      return;
    }

    const changeName = await validateChangeExists(name, root.path, root.changesDir, {
      newChangeHint: withStoreFlag(root, 'tspec change new <name>'),
    });
    const changeDir = path.join(root.changesDir, changeName);
    const schemaName = resolveSchemaForChange(changeDir, undefined, root.path);
    const schema = resolveSchema(schemaName, root.path);
    const requestedArtifacts = parseArtifactIds(artifactArgs, schema);
    const schemaDir = getSchemaDir(schemaName.replace(/\.ya?ml$/, ''), root.path);
    if (!schemaDir) {
      throw new Error(`Schema '${schema.name}' template directory could not be resolved`);
    }

    const plannedTemplates = await planCreationTemplates(
      schema,
      schemaDir,
      changeDir,
      changeName,
      requestedArtifacts
    );

    const written: string[] = [];
    try {
      for (const template of plannedTemplates) {
        await FileSystemUtils.writeFile(template.outputPath, template.content);
        written.push(template.outputPath);
      }
    } catch (error) {
      await Promise.all(written.map((filePath) => rm(filePath, { force: true })));
      throw error;
    }

    const payload: ChangeInitOutput = {
      change: changeName,
      schema: schema.name,
      artifacts: plannedTemplates.map((template) => ({
        id: template.artifactId,
        outputPath: template.outputPath,
      })),
      next: await artifactAuthoringNext(root, changeName, plannedTemplates[0]?.artifactId),
      root: toRootOutput(root),
    };

    if (options.json) {
      printJson(payload);
      return;
    }

    console.log(`Created artifact template(s) for change '${changeName}':`);
    for (const artifact of payload.artifacts) {
      console.log(`- ${artifact.id}: ${artifact.outputPath}`);
    }
    console.log(`Next: ${payload.next}`);
  } catch (error) {
    if (options.json) {
      printJson({
        change: name ?? null,
        schema: null,
        artifacts: [],
        status: [statusFromError(error)],
      });
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}
