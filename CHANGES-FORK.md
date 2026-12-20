# Changes in the cruftbox fork

This repository is a fork of
[abcbrookie/atvault](https://github.com/abcbrookie/atvault), licensed
Apache-2.0. `LICENSE` and `NOTICE` are upstream's, unchanged. This file lists
every deviation from upstream, as of upstream commit `69bab84`, so that future
upstream merges can be checked against it.

## Re-apply on every upstream merge: the NSID rename

Every lexicon NSID is renamed from `blog.brookie.vault.*` to
`com.cruftbox.vault.*`, resolved through `_lexicon.vault.cruftbox.com`
(TXT `did=did:plc:7yoku6ecesrllopmfylrvflp`). The schemas are otherwise
identical to upstream's.

- `src/model/nsids.ts`: `AUTHORITY` is `com.cruftbox.vault`.
- `lexicons/blog/brookie/vault/*.json` moved to `lexicons/com/cruftbox/vault/`,
  changing only each `id` and the space type's `collections` list.
- `src/model/lexicons.ts` imports from the new folder.
- `public/oauth/client-metadata.json`: `scope` names the new space type and
  collections.
- `scripts/check-hosting.sh` checks the new authority.
- Tests and docs use the new names.

**Any upstream change to `lexicons/` or `nsids.ts` must be re-applied under the
cruftbox names, and the schemas republished** with
`scripts/publish-lexicons.mjs cruftbox.com`. `scripts/check-hosting.sh` reports
drift between the repo and what is published.

## Hosted OAuth client on cruftbox.com

- `src/auth/config.ts`: `HOSTED` is
  `https://cruftbox.com/atvault/oauth/client-metadata.json` with redirect
  `https://cruftbox.com/atvault/oauth/callback.html`.
- `public/oauth/client-metadata.json`: `client_id`, `client_uri`
  (`https://cruftbox.com/atvault/`) and `redirect_uris` match.
- `public/index.html` is replaced entirely by a blank page. No upstream content
  remains in it.
- `public/` is deployed to the cruftbox.com web server under `/atvault/`.

## Sync only `.md` and `.txt`

- `src/model/syncable.ts` (new): `isSyncable(path)`.
- `src/sync/engine.ts`: optional `EngineOptions.syncable`. Without it the
  engine syncs every path, as upstream does. With it, a non-syncing path is
  skipped when listing and pushing, a remote document at such a path counts as
  absent, and renaming a tracked note to such a path is an observed delete.
- `src/session.ts` passes the option through; `src/main.ts` sets it to
  `isSyncable`.
- `test/syncable.test.ts` (new) covers the filter and all rename cases.

A rename to a non-syncing type made while Obsidian is closed cannot be observed,
so the note is restored, matching upstream's rule for offline deletes.

## Spaces public beta API

Upstream targets the Spaces alpha. The public beta (atproto PR #6031,
2026-11-30) changed two calls:

- `src/backend/spaces.ts` `createVaultSpace`: `com.atproto.space.createSpace`
  with `{spaceType, policy}`, returning `space`, in place of
  `com.atproto.simplespace.createSpace`. New spaces use
  `com.atproto.personalspace.policy`.
- `src/backend/spaces.ts` `listVaultSpaces`: params `spaceType` and
  `spaceDid`; entries are `{space}`.
- Space refs are now `at:space/{did}/{type}/{skey}`. `src/settings.ts`,
  `src/settings-tab.ts` comments and the fixtures in `test/spaces.test.ts` and
  `test/storage-choice.test.ts` follow.

The other space calls match the beta lexicons unchanged. If upstream moves to
the beta itself, prefer its version of these two functions.

## Scripts

- `scripts/check-hosting.sh`: the default origin keeps the `client_id` path
  prefix (`/atvault`); `nslookup` is used when `dig` is missing; lexicon files
  are read as UTF-8 (Windows Python defaults to cp1252).
- `scripts/probe-scope.sh`: the authorization server can be set with `AS=`.
  For this account it is `https://bsky.social`.

## Release and docs

- `manifest.json`: `name` is `atvault (cruftbox fork)`, `author` is `cruftbox`,
  `authorUrl` is this repository; `id` stays `atvault`. Upstream's author is
  credited in `NOTICE`, the README and this file.
- `manifest.json` and `versions.json`: versions `0.0.7-cruftbox.N`. After
  merging upstream version X, start again at `X-cruftbox.1`. Never push
  upstream's tags to this repo: BRAT installs the highest semver tag, and an
  upstream tag outranks the fork's.
- `.github/workflows/release.yml`: releases also attach `LICENSE` and `NOTICE`.
- `README.md`, `INSTALL.md`, `TESTING.md`: point at this repo and
  cruftbox.com. `README.md` also describes the fork: the status table, the
  "Substrate" decision (beta API, personalspace policy), a new "Only notes
  sync" decision, and the vault-name paragraph. Expect merge conflicts there.
- `DEPLOY-CRUFTBOX.md` (new): the deployment checklist and its results.
- `docs/images/` (new): the two screenshots shown under "The idea" in the README.

## Change notices (Apache-2.0 section 4(b))

Modified source and docs carry a header comment naming this file. These
modified files cannot hold a comment, so this file is their notice:
`lexicons/com/cruftbox/vault/document.json`,
`lexicons/com/cruftbox/vault/info.json`,
`lexicons/com/cruftbox/vault/space.json`,
`public/oauth/client-metadata.json`, `manifest.json`, `versions.json`.

## Known gaps, not changed

- `listRepoOps` in the beta has no `HistoryUnavailable` error, so the backend's
  fallback to a full sync on that error never fires. Whether the PDS truncates
  its op log is unverified.
- After pulling a remote edit, the engine keeps the note's old content ID
  (`write-local` updates content, not `baseCid`). The likely cost is a
  re-download on full syncs.
- Renames made in File Explorer arrive as a delete and a create, so the note
  gets a new record.
