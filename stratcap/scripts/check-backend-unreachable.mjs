#!/usr/bin/env node
// Fails when a file under backend/src or backend/scripts is not part of the backend: nothing that
// runs in production or from an npm script reaches it. Such files are deleted, not kept around.
//
// Roots, all read from the files that start something, so a new entry point needs no edit here:
//   - every file under src/scripts
//   - every path named in backend/package.json (main and scripts), nodemon.json, the Dockerfile
//     and docker-entrypoint.sh; dist/x.js stands for src/x.ts, and a folder for the .js/.cjs/.ts
//     files in it
//   - what sequelize-cli loads, per .sequelizerc: the config file, and the migrations and seeders
//     (the .js/.cjs/.ts files in those folders; sequelize-cli ignores any other file there)
//   - the type declarations (*.d.ts), which tsconfig includes without anything importing them
// A root and everything it imports, transitively, is reachable. Tests are not roots: a file that
// only tests import is unreachable. Tests themselves (*.test.ts, src/tests/) are not checked.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'backend');
const require = createRequire(path.join(backend, 'package.json'));
const ts = require('typescript');
const rel = (file) => path.relative(backend, file).split(path.sep).join('/');
const filesUnder = (dir) =>
  fs.existsSync(path.join(backend, dir))
    ? fs.readdirSync(path.join(backend, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => rel(path.join(entry.parentPath ?? entry.path, entry.name)))
    : [];

const isCode = (file) => /\.(c?js|ts)$/.test(file);
const problems = [];
const roots = new Set(filesUnder('src/scripts'));

// Paths named by whatever starts the backend.
const pkg = JSON.parse(fs.readFileSync(path.join(backend, 'package.json'), 'utf8'));
const starters = {
  'package.json': [pkg.main, ...Object.values(pkg.scripts)].join('\n'),
  'nodemon.json': fs.readFileSync(path.join(backend, 'nodemon.json'), 'utf8'),
  Dockerfile: fs.readFileSync(path.join(backend, 'Dockerfile'), 'utf8'),
  'docker-entrypoint.sh': fs.readFileSync(path.join(backend, 'docker-entrypoint.sh'), 'utf8'),
};
for (const [starter, text] of Object.entries(starters)) {
  for (const [, named] of text.matchAll(/(?<![\w/.-])(?:\.\/|(?:\/[\w.-]+)*\/backend\/)?((?:src|dist|scripts)\/[\w./-]+)/g)) {
    const source = named.replace(/\/$/, '').replace(/^dist\/(.*)\.js$/, 'src/$1.ts').replace(/^dist\//, 'src/');
    const found = fs.existsSync(path.join(backend, source))
      ? (fs.statSync(path.join(backend, source)).isDirectory() ? filesUnder(source).filter(isCode) : [source])
      : [];
    if (found.length === 0) problems.push(`${starter} names ${named}, but backend/${source} does not exist`);
    found.forEach((file) => roots.add(file));
  }
}

// What sequelize-cli loads. .sequelizerc resolves its paths against the working directory.
const cwd = process.cwd();
process.chdir(backend);
const sequelizerc = require(path.join(backend, '.sequelizerc'));
process.chdir(cwd);
roots.add(rel(sequelizerc.config));
for (const dir of [sequelizerc['migrations-path'], sequelizerc['seeders-path']]) {
  filesUnder(rel(dir)).filter((file) => isCode(file) && !file.endsWith('.d.ts')).forEach((file) => roots.add(file));
}

const isTest = (file) => file.endsWith('.test.ts') || file.startsWith('src/tests/');
const checked = [...filesUnder('src'), ...filesUnder('scripts')].filter((file) => !isTest(file));
checked.filter((file) => file.endsWith('.d.ts')).forEach((file) => roots.add(file));

const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')); } };
const { options } = ts.getParsedCommandLineOfConfigFile(path.join(backend, 'tsconfig.json'), {}, host);
const program = ts.createProgram({
  rootNames: [...roots].filter(isCode).map((file) => path.join(backend, file)),
  options: { ...options, noEmit: true },
});
const reachable = new Set([...roots, ...program.getSourceFiles().map((file) => rel(file.fileName))]);

const unreachable = checked.filter((file) => !reachable.has(file)).sort();
for (const file of unreachable) problems.push(`backend/${file} is not reachable from any entry point`);

if (problems.length > 0) {
  console.error(`${problems.length} problem(s) with backend entry points and files:`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error('Import an unreachable file from code that runs, or delete it (and any test that only covers it).');
  process.exit(1);
}
console.log(`ok: all ${checked.length} backend files under src/ and scripts/ are reachable from ${roots.size} entry points`);
