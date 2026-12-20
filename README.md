<!-- Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md. -->
# atvault

This is a fork of [abcbrookie/atvault](https://github.com/abcbrookie/atvault),
originally written by [abcbrookie](https://github.com/abcbrookie/). The original
was built against the atproto Spaces alpha. This fork updates it to work with
the Spaces public beta, which made small changes to the API: creating and
listing spaces now use different method names, parameters and responses. Every
difference from the original is listed in `CHANGES-FORK.md`.

## Running your own copy

This build is wired to the fork author's infrastructure. Signing in goes through
an OAuth client hosted at `https://cruftbox.com/atvault/`, and every record and
space type is named under `com.cruftbox.vault.*`, whose schemas resolve through
DNS on `cruftbox.com`. Used unchanged, your notes would depend on a domain and
schemas you do not control. To run your own copy you need:

1. **A domain where you can host static files over HTTPS** with a real
   certificate. Change `HOSTED` in `src/auth/config.ts`, and `client_id`,
   `client_uri` and `redirect_uris` in `public/oauth/client-metadata.json`, to
   your URLs. Deploy `public/` so that `client-metadata.json` is served as
   `application/json` at exactly the URL in its own `client_id`. A test fails if
   the code and the metadata disagree.
2. **Your own schema authority.** Change `AUTHORITY` in `src/model/nsids.ts` to
   a reversed domain you control, rename the files under `lexicons/` to match
   (only their `id` and the space type's `collections` change), and update the
   `scope` in `public/oauth/client-metadata.json`. The tests check that the
   scope and the code agree.
3. **Proof that the authority is yours.** Add a DNS TXT record at
   `_lexicon.<authority domain>` containing `did=<your DID>`, then publish the
   schemas to your account with
   `ATP_PASSWORD=<app-password> node scripts/publish-lexicons.mjs <your handle>`.
   The script prints the exact record it expects.
4. **A PDS that supports the Spaces public beta.** Run
   `AS=<your authorization server> scripts/probe-scope.sh` to check that it
   accepts the permission scope, and `scripts/check-hosting.sh <your origin>` to
   check the hosting, DNS record and published schemas together.
5. **Your own releases.** Build from your own repository and install with BRAT
   from there, as described in [INSTALL.md](INSTALL.md).

Your notes live in an atproto Space. Obsidian is one client for it.

## The idea

Obsidian keeps your notes as markdown files in a folder. They are already yours,
and that is most of the problem solved. What is missing is reach: to read them on
your phone you need Obsidian Sync, or Dropbox, or git, and to read them from
anything that is not Obsidian you need it running on the same disk.

A Space closes that gap without giving the notes away. They become records in
storage attached to your own atproto account, so they sync between your devices,
and any client you authorise can read them. Nothing owns them on the way past.

A note is a record. `Books/The Dispossessed.md` is not a file; it is a record
whose `path` field happens to look like one. Folders are a projection of those
strings, which is why the protocol never has to know what a folder is.

<p align="center">
  <img src="docs/images/atvault-desktop.png" alt="A note in Obsidian on Windows" height="400">
  <img src="docs/images/atvault-phone.jpg" alt="The same note in Obsidian on iPhone" height="400">
</p>

<p align="center"><em>The same note on Windows and on iPhone, synced through a Space.</em></p>

## Using it

Install through [BRAT](https://github.com/TfTHacker/obsidian42-brat), or copy
`main.js`, `manifest.json` and `styles.css` from a release into
`<your vault>/.obsidian/plugins/atvault/`. Full steps, including on a phone, are
in [INSTALL.md](INSTALL.md).

Then, in **Settings**, **atvault**:

1. Enter your handle and choose **Connect**. Your browser opens to authorise the
   vault, and sends you back when you approve.
2. Choose **Create new** to make a Space for this vault, or pick an existing one
   if this is a second device. Nothing syncs until you choose.
3. Give the vault a name, so several are told apart.

After that it syncs on its own. The **Sync** section of the same settings pane
shows what it is doing, what it last failed at, and how much is waiting.

## What it sends, and where

| Host | When | Why |
|---|---|---|
| Your PDS | Continuously, once connected | Your notes. This is the point of the plugin. |
| `public.api.bsky.app` | Signing in | Resolving your handle to an account. A webview cannot do DNS, so this is delegated. |
| `typeahead.waow.tech` | Typing in the handle field | Completing handles. The only call here that is not required. Turn it off under **Suggest handles while signing in**. |

No telemetry, no analytics, no error reporting. Your notes go to your own
account and nowhere else.

## Status

The sync core is built and tested. There is no network backend yet, so the
plugin loads inert and reports "not connected".

| Layer | State |
|---|---|
| Three-way merge | done |
| Reconciler (rename, delete, conflict, fork) | done |
| Sync engine over a backend port | done |
| Debounced batching write queue | done |
| `VaultSession` over vault, backend and host ports | done |
| Obsidian vault adapter and plugin entry | done |
| `PublicRepoBackend` over `com.atproto.repo.*` | done |
| OAuth via `@atcute/oauth-browser-client` | done, works against a live PDS |
| `SpacesBackend` over `com.atproto.space.*` | done; this fork ports it to the Spaces public beta, and creating a space, publishing and pulling work live |
| Incremental sync over `listRepoOps` | done, untested against a live PDS |
| Sync only `.md` and `.txt` (this fork) | done; other files stay local |
| Attachments as blobs | done; in this fork only `.txt` uses it |
| Lazy fetch for large attachments | done; in this fork only applies to `.txt` over 5 MB |
| Inline-to-blob spill for large text | schema only |
| Naming a vault | done; lexicon published under `com.cruftbox.vault.info` |
| Sync-state UI | done |
| Sharing a vault | not started |
| Mount points and migration | not started |

`npm test` · `npm run build` · `npm run dev`

Installing it, including on a phone: [INSTALL.md](INSTALL.md).

## Decisions

Recorded because they were expensive to reach and cheap to forget.

**Nothing syncs until somewhere is chosen.** Signing in does not start
publishing. A space URI being absent used to mean "use the public repo", which
made world-readable records the default for anyone who installed this on a vault
of existing notes and signed in before picking a space. Those two states are now
separate, and the public repo is something a person asks for, in a settings pane
that says what it means. There is no `Storage` value for "unset": a vault with
nowhere chosen never reaches the code that builds a backend.

**Substrate.** atproto Spaces. The space *type* is ours (`com.cruftbox.vault.space`) and
is the OAuth consent boundary. Every PDS implements space management
(`com.atproto.space.createSpace` and friends), which is what saves us from
operating a space service. In this fork, new spaces use
`com.atproto.personalspace.policy`: readable only by the space's owner and the
apps they authorize, which is one person's vault on several devices. Everything
sits behind a `SpaceBackend` port with two implementations: plain public repo
records, which work on any PDS and are world-readable, and Spaces, in public beta
since 2026-12-01. Upstream was written against the Spaces alpha; this fork's
changes for the beta are listed in `CHANGES-FORK.md`.

**Shape.** Four seams, and everything is arranged around them. `VaultPort` is
the working copy, `SpaceBackend` is the Space, `SessionHost` is whatever is
hosting the plugin, and `StateStore` is where sync state sleeps. `VaultSession`
sits above all four and holds the decisions — when to sync, what a vault event
means, which deferred attachments an opened note needs. Obsidian is an adapter
on the other side of it, which is why the sync rules can be tested without
launching Obsidian, and why the plugin entry point holds no policy.

**Identity.** A document is a TID, minted once, forever. `path` is a mutable
field. This is what makes a rename a one-field update rather than a
delete-and-recreate that severs every link pointing at the note.

**Ownership.** One author per document. Records inside a space are addressed
`…/{authorDid}/{collection}/{rkey}`, so there is no shared mutable document —
only mine and yours. Shared spaces therefore project as per-author subtrees, and
two people cannot edit one file. Co-editing is deferred, deliberately: merging
concurrent divergent text reconstructed from whole-file diffs is where projects
of this shape go to die.

**Canonicity.** Both sides are authoritative between syncs. Obsidian's vault
adapter is not a pluggable extension point, so a plugin cannot back a `TFile`
with a remote record — the local folder is a real working copy and this is a
reconciler, not a replicator.

**One Obsidian vault, one Space.** Obsidian keeps plugin data per vault, so this
is what the storage already does: two vaults have two independent bindings and
switching between them switches Space, using the vault switcher Obsidian already
has. There is no API to change vaults from inside a plugin, and wanting one was
the wrong instinct — a Space picker made rebinding look like changing view, when
it publishes the whole folder into another Space and pulls that Space's notes
down into it. Nobody swapping a view expects that. So the picker appears while
nothing is bound — a second device needs it, since there the Space is the thing
that already exists — and after that only behind a warning that says plainly
what it will do. Wanting a second Space is answered with a second Obsidian
vault, not a dropdown.

**Only notes sync (this fork).** Only `.md` and `.txt` files sync. Everything
else in the vault, including images, PDFs and Word documents, stays on the device
where it was added and is invisible to the sync engine in both directions.
Renaming a synced note to another file type removes it from the Space; renaming
it back publishes it again. The attachment handling below still applies to
`.txt` files, which are stored as blobs, and is otherwise unused here.

**Attachments.** Any file that is not Markdown is bytes in a blob, and its
identity is that blob's CID — CIDv1, raw, sha-256, which the plugin computes
locally so an unchanged image is recognised without downloading it. Two versions
of an image are simply two images, so a conflict keeps both rather than merging.

**Large attachments wait.** Anything over 5 MB is recorded but not downloaded
on first sync, so a vault full of video does not hold up a fresh client. An
absent deferred file is never treated as a deletion to propagate or a file to
restore — its absence was our decision, not the user's. Opening a note fetches
the attachments that note actually references, since otherwise a deferred image
is simply a broken embed.

**A space has an operation log; a public repo does not.** This was recorded the
other way round and it was wrong. `com.atproto.space.listRepoOps` is the
protocol's primary sync mechanism: a repo's operations since a given revision,
each with the record's current value inlined, so a syncer advances in one call
with no per-record round trip. Deletes arrive as a null CID. A space backend
therefore never re-derives during ordinary use — not after a remote edit, and
not after its own write. A public repo genuinely has no such log without parsing
CAR diffs, so it still polls `getLatestCommit` and re-derives when the revision
moves.

The log is a transport optimisation rather than a committed structure: a host may
compact or drop it, and it starts afresh after an account migration. That is
signalled as `HistoryUnavailable` and is not an error condition — it is the
ordinary way back to full-state recovery, which is the path that already existed
for a lost cursor. Re-derivation did not become unnecessary; it became the
fallback it should always have been.

**Enumeration is cheap; downloading is not.** When re-derivation does run, it
still must not mean downloading. That is fine as long as enumeration does
not mean *downloading*: `com.atproto.space.listRecords` with `excludeValues`
returns rkey and CID only, and a CID that still matches what we hold proves the
body on disk is current. Only documents whose CID moved are fetched, one at a
time. A public repo has no metadata-only listing, so it pays for the full
listing and the engine falls back.

**Re-deriving is cheap on both sides.** A moved revision means re-deriving from
a full enumeration, and that is only affordable if neither side of it walks
everything. The remote side already had the answer: `listRecords` with
`excludeValues` returns rkey and CID only, and a matching CID proves the body on
disk is current. The local side needed the same trick, so each document records
the mtime and size it had the last time we confirmed it matched the Space. A file
sitting where we left it is not read, and an attachment sitting where we left it
is not hashed. The stat is written only after a read that *agreed* with the
stored content, so it can never claim a file is unchanged without having once
compared it — and it is ignored outright for a file Obsidian has told us changed,
where the whole premise is that it did.

**The cursor never fast-forwards past our own writes** — where the cursor is a
revision. Writes flush after the pull that staged them, so publishing anything
leaves the cursor one revision behind and the next poll re-derives once before
catching up. Adopting the revision our own commit produced would be adopting one
that may also contain another device's write, landed between our read and our
commit, and we would never look at it again. Spaces have no compare-and-swap to
rule that out. One extra re-derivation is the price of never skipping someone
else's edit.

This applies to the public-repo backend, which has only a revision to go on. A
space advances its cursor through the operation log instead, which reports every
write including our own, in order — so there is nothing to skip and nothing to
be conservative about. That is the difference between knowing *that* something
changed and knowing *what* did.

**Startup scans, rather than trusting an accident.** Obsidian replays `create`
for every existing file when a vault loads, which used to be the only thing
catching a note edited in another app while Obsidian was closed — at the cost of
marking a whole vault dirty on every launch. Events are now registered inside
`onLayoutReady`, and startup runs an explicit scan instead: same coverage, and
with recorded mtimes it reads nothing at all when nothing changed. Like every
other path, it cannot delete — a file that is merely absent is still not
evidence.

**Polling adapts.** A fixed sixty-second poll was the wrong shape once a
revision check became the only cost of finding nothing: it was too slow when a
vault was live and too frequent when it was not. The gap now starts at ten
seconds, doubles after each check that finds nothing, and drops straight back
the moment either side moves. Switching away from Obsidian publishes; switching
back pulls. A quiet vault settles to one revision check a minute; a live one
stays within seconds of its other devices.

**Commit rate has two governors, not one.** The write queue waits for typing to
pause and then refuses to commit again for fifteen seconds, which is what stops
stop-start typing from becoming a commit every few seconds. That only governs
the typing path. A pull that re-derives also reconciles, and reconciling
publishes whatever newer edits it finds — so during sustained typing the poll
interval is the real ceiling. That is why the fast poll is ten seconds and not
one. An explicit flush ignores both: closing the vault or switching away must
never hold on to an edit.

**Writes are batched.** Reconciliation runs one document at a time, but
committing one document at a time would publish a 4,000-note vault as 4,000
signed commits — straight into a rate limit, and 4,000 repo revisions that make
every other client re-sync. Writes staged during an operation go out in batches
of 100.

**One operation at a time.** Reconciliation reads the world, decides, then
writes. Two runs overlapping both see "this file is untracked" and both publish
it, giving one document two records — a poll firing during a connect-triggered
sync is enough. Every entry point is serialised.

**Conflicts.** Three-way merge against the content at the last synced CID, which
is why `baseContent` is kept on disk. Non-overlapping edits merge silently. True
overlap keeps both versions as real files, both pushed to the Space, and the
local one stays at its original path because the user may be typing into that
buffer right now. Conflict markers are never written into a note.

**Deletion.** A delete propagates only when a live vault event was observed. A
file being absent during a scan is not evidence of deletion — it is equally
consistent with a half-finished sync or an unmounted folder. Inferring deletion
from absence is how a sync tool empties someone's Space. Anything deleted locally
goes to Obsidian's trash rather than being unlinked, so a sync bug is recoverable
from a UI the user already knows. Deletes are also tombstoned for 30 days, but
nothing reads those tombstones and they carry no content, so they buy no
recovery as things stand.

**Read-only spaces.** Permissions are read/write only, and Obsidian has no
read-only mode. Editing a note in a space you cannot write to forks it: the file
stops tracking the remote and becomes yours. We never revert someone's typing.

**Space scope.** `space:com.cruftbox.vault.space?collection=com.cruftbox.vault.document&collection=com.cruftbox.vault.info&manage=create`.
The omissions are the point: `authority` defaults to `self` (the user's own DID,
which is what a personal vault is — `authority=*` reaches spaces anchored on
anyone and earns a consent-screen warning), `skey` already defaults to `*`, and
omitting `action` grants read/create/update/delete. Neither `action` nor `manage`
has a wildcard value in the grammar. `collection` must be named, since its
default is resolved from the space type declaration at grant time — both of
them, because a collection the scope does not name is one the vault cannot
write. `manage=update` is *not* asked for: it would also authorise `addMember`
and `removeMember`, and asking for it while sharing does not exist puts a
permission on the consent screen that nothing behind it uses.

**OAuth is a dependency, not ours.** `@atcute/oauth-browser-client` handles DPoP
proofs, PKCE, PAR, nonce handshakes and refresh. That is specified,
security-critical code, and a hand-rolled copy would be a liability we owned
forever. It was chosen over `@atproto/oauth-client-browser`, which drags in
`core-js`, IndexedDB and a page-navigation redirect flow that a plugin cannot
perform. atcute has no fetch override, so every endpoint it touches must send
permissive CORS — it is built around that, resolving handles through an XRPC
resolver rather than DNS or a well-known file on the user's own domain.

**Auth flow.** A plugin has no URL to be redirected to, and mobile has no Node
and so cannot open a loopback port. So authorization lands on a static page we
host, which forwards the fragment to `obsidian://atvault-auth`. The sign-in page
opens in the system browser; Obsidian's own window never navigates away from the
vault.

**Platform.** No Node, anywhere. Obsidian mobile has no Node or Electron runtime
and any call into them crashes the plugin, so `@atproto/oauth-client-node` is out
and the transport is `requestUrl`. esbuild is set to `platform: browser` so an
accidental `node:crypto` import is a build error rather than a crash on someone's
phone.

**A vault's name lives in the vault.** The protocol gives a space no name of its
own: a space's policy carries no name, and the `name` in a
space type declaration names the *type*, so every atvault space would read alike
— which is exactly why several of them are indistinguishable in a list. The name
is therefore a singleton record inside the space itself, not a note-to-self in
local settings. It survives a reinstall, it is the same on every device, and
everyone the space is shared with sees the name its owner gave it. The cost is a
second collection, which the scope has to name and the space type has to declare.

**Handles are completed against a service we do not run.** A mistyped handle
fails at sign-in with nothing useful to say, so the field completes against a
public typeahead of atproto accounts. Best-effort and outside the permission
model: when it is unreachable the field simply stops suggesting, and a handle
typed in full still works — not being indexed is not the same as not existing.
It does see what is typed into it, which is the same trade already made for
handle resolution at sign-in.

**A failure nobody saw still happened.** The status bar has room for one word and
a Notice is gone in twelve seconds, so a sync that failed while the vault was in
the background used to leave no trace outside the developer console. Settings now
carries the last error, what is tracked, how far through the Space's history we
are, and a tail of recent activity. A flaky connection is recorded there rather
than interrupting — the one exception is a missing scope, which no amount of
retrying fixes and only the user can act on.

**Privacy.** Spaces give access control, not confidentiality — data in a space is
not encrypted, and the host and space authority can read it. This gets stated
plainly in the UI, not buried in docs. No client-side encryption: it is precisely
the thing that would make a Space unreadable to every other client, which is the
whole point of using one.

## Open

- Records are published under `com.cruftbox.vault.*`, which assumes control of
  `vault.cruftbox.com` and a `_lexicon` DNS TXT record on it. Nothing resolves lexicons
  yet, so this is not blocking, but it will be before anyone else's client can
  read the Space.
- **Verified live, in part.** Sign-in and sync have run against a real PDS and
  work. Everything added since has not: incremental sync over `listRepoOps`,
  naming a vault, the adaptive poll and the sync-state panel are all covered
  only by tests against a fake agent, which prove the request shapes and nothing
  about whether a real server accepts them. `scripts/check-hosting.sh` checks the
  parts that fail silently rather than loudly.
- **`vault.cruftbox.com` needs somewhere to point.** The `_lexicon` TXT record
  exists and resolves, and the schemas are published — but nothing is deployed
  there yet, so the client document and callback page are not served.
  Desktop can avoid this with the loopback development client. A phone cannot:
  that path needs something serving `public/` on `127.0.0.1`, which a phone has
  no way to do. See [INSTALL.md](INSTALL.md).

- **Publishing lexicons is a separate step from editing them**, so the two drift
  silently — and a collection whose schema is unpublished may be refused at write
  time rather than at grant time. `scripts/check-hosting.sh` compares what is
  published against `lexicons/`.
- **Realtime push needs a service we do not have.** `registerNotify` /
  `notifyWrite` exist, but they are syncer-to-host: you register a service
  endpoint — a DID with a service fragment — authenticated with a space
  credential, and the host POSTs to it. A plugin has no DID, no inbound HTTP and
  no space credential, so it cannot be a syncer. Spaces are deliberately not on
  the public firehose either, since rebroadcasting permissioned content would
  defeat the perimeter. Polling `listRepoOps` is therefore the ceiling for a
  client, and it is a high one: a quiet poll is a single call that returns an
  empty list. True push would mean running a small hosted syncer.

- **Spaces have no compare-and-swap at all** — `com.atproto.space.applyWrites`
  takes no `swapCommit` and `space.putRecord` takes no `swapRecord`. The server
  will not refuse a write landing on top of one it never showed us. The
  never-clobber property therefore comes from ordering — the engine pulls
  immediately before it flushes — not from the protocol. A remote write landing
  inside that window is overwritten. Since documents are author-scoped, that
  means one person writing from two devices in the same second.
- The public-repo backend *does* have CAS, via `swapCommit` on the whole batch.
  An unrelated concurrent write fails the batch; safe but coarse.
- Blobs referenced by space records are fetched via `com.atproto.space.getBlob`
  with a space credential, so permissioned attachments do work. Orphaned blobs
  have no GC; local refcounting plus a known leak is the plan.
