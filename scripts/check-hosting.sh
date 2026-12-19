#!/bin/bash
# Check that a deployed client document is one an authorization server will
# accept, before finding out through a sign-in that silently does nothing.
#
# Every failure here produces the same symptom in Obsidian — the browser opens,
# something goes wrong, and you are returned with no session and no explanation.
#
# Usage: scripts/check-hosting.sh [origin]
#   e.g. scripts/check-hosting.sh https://cruftbox.com/atvault
#
# Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
# The default origin keeps the client_id's path prefix (the fork is served
# under /atvault/, not at a domain root), and the _lexicon lookup falls back
# to nslookup where dig is not installed (Git Bash on Windows). Lexicon files
# are read as UTF-8 explicitly; Windows Python otherwise defaults to cp1252.
set -uo pipefail

ROOT="$(dirname "$0")/.."
LOCAL="$ROOT/public/oauth/client-metadata.json"
ORIGIN="${1:-$(python3 -c "
import json
u=json.load(open('$LOCAL'))['client_id']
print(u.removesuffix('/oauth/client-metadata.json'))
")}"

META="$ORIGIN/oauth/client-metadata.json"
fail=0
ok()   { printf '  ok    %s\n' "$1"; }
bad()  { printf '  FAIL  %s\n' "$1"; fail=1; }
warn() { printf '  warn  %s\n' "$1"; }

echo "checking $ORIGIN"

body=$(curl -sS --max-time 15 -w '\n%{http_code}\n%{content_type}' "$META" 2>/dev/null)
code=$(echo "$body" | tail -2 | head -1)
ctype=$(echo "$body" | tail -1)
doc=$(echo "$body" | sed '$d' | sed '$d')

served_ok=0
if [ "$code" != "200" ]; then
  bad "client metadata: HTTP ${code:-no response} at $META"
else
  served_ok=1
  ok "client metadata reachable"
  # atproto requires JSON here; a host serving it as text/plain is a silent refusal.
  case "$ctype" in
    application/json*) ok "served as application/json" ;;
    *)                 bad "content-type is '${ctype:-none}', must be application/json" ;;
  esac
fi

if [ "$served_ok" -eq 1 ]; then
python3 - "$doc" "$META" "$LOCAL" <<'PY'
import json, sys
served, url, local_path = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    d = json.loads(served)
except Exception as e:
    print(f"  FAIL  not valid JSON: {e}"); sys.exit(1)
local = json.load(open(local_path))

def ok(m):  print(f"  ok    {m}")
def bad(m): print(f"  FAIL  {m}"); globals().__setitem__('bad_seen', True)
bad_seen = False

# The client_id must be the URL the document is served from. A mismatch here is
# the single most common reason a client document is rejected.
if d.get('client_id') == url: ok("client_id matches its own URL")
else: bad(f"client_id is {d.get('client_id')!r}, must be {url!r}")

if d.get('scope') == local.get('scope'): ok("scope matches the repo")
else: bad(f"scope differs from public/oauth/client-metadata.json\n        served: {d.get('scope')}\n        repo:   {local.get('scope')}")

for uri in local.get('redirect_uris', []):
    if uri in d.get('redirect_uris', []): ok(f"redirect declared: {uri}")
    else: bad(f"redirect missing from served document: {uri}")

if d.get('dpop_bound_access_tokens') is True: ok("dpop_bound_access_tokens set")
else: bad("dpop_bound_access_tokens must be true")

sys.exit(1 if bad_seen else 0)
PY
[ $? -ne 0 ] && fail=1
fi

for uri in $(python3 -c "
import json; print(' '.join(json.load(open('$LOCAL'))['redirect_uris']))"); do
  rc=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "$uri" 2>/dev/null)
  if [ "$rc" = "200" ]; then ok "callback page reachable: $uri"
  else bad "callback page: HTTP ${rc:-no response} at $uri"; fi
done

# Lexicon resolution starts at DNS. Without it a consent screen may have no
# readable name for the space permission, and a write may fail validation.
AUTHORITY=$(python3 -c "
import json,sys
sys.path.insert(0,'$ROOT')
nsid='com.cruftbox.vault.space'
print('.'.join(reversed(nsid.split('.')[:-1])))
")
if command -v dig >/dev/null 2>&1; then
  txt=$(dig +short TXT "_lexicon.$AUTHORITY" 2>/dev/null | tr -d '\"')
else
  txt=$(nslookup -type=TXT "_lexicon.$AUTHORITY" 2>/dev/null | grep -o '"did=[^"]*"' | head -1 | tr -d '\"')
fi
if [ -z "$txt" ]; then
  warn "_lexicon.$AUTHORITY has no TXT record; lexicons will not resolve"
else
  ok "_lexicon.$AUTHORITY -> $txt"
  LEXDID="${txt#did=}"
  LEXPDS=$(curl -s --max-time 10 "https://plc.directory/$LEXDID" | python3 -c "
import json,sys
try:
    d=json.load(sys.stdin)
    # The service id is the stable handle here; the type string is verbose.
    print(next(s['serviceEndpoint'] for s in d.get('service',[]) if s.get('id') == '#atproto_pds'))
except Exception: print('')
" 2>/dev/null)
  if [ -z "$LEXPDS" ]; then
    warn "cannot resolve a PDS for $LEXDID"
  else
    # Publishing is a separate step from editing, so the repo and the published
    # schemas drift silently — and a collection whose schema is missing may be
    # refused at write time rather than at grant time.
    published=$(curl -s --max-time 15 "$LEXPDS/xrpc/com.atproto.repo.listRecords?repo=$LEXDID&collection=com.atproto.lexicon.schema&limit=100")
    python3 - "$published" "$ROOT" <<'PY2'
import json, sys, pathlib
published, root = sys.argv[1], pathlib.Path(sys.argv[2])
try:
    recs = {r['value']['id']: r['value'] for r in json.loads(published).get('records', [])}
except Exception:
    print("  warn  could not read published lexicons"); sys.exit(0)

drift = False
for path in sorted((root / 'lexicons').rglob('*.json')):
    local = json.loads(path.read_text(encoding="utf-8"))
    nsid = local['id']
    if nsid not in recs:
        print(f"  FAIL  {nsid} is not published"); drift = True
        continue
    # `$type` is stamped on at publish time and is not part of the schema.
    remote = {k: v for k, v in recs[nsid].items() if k != '$type'}
    if json.dumps(remote, sort_keys=True) == json.dumps(local, sort_keys=True):
        print(f"  ok    {nsid} published and current")
    else:
        print(f"  FAIL  {nsid} published but differs from the repo"); drift = True

if drift:
    print("        run: ATP_PASSWORD=<app-password> node scripts/publish-lexicons.mjs <handle>")
    sys.exit(1)
PY2
    [ $? -ne 0 ] && fail=1
  fi
fi

echo
if [ "$fail" -eq 0 ]; then
  echo "looks good. Next: scripts/probe-scope.sh hosted"
else
  echo "fix the failures above; a sign-in against this will fail silently."
fi
exit "$fail"
