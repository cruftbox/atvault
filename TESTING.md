<!-- Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md. -->
# Testing atvault

Three levels, in increasing order of what they prove and what they cost to set up.

## 1. The engine, with no Obsidian and no network

```sh
npm install
npm test
```

45 tests. The interesting ones are `test/twodevice.test.ts`, which runs two
independent clients against one shared Space and asserts that concurrent edits
merge, renames keep their record identity, overlapping edits keep both versions,
and files that merely go missing are never deleted remotely.

## 2. The plugin, driving a real vault, against a Space that only exists in memory

No account, no network, no hosting. This is the fastest way to see the sync
engine act on real files.

```sh
npm run dev                      # rebuilds main.js on change
```

Then install it into a scratch vault — make a new vault first, not one you care
about:

```sh
VAULT=~/Documents/atvault-test
mkdir -p "$VAULT/.obsidian/plugins/atvault"
ln -sf "$PWD/main.js" "$PWD/manifest.json" "$VAULT/.obsidian/plugins/atvault/"
```

Open the vault, enable **atvault** in Settings → Community plugins (turn off
Restricted mode first), then run the command **"Developer: connect to an
in-memory space"**.

The status bar shows `atvault: idle`. Now try:

- Edit a note, wait ten seconds, watch it commit.
- Rename a note and confirm it stays one document rather than becoming two.
- Delete a note — that propagates. Quit Obsidian, delete a note from Finder,
  reopen — that does not, and the file comes back.

State lives in memory and dies on reload. That is deliberate: it is a fixture,
not a storage mode.

## 3. Against a real PDS

Sign-in needs a client identity. Two ways to get one.

### Without a domain, using the OAuth localhost exception

The spec lets an authorization server generate virtual client metadata for a
`http://localhost/` client, so nothing needs hosting. Serve the callback page
from any static server:

```sh
cd public && python3 -m http.server 8765
```

Then in plugin settings, turn on **Sign in without a domain**, confirm the port,
enter your handle, and press Connect. Your browser opens, you authorise, and the
page bounces back into Obsidian via `obsidian://atvault-auth`.

Two caveats. Redirect URIs must be loopback IPs — `127.0.0.1`, never the
hostname `localhost` — which is why the port page is served that way. And
servers are only *encouraged* to support this exception, so yours may refuse.

### With a domain, the way real users will do it

Deploy `public/` as-is, so that these URLs resolve:

- `https://cruftbox.com/atvault/oauth/client-metadata.json`
- `https://cruftbox.com/atvault/oauth/callback.html`

Any static host works. Then leave the development toggle off.

Note that everything written this way lands in your real repo as public records
under `com.cruftbox.vault.document`. Use a test account first.

## What none of this covers

- **Mobile.** The plugin is built Node-free specifically so it can run there, and
  that has never been verified on a device.
- **A second client.** Until the web viewer exists, "the same data in another
  application" is a claim, not a demonstration.
- **Spaces.** Everything today goes through the public-repo backend.
