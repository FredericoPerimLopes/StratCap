#!/usr/bin/env node
// Fails when a file under src/ is not part of the app, i.e. nothing reachable from src/main.tsx
// imports it. Unused files still get read and copied, so they are deleted rather than kept around.
// Tests and their helpers (src/__tests__, *.test.ts(x), src/setupTests.ts) are exempt.
import { readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rel = (file) => relative(root, file).split('\\').join('/');

const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')); } };
const config = ts.getParsedCommandLineOfConfigFile(join(root, 'tsconfig.build.json'), {}, host);
const program = ts.createProgram({ rootNames: config.fileNames, options: config.options });
const reachable = new Set(program.getSourceFiles().map((f) => rel(f.fileName)));

const isTestFile = (file) =>
  file.startsWith('src/__tests__/') || /\.test\.tsx?$/.test(file) || file === 'src/setupTests.ts';

const sources = readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
  .map((entry) => rel(join(entry.parentPath ?? entry.path, entry.name)));

const unreachable = sources.filter((file) => !isTestFile(file) && !reachable.has(file)).sort();

if (unreachable.length > 0) {
  console.error(`${unreachable.length} file(s) under src/ are not reachable from src/main.tsx:`);
  for (const file of unreachable) console.error(`  ${file}`);
  console.error('Import them from the app, or delete them.');
  process.exit(1);
}
console.log(`ok: all ${sources.filter((f) => !isTestFile(f)).length} source files are reachable from src/main.tsx`);
