#!/bin/bash
# Ask the authorization server whether it will accept our space scope, without
# involving a browser.
#
# A refused scope redirects straight to the callback, which from inside Obsidian
# is indistinguishable from a sign-in that silently did nothing. This prints the
# server's actual reason.
#
# Usage: [AS=<authorization server>] scripts/probe-scope.sh [label]
#
# Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
# AS can be overridden, because the server that matters is the one named in
# your PDS's /.well-known/oauth-protected-resource, not necessarily this one.
# The probe uses the loopback client identity regardless of the label; it
# tests the scope, not the hosted client document.
AS="${AS:-https://spaces-alpha.host.bsky.network}"
# Read from the hosted client document rather than repeated here, because a
# probe of a scope the plugin no longer asks for is worse than no probe at all.
SCOPE=$(python3 -c "import json;print(json.load(open('$(dirname "$0")/../public/oauth/client-metadata.json'))['scope'])")
ENC=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$SCOPE")
CID="http://localhost/?redirect_uri=http%3A%2F%2F127.0.0.1%3A8765%2Foauth%2Fcallback.html&scope=$ENC"
CIDE=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$CID")
REQ=$(curl -s -X POST "$AS/oauth/par" -H 'content-type: application/x-www-form-urlencoded' \
  --data-urlencode "client_id=$CID" --data-urlencode "response_type=code" \
  --data-urlencode "redirect_uri=http://127.0.0.1:8765/oauth/callback.html" \
  --data-urlencode "code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM" \
  --data-urlencode "code_challenge_method=S256" --data-urlencode "state=probe-$1" \
  --data-urlencode "response_mode=fragment" --data-urlencode "scope=$SCOPE" 2>/dev/null \
  | python3 -c "import json,sys;print(json.load(sys.stdin).get('request_uri',''))" 2>/dev/null)
[ -z "$REQ" ] && { echo "PAR failed"; exit 0; }
LOC=$(curl -s -D - -o /dev/null \
  -H 'sec-fetch-site: cross-site' -H 'sec-fetch-mode: navigate' -H 'sec-fetch-dest: document' \
  -H 'accept: text/html' -H 'user-agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' \
  "$AS/oauth/authorize?client_id=$CIDE&request_uri=$REQ" 2>/dev/null | grep -i '^location:')
if [ -z "$LOC" ]; then echo "ACCEPTED: consent screen rendered"; exit 0; fi
echo "$LOC" | grep -o 'error_description=[^&]*' | python3 -c "import sys,urllib.parse;print('refused:', urllib.parse.unquote_plus(sys.stdin.read().strip().split('=',1)[1]))"
