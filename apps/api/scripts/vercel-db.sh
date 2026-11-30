#!/bin/sh
# Runs on Vercel after the API build. Only production builds touch the
# database: previews have no DATABASE_URL and must not migrate production.
set -e
if [ "$VERCEL_ENV" = "production" ]; then
  npx prisma migrate deploy
  npx ts-node --transpile-only prisma/seed.ts
else
  echo "Skipping migrate and seed for VERCEL_ENV=${VERCEL_ENV:-unset}"
fi
