#!/bin/sh
set -e

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "Running database migrations..."
  npx --no-install sequelize-cli db:migrate
fi

if [ "${RUN_DEMO_SEED:-false}" = "true" ]; then
  echo "Running idempotent demo seed..."
  node dist/scripts/seedDemo.js
fi

exec node dist/index.js
