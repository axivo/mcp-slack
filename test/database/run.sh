#!/usr/bin/env bash
# Runs the database tests on a throwaway local Supabase, then removes it.
# Use `npm run test:database`, it needs Docker and the Supabase CLI.
set -euo pipefail
# The ports are fixed, so a second run stops while the first one is at work.
lock="${TMPDIR:-/tmp}/mcp-slack-dbtest.lock"
if ! mkdir "$lock" 2>/dev/null; then
  echo "A database test run holds $lock, remove it when none is running" >&2
  exit 1
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/dbtest.XXXXXX")
name="dbtest-$(basename "$work" | tr -cd 'A-Za-z0-9' | tail -c 6)"
started=
cleanup() {
  [ -z "$started" ] || supabase stop --no-backup --workdir "$work" </dev/null >/dev/null 2>&1 || true
  rm -rf "$work" "$lock"
}
trap cleanup EXIT
supabase init --workdir "$work" </dev/null >/dev/null
# Own project id and ports, so no command can reach the shared stack.
sed -i.bak -E "s/\"project_id\": \"[^\"]*\"/\"project_id\": \"$name\"/; s/543([0-9]{2})/563\1/g; s/8083/8583/g" \
  "$work/supabase/config.jsonc"
grep -q "\"$name\"" "$work/supabase/config.jsonc" && grep -q 56322 "$work/supabase/config.jsonc"
started=1
supabase start --workdir "$work" \
  -x studio,imgproxy,edge-runtime,logflare,vector,storage-api,mailpit,postgres-meta,supavisor \
  </dev/null >/dev/null 2>&1
# The local default login of a new stack, on this computer only.
printf '%s' '{"database":{"host":"127.0.0.1","port":56322,"name":"postgres","user":"postgres","password":"postgres","schema":"slack"}}' \
  >"$work/test.json"
export SLACK_TEST_CONFIG="$work/test.json"
export SLACK_TEST_API_URL=http://127.0.0.1:56321
SLACK_TEST_API_KEY=$(supabase status --workdir "$work" -o env </dev/null 2>/dev/null |
  sed -n 's/^PUBLISHABLE_KEY="\(.*\)"/\1/p')
export SLACK_TEST_API_KEY
[ -n "$SLACK_TEST_API_KEY" ]
node --test --test-concurrency=1 'test/database/*.test.ts'
