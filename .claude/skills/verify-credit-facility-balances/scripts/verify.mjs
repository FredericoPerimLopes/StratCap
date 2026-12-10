// Checks the credit facility balance rules. See ../SKILL.md.
// Usage: node verify.mjs [--self-test] [--out DIR]
// Exit 0: the model matches the code and exactly the known findings fail (or, with
// --self-test, every break is caught and the fix passes). 1: a result differs.
// 2: a tool or the model failed to run. 3: the code no longer matches the model.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL = join(SKILL, 'model');
const SPEC = 'CreditFacilityBalances';
const JAVA = 'java@temurin-21.0.13+9.0.LTS';
const TLA_VERSION = '1.7.4';
const TLA_SHA256 = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';

const args = process.argv.slice(2);
const selfTest = args.includes('--self-test');
const outAt = args.indexOf('--out');
const out = outAt >= 0 ? resolve(args[outAt + 1]) : mkdtempSync(join(tmpdir(), 'credit-facility-verify-'));
mkdirSync(out, { recursive: true });

const die = (code, message) => { console.error(message); process.exit(code); };
const run = (cmd, argv, opts = {}) => spawnSync(cmd, argv, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });

const root = run('git', ['rev-parse', '--show-toplevel'], { cwd: SKILL }).stdout.trim();
if (!root) die(2, 'Not inside the StratCap git checkout.');

// The coverage record lives in SKILL.md, so the skill and this script cannot disagree.
const skillText = readFileSync(join(SKILL, 'SKILL.md'), 'utf8');
const field = (name) => [...skillText.matchAll(new RegExp(`^${name}: (\\S+)$`, 'gm'))].map((m) => m[1]);
const [syncCommit] = field('sync-commit');
const covers = field('covers');
const known = new Set(field('known-finding'));

console.log(`results: ${out}`);

// 1. Has the covered code changed since the model was last confirmed against it?
if (!selfTest) {
  const diff = run('git', ['diff', '--name-only', syncCommit, '--', ...covers], { cwd: root });
  if (diff.status !== 0) console.log(`\nsync commit ${syncCommit} is not in this checkout: ${diff.stderr.trim()}`);
  else {
    const changed = diff.stdout.trim().split('\n').filter(Boolean);
    console.log(changed.length
      ? `\nchanged since sync commit ${syncCommit.slice(0, 12)} (read these against the model):\n  ${changed.join('\n  ')}`
      : `\nno covered file changed since sync commit ${syncCommit.slice(0, 12)}`);
  }
}

// 2. Does the code still read the way the model says?
console.log('\nanchors:');
const anchors = run(process.execPath, [join(SKILL, 'scripts', 'check-anchors.mjs'), root, join(MODEL, 'anchors.json')]);
process.stdout.write(anchors.stdout.split('\n').filter((l) => !l.startsWith('ok ')).map((l) => (l ? `  ${l}\n` : '')).join(''));
if (anchors.status !== 0) {
  die(3, '\nThe code no longer matches the model at the DRIFT lines above. TLC was not run: a result would describe code that no longer exists.');
}
console.log('  every anchor matches');

// 3. Tools: TLC from a pinned, checksummed jar; Java from mise, or $STRATCAP_FORMAL_JAVA.
const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'stratcap-formal');
const jar = join(cache, `tla2tools-${TLA_VERSION}.jar`);
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
if (!existsSync(jar) || sha(jar) !== TLA_SHA256) {
  mkdirSync(cache, { recursive: true });
  const part = `${jar}.part`;
  const got = run('curl', ['-fsSL', '-o', part, `https://github.com/tlaplus/tlaplus/releases/download/v${TLA_VERSION}/tla2tools.jar`]);
  if (got.status !== 0) die(2, `Could not download tla2tools ${TLA_VERSION}: ${got.stderr}`);
  if (sha(part) !== TLA_SHA256) die(2, `tla2tools ${TLA_VERSION} checksum mismatch; not using it.`);
  renameSync(part, jar);
}
let java = process.env.STRATCAP_FORMAL_JAVA ? [process.env.STRATCAP_FORMAL_JAVA] : null;
if (!java) {
  const mise = [process.env.MISE, 'mise', join(homedir(), '.local/bin/mise')].find((m) => m && run(m, ['--version']).status === 0);
  if (!mise) die(2, 'Needs mise (https://mise.jdx.dev) for Java, or STRATCAP_FORMAL_JAVA set to a Java 11+ binary.');
  if (run(mise, ['where', JAVA]).status !== 0 && run(mise, ['install', JAVA], { stdio: 'inherit' }).status !== 0) die(2, `mise could not install ${JAVA}.`);
  java = [mise, 'exec', JAVA, '--', 'java'];
}

// 4. TLC.
const baseSpec = readFileSync(join(MODEL, `${SPEC}.tla`), 'utf8');
const baseCfg = readFileSync(join(MODEL, `${SPEC}.cfg`), 'utf8');
const cfgRules = baseCfg.slice(baseCfg.search(/^INVARIANTS/m)).split('\n').slice(1).map((l) => l.trim()).filter((l) => l && !l.startsWith('\\*'));
const rules = cfgRules.filter((r) => r !== 'TypeOK');
const withRules = (list) => `${baseCfg.slice(0, baseCfg.search(/^INVARIANTS/m))}INVARIANTS\n${['TypeOK', ...list].map((r) => `  ${r}`).join('\n')}\n`;
let runs = 0;

function tlc(spec, cfg, workers) {
  const dir = join(out, `tlc-${String(++runs).padStart(2, '0')}`);
  mkdirSync(dir);
  writeFileSync(join(dir, `${SPEC}.tla`), spec);
  writeFileSync(join(dir, `${SPEC}.cfg`), cfg);
  const [cmd, ...pre] = java;
  const r = run(cmd, [...pre, '-XX:+UseParallelGC', '-cp', jar, 'tlc2.TLC', '-workers', String(workers),
    '-metadir', join(dir, 'states'), '-config', `${SPEC}.cfg`, `${SPEC}.tla`], { cwd: dir });
  const text = `${r.stdout}${r.stderr}`;
  writeFileSync(join(dir, 'tlc.out'), text);
  const broken = text.match(/Error: Invariant (\w+) is violated/)?.[1];
  if (broken) return { broken, text, file: join(dir, 'tlc.out') };
  // The total is the line that leaves nothing queued. Progress lines also count distinct states.
  const total = text.match(/([\d,]+) distinct states found, 0 states left on queue/)?.[1];
  if (total && /Model checking completed\. No error has been found/.test(text)) return { states: Number(total.replace(/,/g, '')).toLocaleString('en-US') };
  die(2, `TLC did not finish (see ${join(dir, 'tlc.out')}):\n${text.split('\n').filter((l) => /Error|error|Exception/.test(l)).slice(0, 12).join('\n')}`);
}

// A counterexample as steps, each with the variables it changed.
function steps(text) {
  const states = [];
  for (const block of text.split(/\nState \d+: /).slice(1)) {
    const [head, ...body] = block.split('\n');
    const vars = {};
    let name = null;
    for (const line of body) {
      if (!line.trim() || /^(Error|\d+ states generated|The )/.test(line)) break;
      const m = line.match(/^\/\\ (\w+) = (.*)$/);
      if (m) { name = m[1]; vars[name] = m[2].trim(); } else if (name) vars[name] += ` ${line.trim()}`;
    }
    states.push({ action: head.match(/^<(\w+)/)?.[1] ?? head, vars });
  }
  return states.map((s, i) => {
    if (i === 0) return '    start';
    const changed = Object.keys(s.vars).filter((k) => s.vars[k] !== states[i - 1].vars[k]);
    return `    ${i}. ${s.action}: ${changed.map((k) => `${k} = ${s.vars[k]}`).join('; ')}`;
  }).join('\n');
}

// Checks every rule: a broken rule is set aside and the rest checked again, and each
// broken rule's shortest counterexample comes from a one-worker run of it alone.
function checkAll(spec) {
  let left = [...rules];
  const broken = [];
  for (;;) {
    const r = tlc(spec, withRules(left), 'auto');
    if (!r.broken) return { broken, holding: left, states: r.states };
    if (r.broken === 'TypeOK') die(2, `TypeOK is violated: the model is wrong, not the code. See ${r.file}`);
    const shortest = tlc(spec, withRules([r.broken]), 1);
    broken.push({ rule: r.broken, file: shortest.file, path: steps(shortest.text) });
    left = left.filter((x) => x !== r.broken);
  }
}

const applyEdits = (edits, label) => edits.reduce((spec, [find, replace]) => {
  const count = spec.split(find).length - 1;
  if (count !== 1) die(2, `${label}: an edit matches the model ${count} times, not once. Update model/variants.json.\n  ${JSON.stringify(find)}`);
  return spec.replace(find, () => replace);
}, baseSpec);

if (selfTest) {
  const { breaks, fix } = JSON.parse(readFileSync(join(MODEL, 'variants.json'), 'utf8'));
  let failed = 0;
  console.log('\nbreaks (each must make its rule fail):');
  for (const b of breaks) {
    const r = tlc(applyEdits(b.edits, b.code), withRules([b.rule]), 'auto');
    const caught = r.broken === b.rule;
    if (!caught) failed++;
    console.log(`  ${caught ? 'caught' : 'MISSED'}  ${b.rule} <- ${b.code}`);
  }
  // `fix` is only there while a finding is open: the change that would end it.
  if (fix) {
    console.log(`\nfix (every rule must pass): ${fix.code}`);
    const fixed = checkAll(applyEdits(fix.edits, 'fix'));
    for (const b of fixed.broken) { failed++; console.log(`  FAIL ${b.rule}\n${b.path}`); }
    if (!fixed.broken.length) console.log(`  all ${rules.length} rules pass (${fixed.states} distinct states)`);
  }
  process.exit(failed ? 1 : 0);
}

console.log('\nTLC (bounds in model/CreditFacilityBalances.cfg):');
const result = checkAll(baseSpec);
let surprises = 0;
for (const rule of rules) {
  const b = result.broken.find((x) => x.rule === rule);
  if (!b) {
    if (known.has(rule)) surprises++;
    console.log(`  PASS  ${rule}${known.has(rule) ? '   <- a known finding now holds: was the code fixed? Confirm, then update SKILL.md' : ''}`);
    continue;
  }
  if (!known.has(rule)) surprises++;
  console.log(`  FAIL  ${rule}${known.has(rule) ? '   (known finding)' : '   <- NEW'}\n${b.path}\n    full trace: ${b.file}`);
}
console.log(`\n${result.states} distinct states checked with the passing rules.`);
console.log(surprises
  ? '\nThe result differs from SKILL.md. Read it with /statechart before deciding whether the code or the model is wrong.'
  : '\nAs expected: every rule holds except the known findings.');
process.exit(surprises ? 1 : 0);
