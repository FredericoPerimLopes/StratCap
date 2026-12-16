#!/usr/bin/env node
// Fails when a doc names something that does not exist.
// Checked docs: every .md file at the repo root and every .md file under .claude/skills.
// Checked inside code spans and code blocks:
//   npm run <script> [-w <workspace>]   the script is in that package.json
//   a path from the repo root           the file or folder exists
//   cd <folder>                         the folder exists, from the repo root or from stratcap/
//                                       (not checked after a git clone in the same code block)
//   make                                there is a Makefile
//   a bare source file name             some file in the repo has that name
//   $S/<helper>                         the skill has that helper under scripts/
//   GET /api/…  (any method)            the route is in the access table; {id} stands for any segment
// Checked everywhere: the target of a relative markdown link exists.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const at = (...parts) => path.join(repo, ...parts);
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 << 20 })
  .split('\n')
  .filter((f) => f && fs.existsSync(at(f)));
const docs = files.filter((f) => /^[^/]+\.md$/.test(f) || /^\.claude\/skills\/.+\.md$/.test(f));
const baseNames = new Set(files.map((f) => path.basename(f)));
const topLevel = new Set(files.map((f) => f.split('/')[0]));

const scriptsOf = (workspace) => {
  const file = at('stratcap', workspace || '', 'package.json');
  return fs.existsSync(file) ? Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).scripts || {}) : null;
};

// The access table is the snapshot that tests/routePolicy.test.ts compares with the running app.
const routes = [...fs.readFileSync(at('stratcap/backend/tests/__snapshots__/routePolicy.test.ts.snap'), 'utf8')
  .matchAll(/"(GET|POST|PUT|PATCH|DELETE)\s+(\S+)\s+->/g)]
  .map(([, method, route]) => ({ method, match: new RegExp(`^${route.replace(/:[A-Za-z]+/g, '[^/]+')}/?$`) }));

const problems = [];
const isTemplate = (token) => /[<>$*…{}]/.test(token);

function checkCode(doc, line, code, cloned = false) {
  const say = (message) => problems.push(`${doc}:${line}: ${message}`);

  for (const [, test, script, workspace] of code.matchAll(/\bnpm (?:(test)|run ([\w:.-]+))(?:\s+(?:--\s+)?-w\s+([\w-]+))?/g)) {
    const scripts = scriptsOf(workspace);
    const name = test || script;
    const where = `stratcap/${workspace ? `${workspace}/` : ''}package.json`;
    if (!scripts) say(`\`-w ${workspace}\`: there is no ${where}`);
    else if (!scripts.includes(name)) say(`\`npm run ${name}\`: no such script in ${where}`);
  }

  for (const [, method, route] of code.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/(?:api\/|health|ready|metrics)[^\s'"`|,;)]*)/g)) {
    const plain = route.split('?')[0].replace(/\{[\w-]+\}/g, 'x');
    if (isTemplate(plain)) continue;
    if (!routes.some((r) => r.method === method && r.match.test(plain))) say(`\`${method} ${plain}\`: no such route in the access table`);
  }

  for (const [, dir] of code.matchAll(/(?:^|[;&|])\s*cd\s+([^\s;&|]+)/g)) {
    if (cloned || isTemplate(dir) || dir === '..' || dir === '-' || dir === '~') continue;
    if (![at(dir), at('stratcap', dir)].some((d) => fs.existsSync(d) && fs.statSync(d).isDirectory())) say(`\`cd ${dir}\`: no such folder`);
  }

  if (/(?:^|[;&|])\s*make\b/.test(code) && !baseNames.has('Makefile')) say('`make`: there is no Makefile');

  for (const [, helper] of code.matchAll(/\$S\/([\w.-]+)/g)) {
    const skill = doc.split('/').slice(0, 3).join('/');
    if (!fs.existsSync(at(skill, 'scripts', helper))) say(`\`$S/${helper}\`: ${skill}/scripts/${helper} does not exist`);
  }

  for (const raw of code.split(/[\s='"(),;]+/)) {
    const token = raw.replace(/[.:]+$/, '').replace(/:\d+(?:-\d+)?$/, '');
    if (!token || isTemplate(token) || /^[a-z]+:\/\//.test(token)) continue;
    if (token.includes('/')) {
      if (topLevel.has(token.split('/')[0]) && !fs.existsSync(at(token))) say(`\`${token}\`: no such file or folder`);
    } else if (/^[\w.@-]+\.(ts|tsx|js|cjs|mjs|sh|py|ya?ml)$/.test(token) && !baseNames.has(token)) {
      say(`\`${token}\`: no file with that name in the repo`);
    }
  }
}

for (const doc of docs) {
  let fenced = false;
  let cloned = false;
  fs.readFileSync(at(doc), 'utf8').split('\n').forEach((text, index) => {
    const line = index + 1;
    if (/^\s*```/.test(text)) { fenced = !fenced; cloned = false; return; }
    if (fenced) { cloned ||= /\bgit clone\b/.test(text); checkCode(doc, line, text, cloned); }
    else for (const [, span] of text.matchAll(/`([^`]+)`/g)) checkCode(doc, line, span);
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^([a-z]+:|#)/.test(target)) continue;
      const file = path.join(path.dirname(doc), target.split('#')[0]);
      if (!fs.existsSync(at(file))) problems.push(`${doc}:${line}: link to ${target}: ${file} does not exist`);
    }
  });
}

if (problems.length) {
  console.error(`${problems.length} reference(s) in docs point at nothing:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`ok: ${docs.length} docs name only scripts, files, helpers and routes that exist`);
