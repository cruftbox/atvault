#!/usr/bin/env node
// Publish this project's Lexicon schemas to the authority account's repo.
//
// Deliberately not part of the plugin. It is a one-time operation, and the
// account that publishes schemas is usually NOT the account that uses a vault:
// a lexicon authority should outlive any single PDS, whereas a vault account is
// wherever the user happens to be. Putting a button for this in a notes app
// mostly invites publishing into the wrong repo, which silently does nothing.
//
// Resolution is DNS first. Publishing only takes effect once
//   _lexicon.<authority domain>   TXT   "did=<this account's DID>"
// exists and its TTL has expired — an authorization server that cached the old
// answer keeps refusing the scope until then.
//
// Usage:
//   ATP_PASSWORD=<app-password> node scripts/publish-lexicons.mjs <handle>
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const UA = 'atvault-lexicon-publisher/0.1'

const handle = process.argv[2]
const password = process.env.ATP_PASSWORD
if (!handle || !password) {
  console.error('usage: ATP_PASSWORD=<app-password> node scripts/publish-lexicons.mjs <handle>')
  process.exit(1)
}

function findSchemas(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) out.push(...findSchemas(path))
    else if (entry.endsWith('.json')) out.push(path)
  }
  return out
}

async function xrpc(pds, nsid, body, token) {
  const res = await fetch(`${pds}/xrpc/${nsid}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': UA,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${nsid} failed (${res.status}): ${(await res.text()).slice(0, 300)}`)
  return res.json()
}

// Handle → DID → PDS, the same chain any resolver walks.
const resolved = await fetch(
  `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
).then((r) => r.json())
if (!resolved.did) throw new Error(`could not resolve ${handle}`)

const doc = await fetch(`https://plc.directory/${resolved.did}`).then((r) => r.json())
const pds = doc.service?.find((s) => s.type === 'AtprotoPersonalDataServer')?.serviceEndpoint
if (!pds) throw new Error(`${resolved.did} has no PDS`)

const session = await xrpc(pds, 'com.atproto.server.createSession', { identifier: handle, password })
console.log(`signed in as ${session.handle} (${session.did}) on ${pds}\n`)

const schemas = findSchemas(join(ROOT, 'lexicons'))
if (schemas.length === 0) throw new Error('no schemas found under lexicons/')

const authorities = new Set()
for (const file of schemas) {
  const schema = JSON.parse(readFileSync(file, 'utf8'))
  const nsid = schema.id
  if (!nsid) throw new Error(`${file} has no id`)
  // Every NSID under one authority must live in one repo, so a mismatch here
  // means schemas that can never all resolve.
  authorities.add(nsid.split('.').slice(0, -1).join('.'))

  // The record key must be the full NSID — that is how resolution finds it.
  const res = await xrpc(pds, 'com.atproto.repo.putRecord', {
    repo: session.did,
    collection: 'com.atproto.lexicon.schema',
    rkey: nsid,
    record: { $type: 'com.atproto.lexicon.schema', ...schema },
  }, session.accessJwt)
  console.log(`published ${nsid}\n          ${res.uri}`)
}

if (authorities.size > 1) {
  console.warn(`\nwarning: schemas span ${authorities.size} authorities (${[...authorities].join(', ')}).`)
  console.warn('Each authority needs its own DNS record, and all NSIDs under one must share a repo.')
}

const domain = [...authorities][0].split('.').reverse().join('.')
console.log(`\nDNS record required:\n  _lexicon.${domain}\tTXT\t"did=${session.did}"`)
