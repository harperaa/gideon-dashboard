#!/usr/bin/env -S node --no-warnings --experimental-strip-types
// Removes your own test traffic from gideon's JSON event log (and rotated files).
// Shares its implementation with the dashboard's "Purge own test data" button.
//
//   node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs     # dry run
//   node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs --apply --writer-stopped
//
// --apply is refused unless --writer-stopped is passed: stop gideon first. With --confirmed,
// only what was confirmed in the dashboard is purged; a trigger must always pass it.
// See "Purging your own test data" in README.md.
import { runCli } from "../src/lib/purge/core.ts"

process.exitCode = await runCli(process.argv.slice(2), process.env, {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
})
