import { beforeEach, describe, expect, it } from 'vitest'
import {
  addMember, createVaultSpace, listMembers, listVaultSpaces, readVaultInfo, removeMember,
  SpacesBackend, writeVaultInfo,
} from '../src/backend/spaces'
import { NSID_DOCUMENT, NSID_INFO, SPACE_TYPE } from '../src/model/nsids'
import type { DocumentRecord } from '../src/model/document'

const DID = 'did:plc:gytmd6qtieop5agehwy3oajn'
const SPACE = `at://${DID}/space/${SPACE_TYPE}/3kspacekey`

class FakeAgent {
  calls: { pathname: string; init: RequestInit }[] = []
  responses: Record<string, unknown> = {}
  statuses: Record<string, number> = {}

  /** Successive responses for one nsid, for paging. Falls back to `responses`. */
  pages: Record<string, unknown[]> = {}

  async handle(pathname: string, init: RequestInit): Promise<Response> {
    this.calls.push({ pathname, init })
    const nsid = pathname.replace('/xrpc/', '').split('?')[0]!
    const queued = this.pages[nsid]
    const body = queued?.length ? queued.shift() : this.responses[nsid] ?? {}
    return new Response(JSON.stringify(body), {
      status: this.statuses[nsid] ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  callsTo(nsid: string): URLSearchParams[] {
    return this.calls
      .filter((c) => c.pathname.includes(nsid))
      .map((c) => new URLSearchParams(c.pathname.split('?')[1] ?? ''))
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

  it('recovers from full state on a first sync, since the log is only a window', async () => {
    agent.responses['com.atproto.space.getLatestCommit'] = { commit: { rev: '3krev2' } }

    expect(await backend.pull(null)).toEqual({ cursor: '3krev2', changed: [], deleted: [], reset: true })
    // Replaying the log from its earliest entry would not reconstruct a repo.
    expect(agent.callsTo('com.atproto.space.listRepoOps')).toHaveLength(0)
  })

  it('advances from the operation log, using the values it inlines', async () => {
    agent.responses['com.atproto.space.listRepoOps'] = {
      ops: [{ rev: '3krev2', collection: NSID_DOCUMENT, rkey: '3kabc', cid: 'bafy2', value: doc('a.md') }],
      commit: { rev: '3krev2' },
    }

    const out = await backend.pull('3krev1')

    expect(agent.paramsOf('com.atproto.space.listRepoOps').get('since')).toBe('3krev1')
    expect(out).toEqual({
      cursor: '3krev2',
      changed: [{ rkey: '3kabc', cid: 'bafy2', record: doc('a.md') }],
      deleted: [],
    })
    // The value came inlined, so no round trip per record.
    expect(agent.callsTo('com.atproto.space.getRecord')).toHaveLength(0)
  })

  it('reads a null CID as a delete, which is the only marker there is', async () => {
    agent.responses['com.atproto.space.listRepoOps'] = {
      ops: [{ rev: '3krev2', collection: NSID_DOCUMENT, rkey: '3kabc', cid: null, prev: 'bafy1' }],
      commit: { rev: '3krev2' },
    }

    expect(await backend.pull('3krev1')).toMatchObject({ changed: [], deleted: ['3kabc'] })
  })

  it('collapses repeated operations on one path to the last one', async () => {
    agent.responses['com.atproto.space.listRepoOps'] = {
      ops: [
        { rev: '3krev2', collection: NSID_DOCUMENT, rkey: '3kabc', cid: 'bafy2' },
        { rev: '3krev3', collection: NSID_DOCUMENT, rkey: '3kabc', cid: 'bafy3', value: doc('renamed.md') },
      ],
      commit: { rev: '3krev3' },
    }

    const out = await backend.pull('3krev1')

    expect(out.changed).toEqual([{ rkey: '3kabc', cid: 'bafy3', record: doc('renamed.md') }])
    // The superseded entry carried no value; it must not have been fetched.
    expect(agent.callsTo('com.atproto.space.getRecord')).toHaveLength(0)
  })

  it('ignores operations on collections that are not ours', async () => {
    agent.responses['com.atproto.space.listRepoOps'] = {
      ops: [{ rev: '3krev2', collection: 'app.other.thing', rkey: '3kxyz', cid: 'bafy9', value: {} }],
      commit: { rev: '3krev2' },
    }

    expect(await backend.pull('3krev1')).toMatchObject({ changed: [], deleted: [] })
  })

  it('fetches a value the log withheld rather than guessing at it', async () => {
    agent.responses['com.atproto.space.listRepoOps'] = {
      ops: [{ rev: '3krev2', collection: NSID_DOCUMENT, rkey: '3kabc', cid: 'bafy2' }],
      commit: { rev: '3krev2' },
    }
    agent.responses['com.atproto.space.getRecord'] = { cid: 'bafy2', value: doc('a.md') }

    const out = await backend.pull('3krev1')

    expect(out.changed).toEqual([{ rkey: '3kabc', cid: 'bafy2', record: doc('a.md') }])
  })

  it('drains every page of the log', async () => {
    agent.pages['com.atproto.space.listRepoOps'] = [
      { cursor: 'p2', ops: [{ rev: '3krev2', collection: NSID_DOCUMENT, rkey: 'r1', cid: 'bafy2', value: doc('a.md') }] },
      { ops: [{ rev: '3krev3', collection: NSID_DOCUMENT, rkey: 'r2', cid: 'bafy3', value: doc('b.md') }], commit: { rev: '3krev3' } },
    ]

    const out = await backend.pull('3krev1')

    expect(out.changed.map((c) => c.rkey)).toEqual(['r1', 'r2'])
    expect(out.cursor).toBe('3krev3')
    // Every page carries the same `since`; only the page cursor moves.
    expect(agent.callsTo('com.atproto.space.listRepoOps').map((p) => p.get('cursor'))).toEqual([null, 'p2'])
  })

  it('falls back to full-state recovery when the host has dropped our revision', async () => {
    agent.statuses['com.atproto.space.listRepoOps'] = 400
    agent.responses['com.atproto.space.listRepoOps'] = { error: 'HistoryUnavailable' }
    agent.responses['com.atproto.space.getLatestCommit'] = { commit: { rev: '3krev9' } }

    // Compaction and account migration both land here, and neither is an error.
    expect(await backend.pull('3krev1')).toEqual({ cursor: '3krev9', changed: [], deleted: [], reset: true })
  })

  it('does not swallow a failure that is not the log going missing', async () => {
    agent.statuses['com.atproto.space.listRepoOps'] = 500
    agent.responses['com.atproto.space.listRepoOps'] = { error: 'InternalServerError' }

    await expect(backend.pull('3krev1')).rejects.toThrow(/listRepoOps/)
  })

  it('reports nothing to do, and stays where it is, when the log is empty', async () => {
    agent.responses['com.atproto.space.listRepoOps'] = { ops: [], commit: { rev: '3krev1' } }

    expect(await backend.pull('3krev1')).toEqual({ cursor: '3krev1', changed: [], deleted: [] })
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


describe('what a vault is called', () => {
  let agent: FakeAgent

  beforeEach(() => { agent = new FakeAgent() })

  it('reads the name from a record inside the space, not from anywhere local', async () => {
    agent.responses['com.atproto.space.getRecord'] = {
      cid: 'bafy1', value: { $type: NSID_INFO, name: 'Work notes', description: 'Q3 planning' },
    }

    expect(await readVaultInfo(agent, DID, SPACE)).toEqual({ name: 'Work notes', description: 'Q3 planning' })

    const p = agent.paramsOf('com.atproto.space.getRecord')
    expect(p.get('collection')).toBe(NSID_INFO)
    // A singleton, per the lexicon's literal:self key.
    expect(p.get('rkey')).toBe('self')
    expect(p.get('space')).toBe(SPACE)
  })

  it('treats an unnamed space as unnamed rather than broken', async () => {
    agent.statuses['com.atproto.space.getRecord'] = 400
    agent.responses['com.atproto.space.getRecord'] = { error: 'RecordNotFound' }

    expect(await readVaultInfo(agent, DID, SPACE)).toBeUndefined()
  })

  it('does not hide a real failure behind "unnamed"', async () => {
    agent.statuses['com.atproto.space.getRecord'] = 401
    agent.responses['com.atproto.space.getRecord'] = { error: 'AuthMissing' }

    await expect(readVaultInfo(agent, DID, SPACE)).rejects.toThrow()
  })

  it('ignores a record that carries no name', async () => {
    agent.responses['com.atproto.space.getRecord'] = { cid: 'bafy1', value: { $type: NSID_INFO } }

    expect(await readVaultInfo(agent, DID, SPACE)).toBeUndefined()
  })

  it('writes the name into the space, stamped', async () => {
    await writeVaultInfo(agent, DID, SPACE, { name: 'Work notes' }, '2026-08-22T06:00:00.000Z')

    const body = agent.bodyOf('com.atproto.space.putRecord')
    expect(body).toMatchObject({
      space: SPACE, repo: DID, collection: NSID_INFO, rkey: 'self',
      record: { $type: NSID_INFO, name: 'Work notes', updatedAt: '2026-08-22T06:00:00.000Z' },
    })
    // An absent description is absent, not an empty string.
    expect(body.record).not.toHaveProperty('description')
  })
})

describe('sharing a vault', () => {
  let agent: FakeAgent

  beforeEach(() => { agent = new FakeAgent() })

  it('lists the members a space authorises', async () => {
    agent.responses['com.atproto.simplespace.listMembers'] = {
      members: [{ did: 'did:plc:aaa' }, { did: 'did:plc:bbb' }],
    }

    expect(await listMembers(agent, SPACE)).toEqual(['did:plc:aaa', 'did:plc:bbb'])
    expect(agent.paramsOf('com.atproto.simplespace.listMembers').get('space')).toBe(SPACE)
  })

  it('drains every page of a long member list', async () => {
    agent.pages['com.atproto.simplespace.listMembers'] = [
      { cursor: 'p2', members: [{ did: 'did:plc:aaa' }] },
      { members: [{ did: 'did:plc:bbb' }] },
    ]

    expect(await listMembers(agent, SPACE)).toEqual(['did:plc:aaa', 'did:plc:bbb'])
  })

  it('adds and removes by DID, which is what the member list holds', async () => {
    await addMember(agent, SPACE, 'did:plc:aaa')
    expect(agent.bodyOf('com.atproto.simplespace.addMember')).toEqual({ space: SPACE, did: 'did:plc:aaa' })

    await removeMember(agent, SPACE, 'did:plc:aaa')
    expect(agent.bodyOf('com.atproto.simplespace.removeMember')).toEqual({ space: SPACE, did: 'did:plc:aaa' })
  })
})
