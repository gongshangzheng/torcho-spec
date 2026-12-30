import path from 'node:path';
import { lstat, readFile, stat } from 'node:fs/promises';

import { FileSystemUtils } from '../../utils/file-system.js';
import { isGlobPattern, resolveArtifactOutputPath } from '../../core/artifact-graph/outputs.js';
import type { Artifact, SchemaYaml } from '../../core/artifact-graph/types.js';
import { loadInstructionIndex } from '../../core/instruction-registry.js';
import {
  withStoreFlag,
  type ResolvedOpenSpecRoot,
} from '../../core/root-selection.js';
import { getBuiltinInstructionSourceRoot } from '../instruction-pages.js';

export interface PlannedTemplate {
  artifactId: string;
  outputPath: string;
  content: string;
}

export function parseRequestedArtifacts(value: string | undefined, schema: SchemaYaml): string[] {
  const availableIds = schema.artifacts.map((entry) => entry.id);
  const availableSet = new Set(availableIds);
  const availableText = availableIds.join(', ');
  if (value === undefined) {
    return availableSet.has('proposal') ? ['proposal'] : [];
  }
  const requested = Array.from(new Set(value.split(',').map((artifactId) => artifactId.trim())));
  const empty = requested.find((artifactId) => artifactId === '');
  if (empty !== undefined) {
    throw new Error(`Unknown artifact '' in --artifacts. Valid artifact IDs: ${availableText}`);
  }
  const missingFromSchema = requested.find((artifactId) => !availableSet.has(artifactId));
  if (missingFromSchema !== undefined) {
    throw new Error(
      `Unknown artifact '${missingFromSchema}' for schema '${schema.name}'. Available artifacts: ${availableText}`
    );
  }
  return requested;
}

export function parseArtifactIds(values: readonly string[], schema: SchemaYaml): string[] {
  const availableIds = schema.artifacts.map((entry) => entry.id);
  const availableSet = new Set(availableIds);
  const availableText = availableIds.join(', ');
  const requested = Array.from(
    new Set(values.flatMap((value) => value.split(',')).map((artifactId) => artifactId.trim()))
  );
  if (requested.length === 0 || requested.some((artifactId) => artifactId === '')) {
    throw new Error(`Unknown artifact '' for schema '${schema.name}'. Available artifacts: ${availableText}`);
  }
  const missingFromSchema = requested.find((artifactId) => !availableSet.has(artifactId));
  if (missingFromSchema !== undefined) {
    throw new Error(
      `Unknown artifact '${missingFromSchema}' for schema '${schema.name}'. Available artifacts: ${availableText}`
    );
  }
  return requested;
}

export function resolveCreationOutputPath(
  changeDir: string,
  artifact: Artifact,
  fallbackName: string
): string {
  const generates = FileSystemUtils.toPosixPath(artifact.generates);
  if (!isGlobPattern(generates)) {
    return resolveArtifactOutputPath(changeDir, generates);
  }
  if (artifact.id !== 'specs') {
    throw new Error(
      `Artifact '${artifact.id}' uses glob output '${generates}', which is not supported by template generation`
    );
  }
  const generatesBase = path.posix.basename(generates);
  const fileName = isGlobPattern(generatesBase)
    ? path.posix.basename(FileSystemUtils.toPosixPath(artifact.template))
    : generatesBase;
  return resolveArtifactOutputPath(changeDir, path.join('specs', fallbackName, fileName));
}

export async function artifactAuthoringNext(
  root: ResolvedOpenSpecRoot,
  changeName: string,
  artifactId: string | undefined
): Promise<string> {
  if (artifactId === undefined) {
    return withStoreFlag(root, `tspec change show ${changeName} --artifacts --json`);
  }
  const index = await loadInstructionIndex(getBuiltinInstructionSourceRoot());
  return withStoreFlag(
    root,
    index.pages.has(artifactId)
      ? `tspec instruction ${artifactId} --content`
      : `tspec change show ${changeName} --artifact ${artifactId} --detail instruction --json`
  );
}

export async function planCreationTemplates(
  schema: SchemaYaml,
  schemaDir: string,
  changeDir: string,
  changeName: string,
  requestedArtifacts: string[]
): Promise<PlannedTemplate[]> {
  const artifacts = new Map(schema.artifacts.map((artifact) => [artifact.id, artifact]));
  const templatesDir = path.join(schemaDir, 'templates');
  const planned: PlannedTemplate[] = [];
  for (const artifactId of requestedArtifacts) {
    const artifact = artifacts.get(artifactId);
    if (!artifact) {
      const available = schema.artifacts.map((entry) => entry.id).join(', ');
      throw new Error(
        `Unknown artifact '${artifactId}' for schema '${schema.name}'. Available artifacts: ${available}`
      );
    }

    if (isGlobPattern(artifact.generates) && artifact.id !== 'specs') {
      const redirect =
        artifact.id === 'fsm'
          ? ` Use 'tspec fsm create <slug> --change ${changeName} --lifecycle <terminating|persistent>'.`
          : '';
      throw new Error(
        `Artifact '${artifact.id}' uses glob output '${artifact.generates}', which is not supported by template generation.${redirect}`
      );
    }

    const outputPath = resolveCreationOutputPath(changeDir, artifact, changeName);
    const templatePath = path.join(templatesDir, FileSystemUtils.toPosixPath(artifact.template));
    FileSystemUtils.assertPathWithin(templatesDir, templatePath);
    let outputExists = false;
    try {
      await lstat(outputPath);
      outputExists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    if (outputExists) {
      throw new Error(`Artifact '${artifact.id}' already exists at ${outputPath}`);
    }
    try {
      await stat(templatePath);
      const template = await readFile(templatePath, 'utf-8');
      planned.push({ artifactId: artifact.id, outputPath, content: template });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`Template file '${artifact.template}' not found for artifact '${artifact.id}'`);
      }
      throw error;
    }
  }
  return planned;
}
