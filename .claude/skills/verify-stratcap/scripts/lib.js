// Shared code for the verify-stratcap helpers. Nothing here is called directly.
'use strict';
const fs = require('fs');
const net = require('net');
const http = require('http');
const https = require('https');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPTS = __dirname;
const REPO = path.resolve(SCRIPTS, '..', '..', '..', '..'); // <repo>/.claude/skills/verify-stratcap/scripts
const WORK = path.join(REPO, 'stratcap');
const FRONTEND = path.join(WORK, 'frontend');
const BACKEND = path.join(WORK, 'backend');

// Ports the user's own StratCap uses (the package defaults, and the local stack on this machine).
const DEV_PORTS = [3000, 5000, 8000, 5432];

// The backend seeds this admin when it starts in development mode (src/db/database.ts).
const SIGNIN = { email: 'verify@example.com', password: 'verify-password-1' };

// Who a helper can act as. `investor` is a viewer tied to one investor: what a limited partner gets.
const ROLES = ['admin', 'manager', 'analyst', 'viewer', 'investor'];
const account = (role) => (role === 'admin' ? SIGNIN : { email: `verify-${role}@example.com`, password: SIGNIN.password });

// Takes `--as <role>` out of argv and returns the role (admin when absent).
function takeRole(argv) {
  const i = argv.indexOf('--as');
  if (i === -1) return 'admin';
  const role = argv[i + 1];
  if (!ROLES.includes(role)) die(`--as needs one of: ${ROLES.join(', ')}`);
  argv.splice(i, 2);
  return role;
}

function die(message, code = 2) {
  console.error(message);
  process.exit(code);
}

function parseArgs(argv) {
  const out = { _: [] };
  const valued = new Set(['--name', '--pg-url', '--pg-image', '--chrome', '--cooling-off-hours']);
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (valued.has(t)) out[t.slice(2)] = argv[++i];
    else if (t.startsWith('--')) out[t.slice(2)] = true;
    else out._.push(t);
  }
  return out;
}

function run(cmd, args, options = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', ...options });
}

// ---- run folder ---------------------------------------------------------

function runDir(arg) {
  if (!arg) die('usage: <helper> "$RUN" …   (RUN is the folder that `launch` printed)');
  const dir = path.resolve(arg);
  const state = path.join(dir, 'instance', 'state.json');
  if (!fs.existsSync(state)) {
    die(`no instance in ${dir}: it was never launched, or cleanup already ran. Launch again with scripts/launch.`);
  }
  return dir;
}
const stateFile = (run) => path.join(run, 'instance', 'state.json');
const readState = (run) => JSON.parse(fs.readFileSync(stateFile(run), 'utf8'));
const writeState = (run, state) => fs.writeFileSync(stateFile(run), JSON.stringify(state, null, 2));

function log(run, command, output, exitCode) {
  const text = typeof output === 'string' ? output : JSON.stringify(output, null, 2);
  fs.appendFileSync(
    path.join(run, 'transcript.txt'),
    `[${new Date().toISOString()}] $ ${command}\n${String(text).trimEnd()}\n[exit ${exitCode}]\n\n`,
  );
}

// ---- HTTP ---------------------------------------------------------------

function request(url, { method = 'GET', headers = {}, body, timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const base = data === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) };
    const req = (url.startsWith('https') ? https : http).request(url, { method, headers: { ...base, ...headers }, timeout }, (res) => {
      let out = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out }));
    });
    req.on('timeout', () => req.destroy(new Error(`no answer after ${timeout} ms`)));
    req.on('error', reject);
    if (data !== undefined) req.write(data);
    req.end();
  });
}

async function signIn(state, role = 'admin') {
  return request(state.api.url + '/api/auth/login', { method: 'POST', body: account(role) });
}

// Signs in as the role and returns the token. The admin creates the role's account the first time it is asked for.
async function tokenFor(run, state, role = 'admin') {
  state.tokens = state.tokens || {};
  if (state.tokens[role]) return state.tokens[role];
  if (role !== 'admin') {
    const made = await request(state.api.url + '/api/auth/register', {
      method: 'POST',
      headers: { authorization: `Bearer ${await tokenFor(run, state, 'admin')}` },
      body: { ...account(role), firstName: 'Verify', lastName: role, role: role === 'investor' ? 'viewer' : role },
    });
    if (made.status >= 400 && !/already exists/.test(made.body)) {
      throw new Error(`the admin could not create the ${role} account (HTTP ${made.status}): ${made.body.slice(0, 200)}`);
    }
  }
  if (role === 'investor') {
    // No API route ties a login to an investor (the demo seed writes the column too), so this one write goes to the run's database.
    const rows = await sql(run, state, `update "Users" set investor_entity_id = (select min(id) from "InvestorEntities") where email = '${account(role).email}' returning investor_entity_id`);
    if (!rows[0]?.investor_entity_id) throw new Error('an investor login needs an investor to belong to, and there is none: run `seed` first, then repeat this call');
  }
  const answer = await signIn(state, role);
  const token = answer.status === 200 ? json(answer.body)?.data?.token : undefined;
  if (!token) throw new Error(`sign-in as ${role} failed (HTTP ${answer.status}): ${answer.body.slice(0, 200)}`);
  state.tokens[role] = token;
  writeState(run, state);
  return token;
}

// One call to the run's API, signed in as the role.
async function apiCall(run, state, method, apiPath, body, role = 'admin') {
  const token = await tokenFor(run, state, role);
  return request(state.api.url + apiPath, { method, body, headers: { authorization: `Bearer ${token}` } });
}

// ---- processes ----------------------------------------------------------

// Start time of a pid, so a helper can tell the process it started from a later one with the same pid.
function procStart(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    const r = run('ps', ['-o', 'lstart=', '-p', String(pid)]);
    return r.status === 0 ? r.stdout.trim() : null;
  }
}
const isAlive = (proc) => !!proc && procStart(proc.pid) === proc.start;

// ---- misc ---------------------------------------------------------------

function freePort(exclude = DEV_PORTS) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => (exclude.includes(port) ? resolve(freePort(exclude)) : resolve(port)));
    });
  });
}

async function until(check, timeoutMs, label) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const ok = await check().catch(() => false);
    if (ok) return true;
    if (Date.now() > end) throw new Error(`gave up waiting for ${label} after ${Math.round(timeoutMs / 1000)} s`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

function prerequisites(modules) {
  const problems = [];
  if (parseInt(process.versions.node, 10) < 18) problems.push(`Node 18 or later is needed; this is ${process.versions.node}`);
  if (!fs.existsSync(path.join(BACKEND, 'src', 'index.ts'))) problems.push(`this is not a StratCap checkout: ${BACKEND}/src/index.ts not found`);
  for (const m of modules) {
    if (!fs.existsSync(path.join(WORK, 'node_modules', m))) problems.push(`stratcap/node_modules/${m} is missing: run \`npm ci\` in ${WORK}`);
  }
  return problems;
}

// Rows straight from the run's own database: a second view of what the API reports.
function sql(run, state, text) {
  return new Promise((resolve, reject) => {
    const { Client } = require(path.join(WORK, 'node_modules', 'pg'));
    const client = new Client({ host: state.pg.host, port: state.pg.port, user: state.pg.user, password: state.pg.password, database: state.pg.database });
    client.connect().then(() => client.query(text)).then((r) => resolve(r.rows)).catch(reject).finally(() => client.end());
  });
}

function json(body) {
  try { return JSON.parse(body); } catch { return body; }
}

function show(result, max = 4000) {
  const body = result.body.length > max ? result.body.slice(0, max) + `\n… (${result.body.length} chars in total)` : result.body;
  let text = body;
  try { text = JSON.stringify(JSON.parse(body), null, 2); } catch { /* not JSON */ }
  return `HTTP ${result.status}\n${text}`;
}

module.exports = {
  SCRIPTS, REPO, WORK, FRONTEND, BACKEND, DEV_PORTS, SIGNIN, ROLES, account, takeRole,
  die, parseArgs, run, runDir, readState, writeState, log,
  request, signIn, tokenFor, apiCall, procStart, isAlive, freePort, until, prerequisites, sql, json, show,
};
