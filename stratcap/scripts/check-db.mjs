#!/usr/bin/env node
// `npm run check:db [-- <jest arguments>]`: the checks that need Postgres, against a database this
// script starts and removes itself. It applies every migration to the empty database, fails if the
// result differs from what the models describe, then runs the suites listed as DB_SUITES in
// backend/jest.config.js. CI runs this same command.
//
// The children get this run's connection settings and nothing else from the caller's DB_*,
// DATABASE_URL or REDIS_URL, so they cannot reach any other database.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKSPACE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMAGE = 'postgres:15-alpine';
const LIFETIME_SECONDS = 1800;
const container = `stratcap-check-db-${randomBytes(4).toString('hex')}`;
const password = randomBytes(12).toString('hex');
const say = (text) => console.log(`check:db: ${text}`);
const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8' });

let child = null;
let removed = false;
const removeContainer = () => {
  if (removed) return;
  removed = true;
  docker('rm', '-f', container);
  say(`removed container ${container}`);
};
const stop = (code, reason) => {
  if (reason) console.error(`check:db: ${reason}`);
  removeContainer();
  process.exit(code);
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (child) process.kill(-child.pid, signal);
    stop(130, `stopped by ${signal}`);
  });
}

const step = (name, npmArgs, env) =>
  new Promise((resolve) => {
    say(name);
    // Its own process group, so that stopping this script stops npm and everything npm started.
    child = spawn('npm', npmArgs, { cwd: WORKSPACE, env, stdio: 'inherit', detached: true });
    child.on('error', (error) => stop(1, `could not run npm: ${error.message}`));
    child.on('exit', (code) => {
      child = null;
      if (code !== 0) stop(code ?? 1, `failed: ${name}`);
      resolve();
    });
  });

if (docker('info').status !== 0) {
  console.error('check:db: Docker is not running. This command starts its own Postgres in Docker: start Docker and run it again.');
  process.exit(2);
}

// The data lives in memory, the port is picked by Docker on loopback, and the container ends itself
// after LIFETIME_SECONDS, so even a run that is killed outright leaves nothing behind for long.
const started = docker(
  'run', '-d', '--rm', '--name', container, '-p', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data',
  '-e', `POSTGRES_PASSWORD=${password}`, '-e', 'POSTGRES_DB=stratcap_test',
  '--entrypoint', 'timeout', IMAGE, String(LIFETIME_SECONDS), 'docker-entrypoint.sh', 'postgres', '-c', 'fsync=off',
);
if (started.status !== 0) {
  console.error(`check:db: could not start ${IMAGE}: ${started.stderr.trim()}`);
  process.exit(2);
}
const port = docker('port', container, '5432/tcp').stdout.trim().split(':').pop();

// The image runs a first server on a socket only while it creates the database; asking over TCP
// answers only once the real one is up.
const deadline = Date.now() + 60_000;
while (docker('exec', container, 'pg_isready', '-q', '-h', '127.0.0.1', '-d', 'stratcap_test').status !== 0) {
  if (Date.now() > deadline) stop(2, `Postgres did not start within 60 seconds:\n${docker('logs', '--tail', '20', container).stderr}`);
  await new Promise((resolve) => setTimeout(resolve, 250));
}
say(`Postgres is up in container ${container} on 127.0.0.1:${port}`);

const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(DB_|DATABASE_URL$|REDIS_|NODE_ENV$)/.test(name)),
);
const masterKey = randomBytes(32).toString('hex');
const envFor = (database, nodeEnv) => ({
  ...inherited,
  NODE_ENV: nodeEnv,
  DB_HOST: '127.0.0.1',
  DB_PORT: port,
  DB_USER: 'postgres',
  DB_PASSWORD: password,
  DB_NAME: database,
  DB_SSL: 'false',
  DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${port}/${database}`,
  REDIS_URL: '',
  MASTER_ENCRYPTION_KEY: masterKey,
});

// What a database looks like, one line per column, enum and unique index. Column defaults, plain
// indexes and foreign keys are left out: they already differed when this check was written.
const SHAPE = `
  select 'column ' || table_name || '.' || column_name,
         case is_nullable when 'YES' then 'optional ' else 'required ' end || udt_name
           || coalesce('(' || character_maximum_length || ')', '') || coalesce('(' || numeric_precision || ',' || numeric_scale || ')', '')
    from information_schema.columns where table_schema = 'public' and table_name <> 'SequelizeMeta'
  union all
  select 'enum ' || t.typname, 'values ' || string_agg(e.enumlabel, ', ' order by e.enumlabel)
    from pg_type t join pg_enum e on e.enumtypid = t.oid group by t.typname
  union all
  select 'unique index on ' || tablename || ' ' || substring(indexdef from '\\(.*$'), 'present'
    from pg_indexes where schemaname = 'public' and tablename <> 'SequelizeMeta' and indexdef like 'CREATE UNIQUE INDEX%'`;
const shapeOf = (database) => {
  const asked = docker('exec', container, 'psql', '-U', 'postgres', '-d', database, '-At', '-F', '\t', '-c', SHAPE);
  if (asked.status !== 0) stop(1, `could not read the shape of ${database}: ${asked.stderr.trim()}`);
  return new Map(asked.stdout.trim().split('\n').map((line) => line.split('\t')));
};
const SYNC_MODELS = "const { sequelize } = require('./src/models'); sequelize.sync().then(() => sequelize.close());";

await step('apply every migration to the empty database', ['run', 'migrate', '-w', 'backend'], envFor('stratcap_test', 'production'));
const migrated = shapeOf('stratcap_test');

// The suites below build their tables from the models, so on their own they would pass with a
// migration that is missing or wrong. This compares what the two describe.
docker('exec', container, 'psql', '-q', '-U', 'postgres', '-c', 'create database stratcap_models_test');
await step(
  'create the tables the models describe, in a second database',
  ['exec', '-w', 'backend', '--', 'ts-node', '--transpile-only', '-e', SYNC_MODELS],
  envFor('stratcap_models_test', 'test'),
);
const modelled = shapeOf('stratcap_models_test');
const differences = [...new Set([...migrated.keys(), ...modelled.keys()])]
  .sort()
  .filter((name) => migrated.get(name) !== modelled.get(name))
  .map((name) => {
    if (!migrated.has(name)) return `${name}: in the models (${modelled.get(name)}), missing from the migrations`;
    if (!modelled.has(name)) return `${name}: in the migrations (${migrated.get(name)}), missing from the models`;
    return `${name}: ${migrated.get(name)} in the migrations, but ${modelled.get(name)} in the models`;
  });
if (differences.length > 0) {
  stop(1, `the migrations and the models describe different databases:\n  ${differences.join('\n  ')}\nAdd a migration or change the model until both describe the same thing.`);
}
say(`the migrations and the models describe the same ${migrated.size} columns, enums and unique indexes`);

await step(
  'run the database suites',
  ['exec', '-w', 'backend', '--', 'jest', '--runInBand', ...process.argv.slice(2)],
  { ...envFor('stratcap_test', 'test'), RUN_DB_TESTS: 'true' },
);
removeContainer();
