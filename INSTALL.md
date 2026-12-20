<!-- Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md. -->
# Installing atvault, including on a phone

Three things, in this order. The first is the one that blocks the phone.

## 1. Deploy `public/`

Mobile cannot use the development sign-in. That path relies on the OAuth
localhost exception, which needs something serving `public/` on `127.0.0.1` —
a phone has no way to do that. So a phone needs the hosted client, which needs
a domain.

atproto identifies a client by an HTTPS URL that serves its metadata, and a
plugin has no URL of its own. `public/` is laid out exactly as it is served, so
deploy it as-is:

```
public/index.html                  ->  https://cruftbox.com/atvault/
public/oauth/client-metadata.json  ->  https://cruftbox.com/atvault/oauth/client-metadata.json
public/oauth/callback.html         ->  https://cruftbox.com/atvault/oauth/callback.html
```

The development client uses the same paths on `127.0.0.1`, so there is one
arrangement to get right rather than two.

With [wisp.place](https://docs.wisp.place/cli), which hosts static sites out of
your own atproto repo:

```
npm install -g wispctl@latest
wispctl deploy brookie.blog --path ./public --site atvault
```

Any static host works too — Cloudflare Pages, Netlify, GitHub Pages, a directory
on a server you already run. Requirements are the same everywhere:

- **HTTPS**, with a real certificate.
- **Exact paths.** A redirect URI that does not match what the client document
  declares is refused, and the mismatch is not reported helpfully.
- `client-metadata.json` served as `application/json`. A host that sends
  `text/plain` will be rejected.

Those URLs live in `src/auth/config.ts` as `HOSTED`. Using a different domain
means editing that and `public/oauth/client-metadata.json` together — a test
fails if they drift apart.

Check it before going further:

```
scripts/check-hosting.sh                 # or: scripts/check-hosting.sh https://your.domain
scripts/probe-scope.sh hosted
```

`check-hosting.sh` verifies the things that fail *silently*: that the document is
reachable and served as JSON, that its `client_id` equals its own URL, that the
scope and redirect match the repo, that the callback page loads, and that the
published lexicons still match `lexicons/`.

The probe asks the authorization server whether it will accept the scope,
without involving a browser. A refused scope otherwise looks, from inside
Obsidian, exactly like a sign-in that silently did nothing.

## 2. Publish a release

Obsidian installs a plugin as three loose files, not as a repository, so a
release has to carry the built `main.js`:

```
npm test && npm run build
git tag 0.0.1 && git push --tags
```

The workflow in `.github/workflows/release.yml` builds, tests, checks the tag
against `manifest.json`, and attaches `main.js`, `manifest.json`, `styles.css`
and `versions.json`. A tag that disagrees with the manifest fails the build
rather than producing a release Obsidian will refuse to install.

## 3. Install it

### On a phone, and anywhere else — BRAT

[BRAT](https://github.com/TfTHacker/obsidian42-brat) installs plugins straight
from a GitHub repository, and works on iOS and Android where copying files by
hand mostly does not.

1. Community plugins → Browse → install **BRAT** → enable.
2. BRAT settings, **Add beta plugin**, paste the repository URL, such as
   `https://github.com/cruftbox/atvault`. If the repository is private, BRAT also
   needs a GitHub token with read access to it.
3. Enable **atvault** in Community plugins.

BRAT will offer updates as new releases are tagged.

### By hand, on a desktop

Copy `main.js`, `manifest.json` and `styles.css` into:

```
<vault>/.obsidian/plugins/atvault/
```

Then enable it in Community plugins. On iOS this is awkward enough that BRAT
exists for it.

## 4. Sign in on the phone

Settings → atvault → enter your handle → **Connect**. The system browser opens,
you authorise, and the callback page bounces back into Obsidian through
`obsidian://atvault-auth`. Obsidian's own window never navigates away from the
vault.

Each Obsidian vault holds its own plugin settings, so the phone signs in
separately and binds to a Space of its own accord. To put the phone on the same
Space as the desktop, pick that Space rather than creating one — it is the same
account, so it will be in the list.

## Still open

- **Verified live, in part.** Sign-in and sync work against a real PDS.
  Incremental sync over `listRepoOps`, naming a vault, the adaptive poll and the
  sync-state panel postdate that and are covered only by tests against a fake
  agent. Expect to find things.
- **Publish the lexicons after editing them.** `_lexicon.vault.cruftbox.com`
  resolves and the schemas are published, but publishing is a separate step from
  editing, so they drift. `scripts/check-hosting.sh` compares the two.
- **Not in the community plugin store**, deliberately. Submitting something
  whose every network path is unverified is how a notes plugin earns a
  reputation it cannot shed.
