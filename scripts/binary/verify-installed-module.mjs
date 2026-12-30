import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const INSTALLED_GRAPH_MODULE = 'graph/org-task-graph.mjs';
export const INSTALLED_GRAPH_INTERFACE = 'graph/interface.json';
export const INSTALLED_SCHEMAS_DIR = 'schemas';
export const INSTALLED_LICENSE = 'LICENSE';
export const INSTALLED_MANIFEST = 'RELEASE-MANIFEST.json';

const REQUIRED_LAYOUT = Object.freeze([
  ['graph', 'directory'],
  [INSTALLED_GRAPH_MODULE, 'file'],
  [INSTALLED_GRAPH_INTERFACE, 'file'],
  [INSTALLED_SCHEMAS_DIR, 'directory'],
  [INSTALLED_LICENSE, 'file'],
]);

const SAMPLE_TASKS = [
  '#+TITLE: Release Sample Tasks',
  '#+STARTUP: num',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  '',
  '* TODO Sample root task',
  ':PROPERTIES:',
  ':ID: 11111111-1111-4111-8111-111111111111',
  ':HANDLE: sample-root-task',
  ':END:',
  '',
  '* TODO Sample dependent task',
  ':PROPERTIES:',
  ':ID: 22222222-2222-4222-8222-222222222222',
  ':HANDLE: sample-dependent-task',
  ':DEPENDS_ON: 11111111-1111-4111-8111-111111111111',
  ':END:',
  '',
].join('\n');

function checkInstalledCliWithoutNode(cliPath, version) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-installed-cli-'));
  try {
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === 'path') delete env[key];
    }
    const emptyPath = path.join(tempRoot, 'empty-path');
    const home = path.join(tempRoot, 'home');
    const projectDir = path.join(tempRoot, 'project 项目');
    fs.mkdirSync(emptyPath, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'tspec', 'changes', 'release-sample'), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, 'tspec', 'changes', 'release-sample', 'tasks.org'),
      SAMPLE_TASKS,
      'utf8'
    );
    env[pathKey] = emptyPath;
    env.HOME = home;
    env.USERPROFILE = home;
    env.XDG_CONFIG_HOME = path.join(tempRoot, 'config');
    env.XDG_DATA_HOME = path.join(tempRoot, 'data');
    env.TSPEC_TELEMETRY = '0';
    env.TSPEC_NO_UPDATE_CHECK = '1';
    env.NO_COLOR = '1';
    delete env.NODE_PATH;
    delete env.TSPEC_DIR;

    const nodeProbe = spawnSync('node', ['--version'], { env, encoding: 'utf8' });
    if (!nodeProbe.error) {
      throw new Error(
        `installed CLI check requires no Node.js on PATH, but node resolved to: ${nodeProbe.stdout.trim()}`
      );
    }
    if (nodeProbe.error.code !== 'ENOENT') {
      throw new Error(`could not confirm Node.js is absent from PATH: ${nodeProbe.error.message}`);
    }

    const run = (args) => {
      const result = spawnSync(cliPath, args, { cwd: projectDir, env, encoding: 'utf8' });
      if (result.error) {
        throw new Error(`installed CLI ${args.join(' ')} failed to start: ${result.error.message}`);
      }
      if (result.status !== 0) {
        throw new Error(
          `installed CLI ${args.join(' ')} exited ${result.status}: ${(result.stderr || result.stdout).trim()}`
        );
      }
      return result.stdout;
    };

    const reportedVersion = run(['--version']).trim();
    if (reportedVersion !== version) {
      throw new Error(`installed CLI reports version ${reportedVersion}, expected ${version}`);
    }

    const helpOutput = run(['--help', '--json']);
    let help;
    try {
      help = JSON.parse(helpOutput);
    } catch (error) {
      throw new Error(`installed CLI --help --json is not valid JSON: ${error.message}`);
    }
    if (!Array.isArray(help.commands) || help.commands.at(-1)?.code !== 'schemas_command') {
      throw new Error('installed CLI --help --json is incomplete');
    }

    const treeOutput = run(['task', 'tree', '--change', 'release-sample', '--json']);
    let tree;
    try {
      tree = JSON.parse(treeOutput);
    } catch (error) {
      throw new Error(`installed CLI task tree is not valid JSON: ${error.message}`);
    }
    const nodes = Array.isArray(tree.nodes)
      ? tree.nodes.map((node) => ({ handle: node.handle, state: node.state }))
      : [];
    const expectedNodes = [
      { handle: 'sample-root-task', state: 'TODO' },
      { handle: 'sample-dependent-task', state: 'TODO' },
    ];
    if (JSON.stringify(nodes) !== JSON.stringify(expectedNodes)) {
      throw new Error(
        `installed CLI task tree returned ${JSON.stringify(nodes)}, expected ${JSON.stringify(expectedNodes)}`
      );
    }
    return {
      versionExit: 0,
      version: reportedVersion,
      helpJsonExit: 0,
      helpCommands: help.commands.length,
      taskTreeExit: 0,
      taskTree: tree,
    };
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function assertString(value, label) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} is missing`);
}

function exactEntry(directory, name, label) {
  if (!fs.existsSync(directory)) throw new Error(`${label} is missing`);
  const entry = fs.readdirSync(directory).find((candidate) => candidate === name);
  if (!entry) throw new Error(`${label} is missing exact name ${name}`);
  const entryPath = path.join(directory, name);
  const stat = fs.lstatSync(entryPath);
  if (stat.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link: ${entryPath}`);
  return { entryPath, stat };
}

function assertExactRelativePath(root, relativePath, kind) {
  let directory = root;
  for (const name of relativePath.split('/')) {
    const { entryPath, stat } = exactEntry(directory, name, relativePath);
    directory = entryPath;
    if (name === relativePath.split('/').at(-1)) {
      if (kind === 'file' && !stat.isFile()) throw new Error(`${relativePath} is not a regular file`);
      if (kind === 'directory' && !stat.isDirectory()) throw new Error(`${relativePath} is not a directory`);
    }
  }
  return directory;
}

function assertResources(root) {
  const schemas = assertExactRelativePath(root, INSTALLED_SCHEMAS_DIR, 'directory');
  const entries = fs.readdirSync(schemas, { recursive: true });
  if (entries.length === 0) throw new Error('schemas directory is empty');
  for (const relativePath of entries) {
    const entryPath = path.join(schemas, relativePath);
    if (fs.lstatSync(entryPath).isSymbolicLink()) {
      throw new Error(`schemas must not contain symbolic links: ${entryPath}`);
    }
  }
  const schemaFiles = entries.filter((relativePath) => path.basename(relativePath) === 'schema.yaml');
  if (schemaFiles.length === 0) throw new Error('schemas does not contain any schema.yaml');
  return schemas;
}

function readInterface(root) {
  const interfacePath = assertExactRelativePath(root, INSTALLED_GRAPH_INTERFACE, 'file');
  let value;
  try {
    value = JSON.parse(fs.readFileSync(interfacePath, 'utf8'));
  } catch (error) {
    throw new Error(`graph interface is not valid JSON: ${error.message}`);
  }
  if (value.schemaVersion !== 1) throw new Error(`graph interface has unsupported schemaVersion ${value.schemaVersion}`);
  if (value.entry !== INSTALLED_GRAPH_MODULE) {
    throw new Error(`graph interface entry is ${value.entry}, expected ${INSTALLED_GRAPH_MODULE}`);
  }
  assertString(value.interfaceVersion, 'graph interface interfaceVersion');
  if (!Number.isInteger(value.formatVersion)) throw new Error('graph interface formatVersion is missing');
  assertString(value.releaseVersion, 'graph interface releaseVersion');
  assertString(value.nodeRequirement, 'graph interface nodeRequirement');
  if (value.installEntry !== INSTALLED_GRAPH_MODULE) {
    throw new Error(`graph interface installEntry is ${value.installEntry}, expected ${INSTALLED_GRAPH_MODULE}`);
  }
  if (value.installSchemas !== INSTALLED_SCHEMAS_DIR) {
    throw new Error(`graph interface installSchemas is ${value.installSchemas}, expected ${INSTALLED_SCHEMAS_DIR}`);
  }
  if (value.installLicense !== INSTALLED_LICENSE) {
    throw new Error(`graph interface installLicense is ${value.installLicense}, expected ${INSTALLED_LICENSE}`);
  }
  return value;
}

function assertManifestTarget(target, cliEntry, version, graphInterface) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) {
    throw new Error('release manifest has no target for the installed asset');
  }
  if (target.cliEntry !== cliEntry) {
    throw new Error(`release target cliEntry is ${target.cliEntry}, expected ${cliEntry}`);
  }
  if (target.graphModule !== INSTALLED_GRAPH_MODULE) {
    throw new Error(`release target graphModule is ${target.graphModule}, expected ${INSTALLED_GRAPH_MODULE}`);
  }
  if (target.graphInterface !== INSTALLED_GRAPH_INTERFACE) {
    throw new Error(`release target graphInterface is ${target.graphInterface}, expected ${INSTALLED_GRAPH_INTERFACE}`);
  }
  if (target.installedModule !== INSTALLED_GRAPH_MODULE) {
    throw new Error(`release target installedModule is ${target.installedModule}, expected ${INSTALLED_GRAPH_MODULE}`);
  }
  if (target.installedSchemas !== INSTALLED_SCHEMAS_DIR) {
    throw new Error(`release target installedSchemas is ${target.installedSchemas}, expected ${INSTALLED_SCHEMAS_DIR}`);
  }
  if (target.installedLicense !== INSTALLED_LICENSE) {
    throw new Error(`release target installedLicense is ${target.installedLicense}, expected ${INSTALLED_LICENSE}`);
  }
  if (target.releaseVersion !== version) {
    throw new Error(`release target releaseVersion is ${target.releaseVersion}, expected ${version}`);
  }
  if (target.interfaceVersion !== graphInterface.interfaceVersion) {
    throw new Error(
      `release target interfaceVersion is ${target.interfaceVersion}, expected ${graphInterface.interfaceVersion}`
    );
  }
  if (target.formatVersion !== graphInterface.formatVersion) {
    throw new Error(`release target formatVersion is ${target.formatVersion}, expected ${graphInterface.formatVersion}`);
  }
  if (target.nodeRequirement !== graphInterface.nodeRequirement) {
    throw new Error(
      `release target nodeRequirement is ${target.nodeRequirement}, expected ${graphInterface.nodeRequirement}`
    );
  }
}

export async function verifyInstalledModule({
  installDir,
  cliEntry,
  version,
  manifestPath,
  asset,
  importModule = true,
  checkCli = false,
}) {
  assertString(installDir, 'install directory');
  assertString(cliEntry, 'CLI entry');
  assertString(version, 'release version');
  const root = path.resolve(installDir);
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink()) throw new Error(`install directory must not be a symbolic link: ${root}`);
  if (!rootStat.isDirectory()) throw new Error(`install directory is not a directory: ${root}`);

  const cliPath = assertExactRelativePath(root, cliEntry, 'file');
  for (const [relativePath, kind] of REQUIRED_LAYOUT) {
    assertExactRelativePath(root, relativePath, kind);
  }
  const graphModulePath = path.join(root, INSTALLED_GRAPH_MODULE);
  const graphInterfacePath = path.join(root, INSTALLED_GRAPH_INTERFACE);
  const schemasPath = assertResources(root);
  const graphInterface = readInterface(root);
  if (graphInterface.releaseVersion !== version) {
    throw new Error(
      `graph interface releaseVersion is ${graphInterface.releaseVersion}, expected ${version}`
    );
  }
  if (asset !== undefined) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const target = manifest.targets?.find((entry) => entry.asset === asset);
    assertManifestTarget(target, cliEntry, version, graphInterface);
    if (manifest.graph?.installEntry !== INSTALLED_GRAPH_MODULE) {
      throw new Error(`release manifest graph installEntry is ${manifest.graph?.installEntry}, expected ${INSTALLED_GRAPH_MODULE}`);
    }
    if (manifest.graph?.installSchemas !== INSTALLED_SCHEMAS_DIR) {
      throw new Error(`release manifest graph installSchemas is ${manifest.graph?.installSchemas}, expected ${INSTALLED_SCHEMAS_DIR}`);
    }
    if (manifest.graph?.installLicense !== INSTALLED_LICENSE) {
      throw new Error(`release manifest graph installLicense is ${manifest.graph?.installLicense}, expected ${INSTALLED_LICENSE}`);
    }
  }
  const installedManifest = path.join(root, INSTALLED_MANIFEST);
  if (asset !== undefined) {
    if (!fs.existsSync(installedManifest)) throw new Error(`${INSTALLED_MANIFEST} is missing`);
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(installedManifest, 'utf8'));
    } catch (error) {
      throw new Error(`${INSTALLED_MANIFEST} is not valid JSON: ${error.message}`);
    }
    if (manifest.graph?.installEntry !== INSTALLED_GRAPH_MODULE) {
      throw new Error(
        `${INSTALLED_MANIFEST} graph installEntry is ${manifest.graph?.installEntry}, expected ${INSTALLED_GRAPH_MODULE}`
      );
    }
    if (manifest.graph?.installSchemas !== INSTALLED_SCHEMAS_DIR) {
      throw new Error(
        `${INSTALLED_MANIFEST} graph installSchemas is ${manifest.graph?.installSchemas}, expected ${INSTALLED_SCHEMAS_DIR}`
      );
    }
    if (manifest.graph?.installLicense !== INSTALLED_LICENSE) {
      throw new Error(
        `${INSTALLED_MANIFEST} graph installLicense is ${manifest.graph?.installLicense}, expected ${INSTALLED_LICENSE}`
      );
    }
  }
  if (importModule) {
    const moduleUrl = `${pathToFileURL(graphModulePath).href}?verify=${Date.now()}`;
    const module = await import(moduleUrl);
    if (typeof module.loadProjectedOrgTaskGraph !== 'function') {
      throw new Error('installed graph module does not export loadProjectedOrgTaskGraph');
    }
  }
  const cli = checkCli ? checkInstalledCliWithoutNode(cliPath, version) : undefined;
  return {
    installDir: root,
    cliPath,
    graphModulePath,
    graphInterfacePath,
    schemasPath,
    graphInterface,
    ...(cli ? { cli } : {}),
  };
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const installDir = argument('--install-dir');
  const cliEntry = argument('--cli');
  const version = argument('--version');
  if (!installDir || !cliEntry || !version) {
    console.error('Usage: verify-installed-module.mjs --install-dir <dir> --cli <name> --version <version> [--manifest <path> --asset <asset>] [--check-cli]');
    process.exit(2);
  }
  const manifestPath = argument('--manifest');
  const asset = argument('--asset');
  if ((manifestPath && !asset) || (!manifestPath && asset)) {
    console.error('--manifest and --asset must be supplied together');
    process.exit(2);
  }
  verifyInstalledModule({
    installDir,
    cliEntry,
    version,
    manifestPath,
    asset,
    checkCli: process.argv.includes('--check-cli'),
  }).then((result) => {
    console.log(`Verified installed module at ${result.graphModulePath}`);
    if (result.cli) {
      console.log(`Verified installed CLI without Node.js: --version exit ${result.cli.versionExit} (${result.cli.version})`);
      console.log(`Verified installed CLI without Node.js: --help --json exit ${result.cli.helpJsonExit} (${result.cli.helpCommands} commands)`);
      console.log(`Verified installed CLI without Node.js: task tree exit ${result.cli.taskTreeExit}`);
      console.log(`Installed task tree: ${JSON.stringify(result.cli.taskTree)}`);
    }
  }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
