import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  buildChangeSnapshot,
  readChangeLifecycleMetadata,
} from '../core/change-metadata/lifecycle.js';
import { isNodeErrorCode } from '../core/file-state.js';
import {
  resolveRootForCommand,
  toRootOutput,
} from '../core/root-selection.js';
import { FileSystemUtils } from '../utils/file-system.js';
import {
  formatChangeShowText,
  isVisibleChangeSlug,
  loadChangeShowSummary,
  parseArtifactFilter,
  type ChangeShowSummary,
} from './change.js';
import { getAvailableChanges } from './workflow/shared.js';

export interface ShowExecuteOptions {
  json?: boolean;
  actions?: boolean;
  artifacts?: boolean;
  artifact?: string;
  detail?: string;
  role?: string;
  schema?: string;
  store?: string;
}

export class ShowCommand {
  async execute(changeNames: string[], options: ShowExecuteOptions = {}): Promise<void> {
    if (options.artifacts && options.artifact !== undefined) {
      throw new Error('The --artifacts and --artifact options are mutually exclusive.');
    }
    if (options.detail !== undefined && options.artifacts) {
      throw new Error('The --detail and --artifacts options are mutually exclusive.');
    }
    const artifactIds =
      options.artifact !== undefined ? parseArtifactFilter(options.artifact) : undefined;
    const workflowSurface =
      artifactIds?.length === 1 && (artifactIds[0] === 'apply' || artifactIds[0] === 'archive')
        ? artifactIds[0]
        : undefined;

    if (workflowSurface !== undefined) {
      if (changeNames.length !== 1) {
        throw new Error('Change-scoped guidance requires exactly one change name.');
      }
      if (workflowSurface === 'archive' && options.role !== undefined) {
        throw new Error('The --role option is only valid for apply guidance.');
      }
      const { applyInstructionsCommand, archiveInstructionsCommand } = await import(
        './workflow/instructions.js'
      );
      const shared = {
        change: changeNames[0],
        json: options.json,
        ...(options.detail !== undefined ? { detail: options.detail } : {}),
        ...(options.schema !== undefined ? { schema: options.schema } : {}),
        ...(options.store !== undefined ? { store: options.store } : {}),
      };
      if (workflowSurface === 'apply') {
        await applyInstructionsCommand({
          ...shared,
          ...(options.role !== undefined ? { role: options.role } : {}),
        });
      } else {
        await archiveInstructionsCommand(shared);
      }
      return;
    }

    if (options.detail !== undefined) {
      if (changeNames.length !== 1) {
        throw new Error('The --detail option requires exactly one change name.');
      }
      if (artifactIds === undefined) {
        throw new Error('The --detail option requires --artifact <id>.');
      }
      if (artifactIds.length !== 1) {
        throw new Error('The --detail option requires exactly one --artifact ID.');
      }
      const { instructionsCommand } = await import('./workflow/instructions.js');
      await instructionsCommand(artifactIds[0], {
        change: changeNames[0],
        detail: options.detail,
        json: options.json,
        ...(options.role !== undefined ? { role: options.role } : {}),
        ...(options.schema !== undefined ? { schema: options.schema } : {}),
        ...(options.store !== undefined ? { store: options.store } : {}),
      });
      return;
    }

    if (options.role !== undefined) {
      throw new Error('The --role option requires --detail.');
    }
    if (options.schema !== undefined) {
      throw new Error('The --schema option requires --detail.');
    }

    const root = await resolveRootForCommand(options, {
      json: options.json,
      failurePayload: { changes: [], root: null },
    });
    if (!root) {
      return;
    }

    const directoryNames = (await getAvailableChanges(root.path, root.changesDir)).sort();
    FileSystemUtils.assertPathWithin(root.changesDir, root.archiveDir);
    const archiveEntries = await fs
      .readdir(root.archiveDir, { withFileTypes: true })
      .catch((error: unknown) => {
        if (isNodeErrorCode(error, 'ENOENT')) return [];
        throw error;
      });

    const readEntry = (parent: string, name: string) => {
      const changeDir = path.join(parent, name);
      return { changeDir, status: readChangeLifecycleMetadata(changeDir) };
    };
    const live = directoryNames.map((name) => readEntry(root.changesDir, name));
    const archived = archiveEntries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(({ name }) => readEntry(root.archiveDir, name));
    const liveDirs = new Set(live.map(({ changeDir }) => changeDir));
    const liveStatusByName = new Map(
      live.map((item) => [path.basename(item.changeDir), item.status])
    );

    const snapshot = buildChangeSnapshot([...live, ...archived]);
    if (snapshot.conflicts.length > 0) {
      throw new Error(snapshot.conflicts.join('; '));
    }

    const visibleSlugs = new Set(
      [...snapshot.bySlug.values()]
        .filter(({ changeDir }) => liveDirs.has(changeDir))
        .map(({ slug }) => slug)
    );

    const entries = changeNames.map((slug) => {
      if (!isVisibleChangeSlug(slug)) {
        throw new Error(`Change '${slug}' is unavailable in this planning root.`);
      }
      const liveStatus = liveStatusByName.get(slug);
      if (liveStatus) {
        if (liveStatus.kind === 'missing') {
          throw new Error(
            `Missing Change lifecycle metadata ${liveStatus.path}; migrate the Change metadata before using this query.`
          );
        }
        if (liveStatus.kind === 'invalid') {
          throw new Error(`${liveStatus.path}: ${liveStatus.problems.join('; ')}`);
        }
      }
      const entry = snapshot.bySlug.get(slug);
      if (!entry || !visibleSlugs.has(slug)) {
        throw new Error(`Change '${slug}' is unavailable in this planning root.`);
      }
      return entry;
    });

    const summaries: ChangeShowSummary[] = [];
    for (const entry of entries) {
      summaries.push(
        await loadChangeShowSummary(root, snapshot, visibleSlugs, entry, {
          artifacts: options.artifacts,
          artifactFilter: artifactIds,
          actions: options.actions,
        })
      );
    }

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            changes: summaries,
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }

    console.log(
      formatChangeShowText(summaries, {
        artifactsMode: Boolean(options.artifacts || artifactIds),
      })
    );
  }
}
