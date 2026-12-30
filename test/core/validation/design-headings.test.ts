import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { runCLI } from '../../helpers/run-cli.js';
import { cleanupTempPath } from '../../helpers/temp-cleanup.js';

describe('spec-driven-org design headings under strict validation', () => {
  let root: string;
  let changeDir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-design-headings-'));
    env = {
      XDG_CONFIG_HOME: path.join(root, 'config'),
      XDG_DATA_HOME: path.join(root, 'data'),
      TSPEC_NO_ANIMATION: '1',
    };
    expect((await runCLI(['init', '--tools', 'none'], { cwd: root, env })).exitCode).toBe(0);
    const created = await runCLI(
      ['change', 'new', 'design-headings', '--clarified', '--json'],
      { cwd: root, env }
    );
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    changeDir = path.join(root, 'tspec', 'changes', 'design-headings');
    const metadataPath = path.join(changeDir, '.tspec.yaml');
    fs.writeFileSync(
      metadataPath,
      `${fs.readFileSync(metadataPath, 'utf-8')}skip_specs: true\n`,
      'utf-8'
    );
  });

  afterEach(() => {
    cleanupTempPath(root);
  });

  it('fails --strict for non-conforming level-one headings and passes after renovation', async () => {
    fs.writeFileSync(
      path.join(changeDir, 'design.org'),
      ['#+TITLE: Design', '', '* Context', 'Background.', '', '* Architecture & Module Breakdown', 'Modules.', '', '* Risks & Boundaries', 'Risks.'].join('\n'),
      'utf-8'
    );

    const rejected = await runCLI(
      ['change', 'validate', 'design-headings', '--strict', '--no-cache', '--json'],
      { cwd: root, env }
    );
    expect(rejected.exitCode).toBe(1);
    expect(JSON.parse(rejected.stdout).items[0].issues).toContainEqual(
      expect.objectContaining({
        path: 'design.org',
        level: 'WARNING',
        message: expect.stringContaining(
          'Context, Architecture & Module Breakdown, Approach and Risks & Boundaries'
        ),
      })
    );

    fs.writeFileSync(
      path.join(changeDir, 'design.org'),
      [
        '#+TITLE: Design',
        '',
        '* Context',
        'Background.',
        '',
        '* Architecture & Module Breakdown',
        'Modules.',
        '',
        '* Approach',
        'Implementation approach.',
        '',
        '* Risks & Boundaries',
        'Risks.',
      ].join('\n'),
      'utf-8'
    );
    const accepted = await runCLI(
      ['change', 'validate', 'design-headings', '--strict', '--no-cache', '--json'],
      { cwd: root, env }
    );
    expect(accepted.exitCode, accepted.stdout + accepted.stderr).toBe(0);
  });
});
