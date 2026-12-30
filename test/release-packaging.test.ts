import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { packageRelease, RELEASE_TARGETS, verifyReleasePackages } from '../scripts/binary/release-package.mjs';
import { verifyInstalledModule } from '../scripts/binary/verify-installed-module.mjs';

const execFileAsync = promisify(execFile);

const target = RELEASE_TARGETS[0];
const graphModuleContent = 'export async function loadProjectedOrgTaskGraph() { return {}; }\n';
const graphInterfaceContent = `${JSON.stringify({
  schemaVersion: 1,
  entry: 'graph/org-task-graph.mjs',
  interfaceVersion: 'org-task-graph-v3',
  formatVersion: 3,
  releaseVersion: '1.2.3',
  nodeRequirement: '>=22.20.0',
  installEntry: 'graph/org-task-graph.mjs',
  installSchemas: 'schemas',
  installLicense: 'LICENSE',
}, null, 2)}\n`;

function createReleaseRoot(root: string, graphContent = graphModuleContent): string {
  fs.mkdirSync(path.join(root, 'dist-bin/graph'), { recursive: true });
  fs.mkdirSync(path.join(root, 'schemas/spec-driven/templates'), { recursive: true });
  fs.writeFileSync(path.join(root, 'LICENSE'), 'MIT\n');
  fs.writeFileSync(path.join(root, 'schemas/spec-driven/schema.yaml'), 'id: spec-driven\n');
  fs.writeFileSync(path.join(root, 'schemas/spec-driven/templates/proposal.md'), '# Proposal\n');
  fs.writeFileSync(path.join(root, 'dist-bin/graph/org-task-graph.mjs'), graphContent);
  fs.writeFileSync(path.join(root, 'dist-bin/graph/interface.json'), graphInterfaceContent);
  fs.writeFileSync(path.join(root, `dist-bin/tspec-${target.asset}`), `#!/bin/sh\necho standalone\n`);
  return root;
}

async function runPackage(root: string, graphContent = graphModuleContent) {
  createReleaseRoot(root, graphContent);
  return packageRelease({
    root,
    targets: [target],
    version: '1.2.3',
    nodeRequirement: '>=22.20.0',
    outputDir: path.join(root, 'release'),
  });
}

async function verifyInstalledModuleInChildProcess(options: {
  installDir: string;
  cliEntry: string;
  version: string;
  manifestPath?: string;
  asset?: string;
}) {
  const verifierUrl = pathToFileURL(path.resolve('scripts/binary/verify-installed-module.mjs')).href;
  const { stdout } = await execFileAsync(process.execPath, [
    '--input-type=module',
    '-e',
    [
      'const [verifierUrl, optionsJson] = process.argv.slice(1);',
      'const { verifyInstalledModule } = await import(verifierUrl);',
      'console.log(JSON.stringify(await verifyInstalledModule(JSON.parse(optionsJson))));',
    ].join('\n'),
    verifierUrl,
    JSON.stringify(options),
  ]);
  return JSON.parse(stdout.trim()) as {
    graphModulePath: string;
    graphInterface: { installEntry: string; releaseVersion: string };
  };
}

function releaseFile(root: string, name: string): string {
  return path.join(root, 'release', name);
}

function readReleaseJson(root: string, name: string) {
  return JSON.parse(fs.readFileSync(releaseFile(root, name), 'utf8'));
}

function writeReleaseJson(root: string, name: string, value: unknown) {
  fs.writeFileSync(releaseFile(root, name), `${JSON.stringify(value, null, 2)}\n`);
}

function replaceArchiveWithGraphResource(root: string, graphContent: string) {
  const pack = fs.mkdtempSync(path.join(root, 'repack-'));
  fs.writeFileSync(path.join(pack, 'tspec'), '#!/bin/sh\necho standalone\n');
  fs.mkdirSync(path.join(pack, 'graph'));
  fs.writeFileSync(path.join(pack, 'graph/org-task-graph.mjs'), graphContent);
  fs.writeFileSync(path.join(pack, 'graph/interface.json'), graphInterfaceContent);
  fs.writeFileSync(path.join(pack, 'LICENSE'), 'MIT\n');
  copyDirectory(path.join(root, 'schemas'), path.join(pack, 'schemas'));
  execFileSync('tar', ['-czf', releaseFile(root, target.archive), '-C', pack, 'tspec', 'graph', 'schemas', 'LICENSE']);
  fs.rmSync(pack, { recursive: true, force: true });
}

// Node 22.20 on Windows aborts in fs.cpSync for non-ASCII source paths.
function copyDirectory(source: string, destination: string) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      copyDirectory(sourcePath, destinationPath);
    } else {
      fs.copyFileSync(sourcePath, destinationPath);
    }
  }
}

function unpackRelease(root: string, name: string): string {
  const unpacked = path.join(root, `unpacked-${name}`);
  fs.mkdirSync(unpacked);
  execFileSync('tar', ['-xzf', releaseFile(root, target.archive), '-C', unpacked]);
  return unpacked;
}

async function stageArchiveLayout(root: string, name: string): Promise<string> {
  const layout = unpackRelease(root, name);
  fs.copyFileSync(releaseFile(root, 'release-manifest.json'), path.join(layout, 'RELEASE-MANIFEST.json'));
  return layout;
}

describe('release packaging', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('defines one archive for each unique runtime target', () => {
    expect(RELEASE_TARGETS).toHaveLength(8);
    expect(new Set(RELEASE_TARGETS.map((entry) => entry.asset)).size).toBe(8);
    expect(new Set(RELEASE_TARGETS.map((entry) => entry.archive)).size).toBe(8);
    expect(new Set(RELEASE_TARGETS.map((entry) => JSON.stringify([entry.platform, entry.architecture, entry.libc ?? null]))).size).toBe(8);
  });

  it.skipIf(process.platform === 'win32')('packages every declared target with its own archive when all are selected', async () => {
    createReleaseRoot(root);
    for (const entry of RELEASE_TARGETS) {
      if (entry.asset !== target.asset) {
        fs.writeFileSync(path.join(root, `dist-bin/tspec-${entry.asset}${entry.platform === 'windows' ? '.exe' : ''}`), '#!/bin/sh\necho standalone\n');
      }
    }
    const packaged = await packageRelease({
      root,
      targets: RELEASE_TARGETS,
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    });
    expect(packaged.manifest.targets).toHaveLength(8);
    const verification = await verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: RELEASE_TARGETS,
    });
    expect(verification.verifiedTargets).toBe(8);
  });

  it.skipIf(process.platform === 'win32')('verifies one named asset while keeping the other manifests and archives intact', async () => {
    createReleaseRoot(root);
    for (const entry of RELEASE_TARGETS) {
      if (entry.asset !== target.asset) {
        fs.writeFileSync(path.join(root, `dist-bin/tspec-${entry.asset}${entry.platform === 'windows' ? '.exe' : ''}`), '#!/usr/bin/env sh\ntrue\n');
      }
    }
    await packageRelease({
      root,
      targets: RELEASE_TARGETS,
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    });
    fs.appendFileSync(releaseFile(root, RELEASE_TARGETS[1].archive), '# changed\n');
    const verification = await verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: RELEASE_TARGETS,
      assets: [target.asset],
    });
    expect(verification.verifiedTargets).toBe(1);
  });

  it('rejects a named asset that the manifest or build matrix does not declare', async () => {
    await runPackage(root);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
      assets: ['linux-x64-typo'],
    })).rejects.toThrow('release targets do not match: manifest is missing linux-x64-typo');
  });

  it('rejects an empty explicit verification set instead of reporting zero targets as success', async () => {
    await runPackage(root);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
      assets: [],
    })).rejects.toThrow('no release assets were selected for verification');
  });

  it('matches the lower-case archive and executable names to each platform', async () => {
    const expected = [
      ['linux-x64', 'linux', 'x64', 'glibc', 'tspec-linux-x64.tar.gz', 'tspec'],
      ['linux-arm64', 'linux', 'arm64', 'glibc', 'tspec-linux-arm64.tar.gz', 'tspec'],
      ['linux-x64-musl', 'linux', 'x64', 'musl', 'tspec-linux-x64-musl.tar.gz', 'tspec'],
      ['linux-arm64-musl', 'linux', 'arm64', 'musl', 'tspec-linux-arm64-musl.tar.gz', 'tspec'],
      ['darwin-x64', 'darwin', 'x64', undefined, 'tspec-darwin-x64.tar.gz', 'tspec'],
      ['darwin-arm64', 'darwin', 'arm64', undefined, 'tspec-darwin-arm64.tar.gz', 'tspec'],
      ['windows-x64', 'windows', 'x64', undefined, 'tspec-windows-x64.zip', 'tspec.exe'],
      ['windows-arm64', 'windows', 'arm64', undefined, 'tspec-windows-arm64.zip', 'tspec.exe'],
    ];
    expect(RELEASE_TARGETS.map((target) => [
      target.asset, target.platform, target.architecture, target.libc, target.archive, target.cliEntry,
    ])).toEqual(expected);
  });

  it('packages the CLI, graph module, interface metadata, and schemas into one verified archive', async () => {
    const packaged = await runPackage(root);
    const verification = await verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    });

    expect(verification.verifiedTargets).toBe(1);
    expect(packaged.manifest.release).toEqual({
      project: 'torcho-spec',
      productName: 'Torcho Spec',
      command: 'tspec',
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
    });
    expect(packaged.manifest.graph).toEqual({
      entry: 'graph/org-task-graph.mjs',
      interfaceEntry: 'graph/interface.json',
      interfaceVersion: 'org-task-graph-v3',
      formatVersion: 3,
      installEntry: 'graph/org-task-graph.mjs',
      installSchemas: 'schemas',
      installLicense: 'LICENSE',
    });
    expect(packaged.manifest.targets).toEqual([{
      asset: 'linux-x64',
      platform: 'linux',
      architecture: 'x64',
      libc: 'glibc',
      archive: 'tspec-linux-x64.tar.gz',
      cliEntry: 'tspec',
      graphModule: 'graph/org-task-graph.mjs',
      graphInterface: 'graph/interface.json',
      installedModule: 'graph/org-task-graph.mjs',
      installedSchemas: 'schemas',
      installedLicense: 'LICENSE',
      packageSha256: packaged.manifest.targets[0].packageSha256,
      releaseVersion: '1.2.3',
      nodeRequirement: '>=22.20.0',
      interfaceVersion: 'org-task-graph-v3',
      formatVersion: 3,
    }]);

    const unpacked = path.join(root, 'unpacked');
    fs.mkdirSync(unpacked);
    await execFileAsync('tar', ['-xzf', path.join(root, 'release', target.archive), '-C', unpacked]);
    expect(fs.readFileSync(path.join(unpacked, 'tspec'), 'utf8')).toContain('echo standalone');
    expect(fs.readFileSync(path.join(unpacked, 'graph/org-task-graph.mjs'), 'utf8')).toBe(graphModuleContent);
    expect(JSON.parse(fs.readFileSync(path.join(unpacked, 'graph/interface.json'), 'utf8'))).toEqual({
      schemaVersion: 1,
      entry: 'graph/org-task-graph.mjs',
      interfaceVersion: 'org-task-graph-v3',
      formatVersion: 3,
      releaseVersion: '1.2.3',
      nodeRequirement: '>=22.20.0',
      installEntry: 'graph/org-task-graph.mjs',
      installSchemas: 'schemas',
      installLicense: 'LICENSE',
    });
    expect(fs.readFileSync(path.join(unpacked, 'schemas/spec-driven/schema.yaml'), 'utf8')).toContain('spec-driven');
    expect(fs.readFileSync(path.join(unpacked, 'schemas/spec-driven/templates/proposal.md'), 'utf8')).toContain('# Proposal');
    expect(fs.readFileSync(path.join(unpacked, 'LICENSE'), 'utf8')).toBe('MIT\n');

    const summary = JSON.parse(fs.readFileSync(path.join(root, 'release/release-summary.json'), 'utf8'));
    expect(summary.targets).toEqual([{
      asset: target.asset,
      archive: target.archive,
      packageSha256: packaged.manifest.targets[0].packageSha256,
    }]);
  });

  it('changes the package digest when a packaged graph resource changes', async () => {
    const first = await runPackage(root);
    const changed = await runPackage(root, `${graphModuleContent}export const releaseSource = 'changed';\n`);
    expect(changed.manifest.targets[0].packageSha256).not.toBe(first.manifest.targets[0].packageSha256);
  });

  it('verifies the staged archive layout used by CI', async () => {
    await runPackage(root);
    const layout = await stageArchiveLayout(root, 'ci-layout');
    const verified = await verifyInstalledModule({
      installDir: layout,
      cliEntry: 'tspec',
      version: '1.2.3',
      manifestPath: path.join(layout, 'RELEASE-MANIFEST.json'),
      asset: target.asset,
    });
    expect(verified.graphModulePath).toBe(path.join(layout, 'graph/org-task-graph.mjs'));
    expect(verified.graphInterface.installEntry).toBe('graph/org-task-graph.mjs');
  });

  it('rejects an installed module with an interface that disagrees with the manifest without fallback', async () => {
    await runPackage(root);
    const unpacked = unpackRelease(root, 'interface-mismatch');
    fs.copyFileSync(releaseFile(root, 'release-manifest.json'), path.join(unpacked, 'RELEASE-MANIFEST.json'));
    const interfacePath = path.join(unpacked, 'graph/interface.json');
    const value = JSON.parse(fs.readFileSync(interfacePath, 'utf8'));
    value.interfaceVersion = 'org-task-graph-v2';
    fs.writeFileSync(interfacePath, `${JSON.stringify(value, null, 2)}\n`);
    await expect(verifyInstalledModule({
      installDir: unpacked,
      cliEntry: 'tspec',
      version: '1.2.3',
      manifestPath: releaseFile(root, 'release-manifest.json'),
      asset: target.asset,
    })).rejects.toThrow('interfaceVersion is org-task-graph-v3, expected org-task-graph-v2');
  });

  it('rejects missing schemas, a case-mismatched module, and an absent installed manifest', async () => {
    for (const [label, mutate, message] of [
      ['schemas', (dir: string) => fs.rmSync(path.join(dir, 'schemas'), { recursive: true }), 'schemas is missing exact name schemas'],
      ['case', (dir: string) => {
        fs.renameSync(path.join(dir, 'graph/org-task-graph.mjs'), path.join(dir, 'graph/ORG-TASK-GRAPH.mjs'));
      }, 'graph/org-task-graph.mjs is missing exact name org-task-graph.mjs'],
      ['manifest', (dir: string) => fs.rmSync(path.join(dir, 'RELEASE-MANIFEST.json')), 'RELEASE-MANIFEST.json is missing'],
    ] as const) {
      await runPackage(root);
      const unpacked = unpackRelease(root, label);
      fs.copyFileSync(releaseFile(root, 'release-manifest.json'), path.join(unpacked, 'RELEASE-MANIFEST.json'));
      mutate(unpacked);
      await expect(verifyInstalledModule({
        installDir: unpacked,
        cliEntry: 'tspec',
        version: '1.2.3',
        manifestPath: releaseFile(root, 'release-manifest.json'),
        asset: target.asset,
      })).rejects.toThrow(message);
      fs.rmSync(root, { recursive: true, force: true });
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
    }
  });

  it('recomputes the digest of the assembled archive independently of the manifest record', async () => {
    const packaged = await runPackage(root);
    const bytes = fs.readFileSync(releaseFile(root, target.archive));
    expect(packaged.manifest.targets[0].packageSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('changes the package digest when only the packaged graph resource changes', async () => {
    await runPackage(root);
    replaceArchiveWithGraphResource(root, `${graphModuleContent}export const graphRepack = 'changed';\n`);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('package digest mismatch');
  });

  it('rejects a package that no longer matches its manifest and checksums', async () => {
    await runPackage(root);
    fs.appendFileSync(path.join(root, 'release', target.archive), 'changed bytes\n');
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('package digest mismatch');
  });

  it('rejects duplicate runtime targets before packaging', async () => {
    await expect(packageRelease({
      root,
      targets: [target, { ...target, asset: 'linux-x64-duplicate', archive: 'tspec-duplicate.tar.gz' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('duplicate runtime target linux-x64');
  });

  it('rejects duplicate manifest records at verification without a stable copy', async () => {
    await runPackage(root);
    const manifest = readReleaseJson(root, 'release-manifest.json');
    manifest.targets.push({ ...manifest.targets[0], asset: 'linux-x64-copy', archive: 'tspec-linux-x64-copy.tar.gz' });
    writeReleaseJson(root, 'release-manifest.json', manifest);
    const summary = readReleaseJson(root, 'release-summary.json');
    summary.release.manifestSha256 = createHash('sha256').update(fs.readFileSync(releaseFile(root, 'release-manifest.json'))).digest('hex');
    writeReleaseJson(root, 'release-summary.json', summary);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('duplicate runtime target linux-x64');
  });

  it('rejects a manifest target whose platform, architecture, or libc differs from the build target', async () => {
    for (const [field, change] of [
      ['platform', (manifest: any) => { manifest.targets[0].platform = 'windows'; delete manifest.targets[0].libc; }],
      ['architecture', (manifest: any) => { manifest.targets[0].architecture = 'arm64'; }],
      ['libc', (manifest: any) => { manifest.targets[0].libc = 'musl'; }],
    ] as const) {
      await runPackage(root);
      const manifest = readReleaseJson(root, 'release-manifest.json');
      change(manifest);
      writeReleaseJson(root, 'release-manifest.json', manifest);
      const summary = readReleaseJson(root, 'release-summary.json');
      summary.release.manifestSha256 = createHash('sha256').update(fs.readFileSync(releaseFile(root, 'release-manifest.json'))).digest('hex');
      writeReleaseJson(root, 'release-summary.json', summary);
      await expect(verifyReleasePackages({
        root,
        outputDir: path.join(root, 'release'),
        expectedTargets: [target],
      })).rejects.toThrow(`release target contract mismatch for ${target.asset}: ${field} is`);
      fs.rmSync(root, { recursive: true, force: true });
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
    }
  });

  it('rejects a target record that disagrees with the release version, module entry, interface, or runtime requirement', async () => {
    for (const [field, value, message] of [
      ['releaseVersion', '9.9.9', 'releaseVersion is "9.9.9", expected 1.2.3'],
      ['nodeRequirement', '>=24.0.0', 'nodeRequirement is ">=24.0.0", expected >=22.20.0'],
      ['graphModule', 'graph/other.mjs', 'graphModule is "graph/other.mjs", expected graph/org-task-graph.mjs'],
      ['graphInterface', 'graph/other.json', 'graphInterface is "graph/other.json", expected graph/interface.json'],
      ['installedModule', 'graph/other.mjs', 'installedModule is "graph/other.mjs", expected graph/org-task-graph.mjs'],
      ['installedSchemas', 'resources', 'installedSchemas is "resources", expected schemas'],
      ['installedLicense', 'NOTICE', 'installedLicense is "NOTICE", expected LICENSE'],
      ['interfaceVersion', 'org-task-graph-v2', 'interfaceVersion is "org-task-graph-v2", expected org-task-graph-v3'],
      ['formatVersion', 2, 'formatVersion is 2, expected 3'],
    ] as const) {
      await runPackage(root);
      const manifest = readReleaseJson(root, 'release-manifest.json');
      manifest.targets[0][field] = value;
      writeReleaseJson(root, 'release-manifest.json', manifest);
      const summary = readReleaseJson(root, 'release-summary.json');
      summary.release.manifestSha256 = createHash('sha256').update(fs.readFileSync(releaseFile(root, 'release-manifest.json'))).digest('hex');
      writeReleaseJson(root, 'release-summary.json', summary);
      await expect(verifyReleasePackages({
        root,
        outputDir: path.join(root, 'release'),
        expectedTargets: [target],
      })).rejects.toThrow(message);
      fs.rmSync(root, { recursive: true, force: true });
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
    }
  });

  it('rejects a non-Linux target that declares a Linux libc', async () => {
    createReleaseRoot(root);
    fs.writeFileSync(path.join(root, 'dist-bin/tspec-darwin-arm64'), '#!/bin/sh\necho standalone\n');
    await expect(packageRelease({
      root,
      targets: [{ ...RELEASE_TARGETS[5], libc: 'glibc' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('declares libc "glibc" on darwin');
  });

  it('rejects a Linux target without a supported libc', async () => {
    createReleaseRoot(root);
    await expect(packageRelease({
      root,
      targets: [{ ...target, libc: undefined }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('has invalid libc');
  });

  it('rejects a missing manifest, summary, checksums, or archive with a named diagnostic', async () => {
    for (const [name, message] of [
      ['release-manifest.json', 'release-manifest.json is missing'],
      ['release-summary.json', 'release-summary.json is missing'],
      ['SHA256SUMS', 'SHA256SUMS is missing'],
      [target.archive, `release archive ${target.archive} is missing`],
    ] as const) {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
      await runPackage(root);
      fs.rmSync(releaseFile(root, name));
      await expect(verifyReleasePackages({
        root,
        outputDir: path.join(root, 'release'),
        expectedTargets: [target],
      })).rejects.toThrow(message);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a checksum list that omits or duplicates a target', async () => {
    await runPackage(root);
    const packaged = readReleaseJson(root, 'release-manifest.json');
    const digest = packaged.targets[0].packageSha256;
    fs.writeFileSync(releaseFile(root, 'SHA256SUMS'), '');
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('SHA256SUMS is empty');
    fs.writeFileSync(releaseFile(root, 'SHA256SUMS'), `${digest}  ${target.archive}\n${digest}  ${target.archive}\n`);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow(`duplicate SHA256SUMS entry: ${target.archive}`);
    fs.writeFileSync(releaseFile(root, 'SHA256SUMS'), `${digest}  tspec-linux-x64-copy.tar.gz\n`);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('SHA256SUMS targets do not match manifest');
  });

  it('rejects a summary that omits a target or changes its digest', async () => {
    await runPackage(root);
    const summary = readReleaseJson(root, 'release-summary.json');
    summary.targets = [];
    writeReleaseJson(root, 'release-summary.json', summary);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('release summary targets are missing');
    writeReleaseJson(root, 'release-summary.json', {
      ...summary,
      targets: [{ asset: target.asset, archive: target.archive, packageSha256: '0'.repeat(64) }],
    });
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow(`release summary mismatch for ${target.asset}`);
  });

  it('rejects a manifest with an unexpected project, version, or graph interface', async () => {
    for (const [change, message] of [
      [(manifest: any) => { manifest.release.project = 'other-project'; }, 'expected torcho-spec'],
      [(manifest: any) => { manifest.release.productName = 'Other'; }, 'expected Torcho Spec'],
      [(manifest: any) => { manifest.release.command = 'other'; }, 'expected tspec'],
      [(manifest: any) => { manifest.release.version = ''; }, 'release manifest version is missing'],
      [(manifest: any) => { manifest.graph.entry = 'graph/other.mjs'; }, 'expected graph/org-task-graph.mjs'],
      [(manifest: any) => { manifest.graph.interfaceEntry = ''; }, 'expected graph/interface.json'],
      [(manifest: any) => { manifest.graph.installEntry = 'graph/other.mjs'; }, 'expected graph/org-task-graph.mjs'],
      [(manifest: any) => { manifest.graph.installSchemas = 'resources'; }, 'expected schemas'],
      [(manifest: any) => { manifest.graph.installLicense = 'NOTICE'; }, 'expected LICENSE'],
      [(manifest: any) => { manifest.graph.formatVersion = '3'; }, 'formatVersion is missing'],
    ] as const) {
      await runPackage(root);
      const manifest = readReleaseJson(root, 'release-manifest.json');
      change(manifest);
      writeReleaseJson(root, 'release-manifest.json', manifest);
      await expect(verifyReleasePackages({
        root,
        outputDir: path.join(root, 'release'),
        expectedTargets: [target],
      })).rejects.toThrow(message);
      fs.rmSync(root, { recursive: true, force: true });
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-release-'));
    }
  });

  it('rejects a manifest edited after the summary was written', async () => {
    await runPackage(root);
    const manifest = readReleaseJson(root, 'release-manifest.json');
    manifest.targets[0].packageSha256 = '0'.repeat(64);
    writeReleaseJson(root, 'release-manifest.json', manifest);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('release manifest digest mismatch');
  });

  it('rejects an unknown manifest schema version without reading older fields', async () => {
    await runPackage(root);
    const manifest = readReleaseJson(root, 'release-manifest.json');
    manifest.schemaVersion = 2;
    writeReleaseJson(root, 'release-manifest.json', manifest);
    await expect(verifyReleasePackages({
      root,
      outputDir: path.join(root, 'release'),
      expectedTargets: [target],
    })).rejects.toThrow('unsupported release manifest schemaVersion 2');
  });

  it('rejects duplicate assets and archives before packaging', async () => {
    createReleaseRoot(root);
    await expect(packageRelease({
      root,
      targets: [target, { ...target, asset: 'linux-x64', archive: 'tspec-other.tar.gz', libc: 'musl' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('duplicate release asset "linux-x64"');
    await expect(packageRelease({
      root,
      targets: [target, { ...target, asset: 'linux-other', archive: target.archive, libc: 'musl' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow(`duplicate release archive "${target.archive}"`);
  });

  it('fails when a selected CLI binary is missing', async () => {
    createReleaseRoot(root);
    await expect(packageRelease({
      root,
      targets: [{ ...target, asset: 'darwin-arm64', archive: 'tspec-darwin-arm64.tar.gz' }],
      version: '1.2.3',
      nodeRequirement: '>=22.20.0',
      outputDir: path.join(root, 'release'),
    })).rejects.toThrow('missing CLI binary');
  });

  it('rejects interface.json missing interfaceVersion or formatVersion without fallback', async () => {
    for (const [label, metadata, expectedField] of [
      ['interfaceVersion', { schemaVersion: 1, formatVersion: 3 }, 'interfaceVersion'],
      ['formatVersion', { schemaVersion: 1, interfaceVersion: 'org-task-graph-v3' }, 'formatVersion'],
    ] as const) {
      const caseRoot = path.join(root, `missing-${label}`);
      createReleaseRoot(caseRoot);
      fs.writeFileSync(
        path.join(caseRoot, 'dist-bin/graph/interface.json'),
        `${JSON.stringify(metadata, null, 2)}\n`
      );
      await expect(packageRelease({
        root: caseRoot,
        targets: [target],
        version: '1.2.3',
        nodeRequirement: '>=22.20.0',
        outputDir: path.join(caseRoot, 'release'),
        ...({ graphInterfaceVersion: 'org-task-graph-v3', graphFormatVersion: 3 } as Record<string, unknown>),
      })).rejects.toThrow(`graph interface metadata is incomplete (missing ${expectedField})`);
    }
  });

  it('exports ./org-task-graph from package.json and loads a read-only graph from dist', async () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
      exports?: Record<string, { types?: string; default?: string }>;
    };
    const graphExport = pkg.exports?.['./org-task-graph'];
    expect(graphExport).toEqual({
      types: './dist/core/org-task-graph.d.ts',
      default: './dist/core/org-task-graph.js',
    });
    const modulePath = path.resolve(graphExport!.default!);
    const typesPath = path.resolve(graphExport!.types!);
    expect(fs.existsSync(modulePath)).toBe(true);
    expect(fs.existsSync(typesPath)).toBe(true);

    const mod = await import(pathToFileURL(modulePath).href) as {
      ORG_TASK_GRAPH_FORMAT_VERSION: number;
      loadProjectedOrgTaskGraph: (input: {
        changeDir: string;
        sourcePath: string;
        mode: 'readonly';
      }) => Promise<{
        missing: boolean;
        graph?: {
          nodes: Array<{ id: string; handle?: string; state: string }>;
          edges: Array<{ fromTaskId: string; toTaskId: string; kind: string; resolved: boolean }>;
        };
      }>;
    };
    expect(mod.ORG_TASK_GRAPH_FORMAT_VERSION).toBe(3);
    expect(typeof mod.loadProjectedOrgTaskGraph).toBe('function');

    const changeDir = path.join(root, 'export-sample');
    fs.mkdirSync(changeDir, { recursive: true });
    const sourcePath = path.join(changeDir, 'tasks.org');
    const tasksContent = [
      '#+TITLE: Export Sample',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Root task',
      ':PROPERTIES:',
      ':ID: 11111111-1111-4111-8111-111111111111',
      ':HANDLE: root-task',
      ':END:',
      '',
      '* TODO Dependent task',
      ':PROPERTIES:',
      ':ID: 22222222-2222-4222-8222-222222222222',
      ':HANDLE: dependent-task',
      ':DEPENDS_ON: 11111111-1111-4111-8111-111111111111',
      ':END:',
      '',
    ].join('\n');
    fs.writeFileSync(sourcePath, tasksContent, 'utf8');

    const loaded = await mod.loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });
    expect(loaded.missing).toBe(false);
    expect(loaded.graph?.nodes.map((node) => [node.id, node.handle, node.state])).toEqual([
      ['11111111-1111-4111-8111-111111111111', 'root-task', 'TODO'],
      ['22222222-2222-4222-8222-222222222222', 'dependent-task', 'TODO'],
    ]);
    expect(loaded.graph?.edges).toEqual([
      expect.objectContaining({
        fromTaskId: '22222222-2222-4222-8222-222222222222',
        toTaskId: '11111111-1111-4111-8111-111111111111',
        kind: 'depends_on',
        resolved: true,
      }),
    ]);
    expect(fs.readFileSync(sourcePath, 'utf8')).toBe(tasksContent);
    expect(fs.readdirSync(changeDir)).toEqual(['tasks.org']);
  });

  it('loads the real bundled graph module from an isolated non-ASCII install dir and diagnoses missing/mismatched/schema-less copies', async () => {
    const repoRoot = path.resolve('.');
    const pkgVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version as string;
    const bundleRoot = path.join(root, 'real-bundle');
    const graphDir = path.join(bundleRoot, 'dist-bin/graph');
    fs.mkdirSync(graphDir, { recursive: true });
    fs.mkdirSync(path.join(bundleRoot, 'dist-bin'), { recursive: true });
    copyDirectory(path.join(repoRoot, 'schemas'), path.join(bundleRoot, 'schemas'));
    fs.copyFileSync(path.join(repoRoot, 'LICENSE'), path.join(bundleRoot, 'LICENSE'));
    fs.writeFileSync(path.join(bundleRoot, `dist-bin/tspec-${target.asset}`), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${pkgVersion}"; exit 0; fi\nexit 1\n`, { mode: 0o755 });

    const { stdout: buildOut } = await execFileAsync('bun', [
      '-e',
      [
        "import path from 'node:path';",
        'const [entry, outdir] = process.argv.slice(1);',
        "const r = await Bun.build({ entrypoints: [entry], target: 'node', format: 'esm', sourcemap: 'none', outdir, naming: 'org-task-graph.mjs' });",
        'if (!r.success) { for (const log of r.logs) console.error(log); process.exit(1); }',
        `const mod = await import(path.join(outdir, 'org-task-graph.mjs'));`,
        'console.log(JSON.stringify({ formatVersion: mod.ORG_TASK_GRAPH_FORMAT_VERSION }));',
      ].join('\n'),
      path.join(repoRoot, 'dist/core/org-task-graph.js'),
      graphDir,
    ]);
    const { formatVersion } = JSON.parse(buildOut.trim()) as { formatVersion: number };
    expect(formatVersion).toBe(3);
    const bundledModule = fs.readFileSync(path.join(graphDir, 'org-task-graph.mjs'), 'utf8');
    expect(bundledModule).not.toContain(repoRoot);
    fs.writeFileSync(
      path.join(graphDir, 'interface.json'),
      `${JSON.stringify({
        schemaVersion: 1,
        interfaceVersion: `org-task-graph-v${formatVersion}`,
        formatVersion,
      }, null, 2)}\n`,
    );

    const outputDir = path.join(bundleRoot, 'release');
    await packageRelease({
      root: bundleRoot,
      targets: [target],
      version: pkgVersion,
      nodeRequirement: '>=22.20.0',
      outputDir,
    });

    const installDir = path.join(root, 'install dir ü');
    fs.mkdirSync(installDir, { recursive: true });
    await execFileAsync('tar', ['-xzf', path.join(outputDir, target.archive), '-C', installDir]);
    fs.copyFileSync(path.join(outputDir, 'release-manifest.json'), path.join(installDir, 'RELEASE-MANIFEST.json'));
    const manifestPath = path.join(outputDir, 'release-manifest.json');

    const verified = await verifyInstalledModuleInChildProcess({
      installDir,
      cliEntry: 'tspec',
      version: pkgVersion,
      manifestPath,
      asset: target.asset,
    });
    expect(verified.graphModulePath).toBe(path.join(installDir, 'graph/org-task-graph.mjs'));
    expect(verified.graphInterface.releaseVersion).toBe(pkgVersion);

    const sampleProject = path.join(root, 'isolated project');
    const sampleChangeDir = path.join(sampleProject, 'tspec/changes/sample');
    fs.mkdirSync(sampleChangeDir, { recursive: true });
    const sampleTasksPath = path.join(sampleChangeDir, 'tasks.org');
    fs.writeFileSync(sampleTasksPath, [
      '#+TITLE: Sample',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
      '',
      '* TODO Alpha',
      ':PROPERTIES:',
      ':ID: 11111111-1111-4111-8111-111111111111',
      ':HANDLE: alpha',
      ':END:',
      '',
      '* TODO Beta',
      ':PROPERTIES:',
      ':ID: 22222222-2222-4222-8222-222222222222',
      ':HANDLE: beta',
      ':DEPENDS_ON: 11111111-1111-4111-8111-111111111111',
      ':END:',
      '',
    ].join('\n'));
    const decoyModule = 'throw new Error("decoy module loaded");\n';
    fs.mkdirSync(path.join(sampleProject, 'graph'), { recursive: true });
    fs.writeFileSync(path.join(sampleProject, 'graph', 'org-task-graph.mjs'), decoyModule);
    fs.mkdirSync(path.join(root, 'graph'), { recursive: true });
    fs.writeFileSync(path.join(root, 'graph', 'org-task-graph.mjs'), decoyModule);
    const { stdout: loadOut } = await execFileAsync(process.execPath, [
      '-e',
      [
        'const [modUrl, changeDir, sourcePath] = process.argv.slice(1);',
        'const mod = await import(modUrl);',
        "const res = await mod.loadProjectedOrgTaskGraph({ changeDir, sourcePath, mode: 'readonly' });",
        'console.log(JSON.stringify({ formatVersion: mod.ORG_TASK_GRAPH_FORMAT_VERSION, missing: res.missing, nodes: res.graph.nodes.length, edges: res.graph.edges.length }));',
      ].join('\n'),
      pathToFileURL(verified.graphModulePath).href,
      sampleChangeDir,
      sampleTasksPath,
    ], { cwd: sampleProject, env: { ...process.env, NODE_PATH: sampleProject } });
    expect(JSON.parse(loadOut.trim())).toEqual({ formatVersion: 3, missing: false, nodes: 2, edges: 1 });
    expect(fs.readdirSync(sampleChangeDir)).toEqual(['tasks.org']);

    const negativeCases: Array<{
      name: string;
      mutate: (copyDir: string) => void;
      expected: string;
    }> = [
      {
        name: 'missing-module',
        mutate: (copyDir) => fs.rmSync(path.join(copyDir, 'graph/org-task-graph.mjs')),
        expected: 'graph/org-task-graph.mjs is missing exact name org-task-graph.mjs',
      },
      {
        name: 'different-release-version',
        mutate: (copyDir) => {
          const interfacePath = path.join(copyDir, 'graph/interface.json');
          const data = JSON.parse(fs.readFileSync(interfacePath, 'utf8'));
          data.releaseVersion = '9.9.9';
          fs.writeFileSync(interfacePath, `${JSON.stringify(data, null, 2)}\n`);
        },
        expected: `graph interface releaseVersion is 9.9.9, expected ${pkgVersion}`,
      },
      {
        name: 'missing-graph-export',
        mutate: (copyDir) => fs.writeFileSync(path.join(copyDir, 'graph/org-task-graph.mjs'), 'export const incompatible = true;\n'),
        expected: 'installed graph module does not export loadProjectedOrgTaskGraph',
      },
      {
        name: 'missing-schema-yaml',
        mutate: (copyDir) => {
          const schemasDir = path.join(copyDir, 'schemas');
          for (const rel of fs.readdirSync(schemasDir, { recursive: true }) as string[]) {
            const full = path.join(schemasDir, rel);
            if (path.basename(full) === 'schema.yaml') fs.rmSync(full);
          }
        },
        expected: 'schemas does not contain any schema.yaml',
      },
      {
        name: 'missing-schemas-dir',
        mutate: (copyDir) => fs.rmSync(path.join(copyDir, 'schemas'), { recursive: true }),
        expected: 'schemas is missing exact name schemas',
      },
    ];

    for (const testCase of negativeCases) {
      const copyDir = path.join(root, `copy-${testCase.name}`);
      copyDirectory(installDir, copyDir);
      testCase.mutate(copyDir);
      if (process.platform === 'win32') {
        expect(fs.readFileSync(path.join(copyDir, 'tspec'))).toEqual(fs.readFileSync(path.join(installDir, 'tspec')));
      } else {
        const { stdout: cliVersion } = await execFileAsync(path.join(copyDir, 'tspec'), ['--version']);
        expect(cliVersion.trim()).toBe(pkgVersion);
      }
      await expect(verifyInstalledModuleInChildProcess({
        installDir: copyDir,
        cliEntry: 'tspec',
        version: pkgVersion,
        manifestPath,
        asset: target.asset,
      })).rejects.toThrow(testCase.expected);
    }
  }, process.platform === 'win32' ? 60_000 : 10_000);

  it('keeps binaries.yml build args, verify matrix, and upload checks aligned 1-to-1 with RELEASE_TARGETS', () => {
    const workflow = fs.readFileSync(path.resolve('.github/workflows/binaries.yml'), 'utf8');
    const declaredAssets = RELEASE_TARGETS.map((entry) => entry.asset);

    const matrixAssets = [...workflow.matchAll(/^\s*-\s*\{\s*asset:\s*([a-z0-9-]+),/gm)].map((match) => match[1]);
    expect(matrixAssets).toHaveLength(declaredAssets.length);
    expect(new Set(matrixAssets).size).toBe(declaredAssets.length);
    expect([...matrixAssets].sort()).toEqual([...declaredAssets].sort());

    const buildArgs = [...workflow.matchAll(/bun scripts\/binary\/build\.mjs\s+([^\n]+)/g)]
      .flatMap((match) => match[1].trim().split(/\s+/))
      .filter((token) => !token.startsWith('--'));
    expect(buildArgs).toHaveLength(declaredAssets.length);
    expect(new Set(buildArgs).size).toBe(declaredAssets.length);
    expect([...buildArgs].sort()).toEqual([...declaredAssets].sort());

    const releaseIdx = workflow.indexOf('bun scripts/binary/release-package.mjs --all');
    const verifyIdx = workflow.indexOf('bun scripts/binary/release-package.mjs --verify --all');
    const checksumIdx = workflow.indexOf('sha256sum --check SHA256SUMS');
    const manifestUploadIdx = workflow.indexOf('gh release upload "$tag" release-manifest.json release-summary.json');
    const sumsUploadIdx = workflow.indexOf('gh release upload "$tag" SHA256SUMS');
    expect(releaseIdx).toBeGreaterThan(-1);
    expect(verifyIdx).toBeGreaterThan(releaseIdx);
    expect(checksumIdx).toBeGreaterThan(verifyIdx);
    expect(manifestUploadIdx).toBeGreaterThan(checksumIdx);
    expect(sumsUploadIdx).toBeGreaterThan(manifestUploadIdx);
  });
});
