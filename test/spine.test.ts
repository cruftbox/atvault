// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import { describe, expect, it } from 'vitest'
import { mapWrites, paginate, pullByRevision } from '../src/backend/spine'
import type { DocumentRecord } from '../src/model/document'

const record = (path: string): DocumentRecord => ({
  $type: 'com.cruftbox.vault.document',
  path,
  contentType: 'text/markdown',
  createdAt: '2026-08-22T06:00:00.000Z',
  updatedAt: '2026-08-22T06:00:00.000Z',
})

describe('paginate', () => {
  it('drains every page, in order', async () => {
    const pages: Record<string, { cursor?: string; items: string[] }> = {
      start: { cursor: 'p2', items: ['a', 'b'] },
      p2: { cursor: 'p3', items: ['c'] },
      p3: { items: ['d'] },
    }

    const seen: (string | undefined)[] = []
    const out = await paginate(async (cursor) => {
      seen.push(cursor)
      return pages[cursor ?? 'start']!
    })

    expect(out).toEqual(['a', 'b', 'c', 'd'])
    // The first call carries no cursor; each later one carries the last returned.
    expect(seen).toEqual([undefined, 'p2', 'p3'])
  })

  it('asks once when there is only one page', async () => {
    let calls = 0
    const out = await paginate(async () => { calls++; return { items: [1, 2] } })

    expect(out).toEqual([1, 2])
    expect(calls).toBe(1)
  })

  it('returns nothing for an empty collection', async () => {
    expect(await paginate(async () => ({ items: [] }))).toEqual([])
  })
})

describe('pullByRevision', () => {
  it('reports nothing to do while the revision is unmoved', () => {
    expect(pullByRevision('rev1', 'rev1')).toEqual({ cursor: 'rev1', changed: [], deleted: [] })
  })

  it('asks for a full re-derivation when the revision moves', () => {
    expect(pullByRevision('rev1', 'rev2')).toMatchObject({ cursor: 'rev2', reset: true })
  })

  it('asks for a full re-derivation on a first sync', () => {
    expect(pullByRevision(null, 'rev1')).toMatchObject({ cursor: 'rev1', reset: true })
  })

  it('never reports a deletion, which a revision cannot evidence', () => {
    expect(pullByRevision('rev1', 'rev2').deleted).toEqual([])
  })
})

describe('mapWrites', () => {
  it('names each operation under the schema it was given', () => {
    const out = mapWrites(
      [
        { op: 'create', rkey: 'r1', record: record('a.md') },
        { op: 'update', rkey: 'r2', record: record('b.md'), swapCid: 'cid' },
        { op: 'delete', rkey: 'r3', swapCid: null },
      ],
      'com.atproto.space.applyWrites',
      'com.cruftbox.vault.document',
    )

    expect(out.map((w) => w['$type'])).toEqual([
      'com.atproto.space.applyWrites#create',
      'com.atproto.space.applyWrites#update',
      'com.atproto.space.applyWrites#delete',
    ])
  })

  it('sends a delete without a record body', () => {
    const [del] = mapWrites([{ op: 'delete', rkey: 'r1', swapCid: null }], 'com.atproto.repo.applyWrites', 'coll')
    expect(del).toEqual({ $type: 'com.atproto.repo.applyWrites#delete', collection: 'coll', rkey: 'r1' })
  })

  it('carries the record for a write', () => {
    const [put] = mapWrites([{ op: 'create', rkey: 'r1', record: record('a.md') }], 'x.applyWrites', 'coll')
    expect(put).toMatchObject({ collection: 'coll', rkey: 'r1', value: { path: 'a.md' } })
  })
})
