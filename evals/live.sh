#!/bin/sh
# Rerun the live eval end to end, in batches, and rebuild the report.
#
# A single run of all 40 intents against the deployment takes longer than one
# command may last, so this walks the intents in batches of BATCH (8 by default),
# then merges every recorded row into eval-summary.md, eval-report.json and
# evals/live-report.md.
#
#   npm run eval:live                                  # against the deployed link
#   BASE=https://your-host npm run eval:live           # against any deployment
#   BATCH=4 npm run eval:live                          # smaller batches
#
# What it does not do: it does not change the app, and it does not edit the
# README. If the numbers move, the README is now wrong and that is a human
# decision, not a script's.
set -e

BASE=${BASE:-https://twiggy-genie-lilac-kappa.vercel.app}
BATCH=${BATCH:-8}
TOTAL=${TOTAL:-40}

echo "live eval: $TOTAL intents against $BASE, $BATCH per batch"

from=0
while [ "$from" -lt "$TOTAL" ]; do
  if [ -n "$DRY_RUN" ]; then
    echo "BASE=$BASE EVAL_FROM=$from EVAL_LIMIT=$BATCH node evals/run.js"
  else
    BASE="$BASE" EVAL_FROM="$from" EVAL_LIMIT="$BATCH" node evals/run.js
  fi
  from=$((from + BATCH))
done

if [ -n "$DRY_RUN" ]; then
  echo "BASE=$BASE MERGE=1 node evals/run.js"
  exit 0
fi

BASE="$BASE" MERGE=1 node evals/run.js
echo "report rebuilt: eval-summary.md, eval-report.json, evals/live-report.md"
