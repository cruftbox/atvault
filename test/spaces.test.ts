import { beforeEach, describe, expect, it } from 'vitest'
import { createVaultSpace, listVaultSpaces, SpacesBackend } from '../src/backend/spaces'
import { NSID_DOCUMENT, SPACE_TYPE } from '../src/model/nsids'
import type { DocumentRecord } from '../src/model/document'

const DID = 'did:plc:gytmd6qtieop5agehwy3oajn'
const SPACE = `at://${DID}/space/${SPACE_TYPE}/3kspacekey`

class FakeAgent {
  calls: { pathname: string; init: RequestInit }[] = []
  responses: Record<string, unknown> = {}
  statuses: Record<string, number> = {}

  async handle(pathname: string, init: RequestInit): Promise<Response> {
    this.calls.push({ pathname, init })
    const nsid = pathname.replace('/xrpc/', '').split('?')[0]!
    return new Response(JSON.stringify(this.responses[nsid] ?? {}), {
      status: this.statuses[nsid] ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  paramsOf(nsid: string): URLSearchParams {
    const c = this.calls.find((x) => x.pathname.includes(nsid))
    if (!c) throw new Error(`no call to ${nsid}`)
    return new URLSearchParams(c.pathname.split('?')[1] ?? '')
  }

  bodyOf(nsid: string): any {
    const c = this.calls.find((x) => x.pathname.includes(nsid))
    if (!c) throw new Error(`no call to ${nsid}`)
    return JSON.parse(String(c.init.body))
  }
}

const doc = (path: string): DocumentRecord => ({
  $type: NSID_DOCUMENT, path, content: 'hi', contentType: 'text/markdown',
  createdAt: '2026-08-21T10:00:00.000Z', updatedAt: '2026-08-21T10:00:00.000Z',
})

describe('SpacesBackend', () => {
  let agent: FakeAgent
  let backend: SpacesBackend

  beforeEach(() => {
    agent = new FakeAgent()
    backend = new SpacesBackend(agent, DID, SPACE)
  })

  it('scopes every read to both the space and our own repo within it', async () => {
    agent.responses['com.atproto.space.listRecords'] = {
      records: [{ collection: NSID_DOCUMENT, rkey: '3kabc', cid: 'bafy1', value: doc('a.md') }],
    }

    const out = await backend.list()
    const p = agent.paramsOf('com.atproto.space.listRecords')
    expect(p.get('space')).toBe(SPACE)
    expect(p.get('repo')).toBe(DID)
    expect(p.get('collection')).toBe(NSID_DOCUMENT)
    expect(out).toEqual([{ rkey: '3kabc', cid: 'bafy1', record: doc('a.md') }])
  })

  it('skips records returned without a value rather than inventing an empty note', async () => {
    agent.responses['com.atproto.space.listRecords'] = {
      records: [{ collection: NSID_DOCUMENT, rkey: '3kabc', cid: 'bafy1' }],
    }
    expect(await backend.list()).toEqual([])
  })

  it('treats an unmoved commit revision as nothing to do', async () => {
    agent.responses['com.atproto.space.getLatestCommit'] = { commit: { rev: '3krev1' } }
    expect(await backend.pull('3krev1')).toEqual({ cursor: '3krev1', changed: [], deleted: [] })
  })

  it('asks for full re-derivation when the revision moves', async () => {
    agent.responses['com.atproto.space.getLatestCommit'] = { commit: { rev: '3krev2' } }
    expect(await backend.pull('3krev1')).toEqual({ cursor: '3krev2', changed: [], deleted: [], reset: true })
  })

  it('writes into the space with correctly typed operations', async () => {
    agent.responses['com.atproto.space.applyWrites'] = { results: [{ cid: 'bafy2' }, {}] }

    const out = await backend.applyWrites([
      { op: 'update', rkey: 'r1', record: doc('a.md'), swapCid: 'bafy1' },
      { op: 'delete', rkey: 'r2', swapCid: null },
    ])

    const body = agent.bodyOf('com.atproto.space.applyWrites')
    expect(body.space).toBe(SPACE)
    expect(body.repo).toBe(DID)
    expect(body.writes[0].$type).toBe('com.atproto.space.applyWrites#update')
    expect(body.writes[1].$type).toBe('com.atproto.space.applyWrites#delete')
    expect(body.writes[1].value).toBeUndefined()
    // Spaces offer no compare-and-swap, so we must not pretend to send one.
    expect(body.swapCommit).toBeUndefined()
    expect(out[0]).toEqual({ rkey: 'r1', ok: true, cid: 'bafy2' })
  })

  it('surfaces a failed batch as failed writes rather than throwing', async () => {
    agent.statuses['com.atproto.space.applyWrites'] = 400
    agent.responses['com.atproto.space.applyWrites'] = { error: 'RecordAlreadyExists' }

    const out = await backend.applyWrites([{ op: 'create', rkey: 'r1', record: doc('a.md') }])
    expect(out[0]).toMatchObject({ rkey: 'r1', ok: false, reason: 'cas-mismatch' })
  })

  it('reads blobs through the space, which is what gates access to them', async () => {
    await backend.getBlob('bafblob1').catch(() => {})
    const p = agent.paramsOf('com.atproto.space.getBlob')
    expect(p.get('space')).toBe(SPACE)
    expect(p.get('cid')).toBe('bafblob1')
  })
})

describe('space management', () => {
  it('lists only spaces of our own type', async () => {
    const agent = new FakeAgent()
    agent.responses['com.atproto.space.listSpaces'] = { spaces: [{ uri: SPACE }] }

    expect(await listVaultSpaces(agent, DID, SPACE_TYPE)).toEqual([{ uri: SPACE }])
    expect(agent.paramsOf('com.atproto.space.listSpaces').get('type')).toBe(SPACE_TYPE)
  })

  it('creates a member-list space through the mandatory management implementation', async () => {
    const agent = new FakeAgent()
    agent.responses['com.atproto.simplespace.createSpace'] = { uri: SPACE }

    expect(await createVaultSpace(agent, SPACE_TYPE)).toBe(SPACE)
    const body = agent.bodyOf('com.atproto.simplespace.createSpace')
    expect(body.type).toBe(SPACE_TYPE)
    expect(body.policy.$type).toBe('com.atproto.simplespace.defs#memberListPolicy')
    expect(body.appAccess.$type).toBe('com.atproto.simplespace.defs#open')
  })
})
