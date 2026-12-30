// Entry point of the standalone `tspec` binary built by build.mjs. The
// binary has no package directory on disk, so the built-in schemas and
// instruction pages are embedded at build time and written to real
// directories before the CLI runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
import { getGlobalDataDir } from '../../dist/core/global-config.js';
import { setPackageSchemasDir } from '../../dist/core/artifact-graph/resolver.js';
import { setBuiltinInstructionSourceRoot } from '../../dist/commands/instruction-pages.js';
import { markStandaloneBinary } from '../../dist/core/version-check.js';

// Replaced by build.mjs with { hash, files: { 'relative/path': 'text' } }.
const embeddedSchemas = TSPEC_EMBEDDED_SCHEMAS;
const embeddedInstructions = TSPEC_EMBEDDED_INSTRUCTIONS;

// Checked on every start, so a copy someone edited or partly deleted is
// replaced instead of breaking the CLI until they find and remove it.
function isIntact(dir, files) {
  try {
    return Object.entries(files).every(
      ([relativePath, content]) => fs.readFileSync(path.join(dir, relativePath), 'utf8') === content
    );
  } catch {
    return false;
  }
}

function writeFiles(dir, files) {
  for (const [relativePath, content] of Object.entries(files)) {
    const file = path.join(dir, relativePath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return dir;
}

// Keyed by content and created only by an atomic rename of a fully written
// copy, so concurrent first runs never see a half-written directory.
function extractToDataDir(embedded, cacheName) {
  const dir = path.join(getGlobalDataDir(), cacheName, embedded.hash);
  if (isIntact(dir, embedded.files)) return dir;

  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const tmp = writeFiles(fs.mkdtempSync(`${dir}.tmp-`), embedded.files);
  if (fs.existsSync(dir)) {
    // A rename cannot replace a non-empty directory, so move the damaged
    // copy aside first. Another process may already have done it.
    try {
      fs.renameSync(dir, `${tmp}-stale`);
    } catch {}
    fs.rmSync(`${tmp}-stale`, { recursive: true, force: true });
  }
  try {
    fs.renameSync(tmp, dir);
  } catch (error) {
    fs.rmSync(tmp, { recursive: true, force: true });
    // Another process finished first; its copy is identical.
    if (!isIntact(dir, embedded.files)) throw error;
  }
  return dir;
}

function extract(embedded, cacheName, tempPrefix) {
  try {
    return extractToDataDir(embedded, cacheName);
  } catch {
    // Read-only home, locked-down CI: use a private copy for this run only.
    const dir = writeFiles(fs.mkdtempSync(path.join(os.tmpdir(), tempPrefix)), embedded.files);
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }
}

markStandaloneBinary(process.execPath);

let schemasDir;
setPackageSchemasDir(() => {
  try {
    schemasDir ??= extract(embeddedSchemas, 'binary-schemas', 'tspec-schemas-');
  } catch (error) {
    throw new Error(`Could not write the built-in schemas to disk: ${error.message}`);
  }
  return schemasDir;
});

let instructionsDir;
setBuiltinInstructionSourceRoot(() => {
  try {
    instructionsDir ??= extract(embeddedInstructions, 'binary-instructions', 'tspec-instructions-');
  } catch (error) {
    throw new Error(`Could not write the built-in instruction pages to disk: ${error.message}`);
  }
  return instructionsDir;
});

// Bun's compiled-binary console writes synchronously and drops everything past
// 64 KiB once the stream handle is non-blocking, while stream.write drains fully.
console.log = (...args) => {
  process.stdout.write(`${format(...args)}\n`);
};
console.error = (...args) => {
  process.stderr.write(`${format(...args)}\n`);
};
console.warn = (...args) => {
  process.stderr.write(`${format(...args)}\n`);
};

// No runCli() call: process.argv[1] and import.meta.url are both fixed at
// build time to the same virtual path, so the CLI's "run when executed
// directly" check always fires, whatever the user renames the binary to.
await import('../../dist/cli/index.js');
