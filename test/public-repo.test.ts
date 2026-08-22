import { beforeEach, describe, expect, it } from 'vitest'
import { PublicRepoBackend } from '../src/backend/public-repo'
import { NSID_DOCUMENT } from '../src/model/nsids'
import type { DocumentRecord } from '../src/model/document'

const DID = 'did:plc:testtesttesttesttest'

interface Captured { pathname: string; init: RequestInit }

/**
 * Stands in for the OAuth agent. atcute's client only needs something with
 * `handle(pathname, init)`, so the request shapes this backend sends can be
 * asserted directly without a PDS or a token.
 */
class FakeAgent {
  calls: Captured[] = []
  responses: Record<string, unknown> = {}
  statuses: Record<string, number> = {}

  async handle(pathname: string, init: RequestInit): Promise<Response> {
    this.calls.push({ pathname, init })
    const nsid = pathname.split('/').pop()!.split('?')[0]!
    const body = this.responses[nsid] ?? {}
    return new Response(JSON.stringify(body), {
      status: this.statuses[nsid] ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  paramsOf(nsid: string): URLSearchParams {
    const call = this.calls.find((c) => c.pathname.includes(nsid))
    if (!call) throw new Error(`no call to ${nsid}`)
    return new URLSearchParams(call.pathname.split('?')[1] ?? '')
  }

  bodyOf(nsid: string): any {
    const call = this.calls.find((c) => c.pathname.includes(nsid))
    if (!call) throw new Error(`no call to ${nsid}`)
    return JSON.parse(String(call.init.body))
  }
}

const doc = (path: string): DocumentRecord => ({
  $type: NSID_DOCUMENT,
  path,
  content: 'hello',
  contentType: 'text/markdown',
  createdAt: '2026-08-21T10:00:00.000Z',
  updatedAt: '2026-08-21T10:00:00.000Z',
})

describe('PublicRepoBackend', () => {
  let agent: FakeAgent
  let backend: PublicRepoBackend

  beforeEach(() => {
    agent = new FakeAgent()
    backend = new PublicRepoBackend(agent as never, DID)
  })

  it('lists records from the right collection and derives rkeys from URIs', async () => {
    agent.responses['com.atproto.repo.listRecords'] = {
      records: [{ uri: `at://${DID}/${NSID_DOCUMENT}/3kabcdefghijk`, cid: 'bafy1', value: doc('a.md') }],
    }

    const out = await backend.list()
    expect(agent.paramsOf('listRecords').get('collection')).toBe(NSID_DOCUMENT)
    expect(agent.paramsOf('listRecords').get('repo')).toBe(DID)
    expect(out).toEqual([{ rkey: '3kabcdefghijk', cid: 'bafy1', record: doc('a.md') }])
  })

  it('reports no changes while the repo revision is unmoved', async () => {
    agent.responses['com.atproto.sync.getLatestCommit'] = { cid: 'bafcommit', rev: 'rev-1' }
    expect(await backend.pull('rev-1')).toEqual({ cursor: 'rev-1', changed: [], deleted: [] })
  })

  it('asks for a full re-derivation when the revision moves', async () => {
    agent.responses['com.atproto.sync.getLatestCommit'] = { cid: 'bafcommit', rev: 'rev-2' }
    expect(await backend.pull('rev-1')).toEqual({ cursor: 'rev-2', changed: [], deleted: [], reset: true })
  })

  it('sends one commit for a batch, conditioned on the head it just read', async () => {
    agent.responses['com.atproto.sync.getLatestCommit'] = { cid: 'bafcommit', rev: 'rev-1' }
    agent.responses['com.atproto.repo.applyWrites'] = { results: [{ cid: 'bafy2' }, { cid: 'bafy3' }] }

    const out = await backend.applyWrites([
      { op: 'create', rkey: 'r1', record: doc('a.md') },
      { op: 'update', rkey: 'r2', record: doc('b.md'), swapCid: 'bafy1' },
    ])

    const body = agent.bodyOf('applyWrites')
    expect(body.swapCommit).toBe('bafcommit')
    expect(body.writes).toHaveLength(2)
    expect(body.writes[0].$type).toBe('com.atproto.repo.applyWrites#create')
    expect(body.writes[1].$type).toBe('com.atproto.repo.applyWrites#update')
    expect(body.writes[0].collection).toBe(NSID_DOCUMENT)
    expect(out).toEqual([{ rkey: 'r1', ok: true, cid: 'bafy2' }, { rkey: 'r2', ok: true, cid: 'bafy3' }])
  })

  it('reports a rejected swap as a CAS mismatch, not a generic error', async () => {
    agent.responses['com.atproto.sync.getLatestCommit'] = { cid: 'bafcommit', rev: 'rev-1' }
    agent.responses['com.atproto.repo.applyWrites'] = { error: 'InvalidSwap', message: 'commit was at bafother' }
    agent.statuses['com.atproto.repo.applyWrites'] = 400

    const out = await backend.applyWrites([{ op: 'create', rkey: 'r1', record: doc('a.md') }])
    expect(out[0]).toMatchObject({ rkey: 'r1', ok: false, reason: 'cas-mismatch' })
  })

  it('sends a delete without a record body', async () => {
    agent.responses['com.atproto.sync.getLatestCommit'] = { cid: 'bafcommit', rev: 'rev-1' }
    agent.responses['com.atproto.repo.applyWrites'] = { results: [{}] }

    await backend.applyWrites([{ op: 'delete', rkey: 'r1', swapCid: 'bafy1' }])
    const write = agent.bodyOf('applyWrites').writes[0]
    expect(write.$type).toBe('com.atproto.repo.applyWrites#delete')
    expect(write.value).toBeUndefined()
  })

  it('makes no write call at all for an empty batch', async () => {
    expect(await backend.applyWrites([])).toEqual([])
    expect(agent.calls).toHaveLength(0)
  })
})
