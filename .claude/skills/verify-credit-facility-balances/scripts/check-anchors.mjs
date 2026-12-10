// Checks that the code still reads the way CreditFacilityBalances.tla describes it.
// Usage: node check-anchors.mjs <repo root> <anchors.json>. Exit 1 on any drift.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const [root, anchorsPath] = process.argv.slice(2);
const { anchors, writers } = JSON.parse(readFileSync(anchorsPath, 'utf8'));
const squash = (text) => text.replace(/\s+/g, ' ').trim();
const indentOf = (line) => line.length - line.trimStart().length;
let drift = 0;
const report = (ok, what) => {
  if (!ok) drift++;
  console.log(`${ok ? 'ok   ' : 'DRIFT'} ${what}`);
};

// The lines of one declaration: from the line that holds `scope` to the next line that
// starts a sibling declaration or closes the enclosing block.
function scopeRange(lines, scope) {
  const starts = lines.flatMap((line, i) => (line.includes(scope) ? [i] : []));
  if (starts.length !== 1) return { error: starts.length ? `"${scope}" appears ${starts.length} times` : `"${scope}" not found` };
  const start = starts[0];
  const indent = indentOf(lines[start]);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const at = indentOf(line);
    if (at < indent || (at === indent && /^[A-Za-z/@*]/.test(line.trimStart()))) { end = i; break; }
  }
  return { start, end };
}

const files = new Map();
const linesOf = (file) => {
  if (!files.has(file)) files.set(file, readFileSync(join(root, file), 'utf8').split('\n'));
  return files.get(file);
};

for (const anchor of anchors) {
  let lines;
  try { lines = linesOf(anchor.file); } catch { report(false, `${anchor.model}: ${anchor.file} is missing`); continue; }
  const range = scopeRange(lines, anchor.scope);
  if (range.error) { report(false, `${anchor.model}: in ${anchor.file}, ${range.error}`); continue; }
  const body = squash(lines.slice(range.start, range.end).join('\n'));
  const wrong = anchor.text.filter((t) => body.includes(squash(t)) === !!anchor.absent);
  report(wrong.length === 0, wrong.length === 0
    ? anchor.model
    : `${anchor.model}: ${anchor.file} ${anchor.scope.trim()} ${anchor.absent ? 'now contains' : 'no longer contains'}: ${wrong.join(' | ')}`);
}

const walk = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : path.endsWith('.ts') ? [path] : [];
});
const pattern = new RegExp(writers.pattern, 'g');
const counts = writers.allowed.map(() => 0);
const unexpected = [];
for (const path of walk(join(root, writers.dir))) {
  const file = relative(root, path);
  if (writers.exclude.some((prefix) => file.startsWith(prefix))) continue;
  const lines = linesOf(file);
  lines.forEach((line, i) => {
    if (!line.match(pattern)) return;
    const owner = writers.allowed.findIndex((a) => {
      if (a.file !== file) return false;
      const range = scopeRange(lines, a.scope);
      return !range.error && i >= range.start && i < range.end;
    });
    if (owner === -1) unexpected.push(`${file}:${i + 1}: ${line.trim()}`);
    else counts[owner]++;
  });
}
writers.allowed.forEach((a, k) => report(counts[k] === a.count,
  `credit writes in ${a.file} ${a.scope.trim()}: ${counts[k]}${counts[k] === a.count ? '' : ` (the model expects ${a.count})`}`));
report(unexpected.length === 0, unexpected.length === 0
  ? 'no other code writes a credit facility, drawdown or paydown row'
  : `code the model does not have writes a credit facility, drawdown or paydown row:\n      ${unexpected.join('\n      ')}`);

process.exit(drift ? 1 : 0);
