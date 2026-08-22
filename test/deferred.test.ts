import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryBackend } from '../src/backend/memory'
import { EAGER_BLOB_LIMIT } from '../src/model/document'
import { FakeVault } from '../src/platform/vault'
import { SyncEngine } from '../src/sync/engine'
import { blobCid } from '../src/model/cid'

const now = () => new Date('2026-08-22T06:00:00.000Z')

/** Comparing multi-megabyte arrays element by element is the slow part of this
 *  file, not the code under test. Content addressing already answers it. */
const sameBytes = async (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && (await blobCid(a)) === (await blobCid(b))
const small = new Uint8Array(1024).fill(7)
const huge = new Uint8Array(EAGER_BLOB_LIMIT + 1024).fill(9)

describe('large attachments are fetched on demand', () => {
  let space: MemoryBackend
  let laptop: FakeVault
  let phone: FakeVault
  let a: SyncEngine
  let b: SyncEngine

  beforeEach(async () => {
    space = new MemoryBackend()
    laptop = new FakeVault({
      'note.md': 'notes',
      'Images/small.png': small,
      'Video/big.mp4': huge,
    })
    phone = new FakeVault()
    a = new SyncEngine(laptop, space, { device: 'laptop', now })
    b = new SyncEngine(phone, space, { device: 'phone', now })
    await a.fullSync()
  })

  it('publishes everything regardless of size', async () => {
    expect(space.listSync().map((d) => d.record.path).sort())
      .toEqual(['Images/small.png', 'Video/big.mp4', 'note.md'])
  })

  it('downloads small attachments straight away', async () => {
    await b.pull()
    expect(await sameBytes(await phone.readBinary('Images/small.png'), small)).toBe(true)
  })

  it('leaves large ones on the shelf', async () => {
    await b.pull()
    expect(await phone.exists('Video/big.mp4')).toBe(false)
    expect(b.deferred().map((d) => d.path)).toEqual(['Video/big.mp4'])
  })

  it('never mistakes a deferred file for a deletion', async () => {
    await b.pull()
    await b.pull()
    await b.fullSync()
    // The record must survive: its absence on disk was our decision, not the user's.
    expect(space.listSync().some((d) => d.record.path === 'Video/big.mp4')).toBe(true)
    expect(await phone.exists('Video/big.mp4')).toBe(false)
  })

  it('does not republish a deferred file as a new document', async () => {
    await b.pull()
    await b.fullSync()
    expect(space.listSync().filter((d) => d.record.path === 'Video/big.mp4')).toHaveLength(1)
  })

  it('fetches one on demand', async () => {
    await b.pull()
    await b.materialize(['Video/big.mp4'])
    expect(await sameBytes(await phone.readBinary('Video/big.mp4'), huge)).toBe(true)
    expect(b.deferred()).toEqual([])
  })

  it('fetches all on demand', async () => {
    await b.pull()
    await b.materialize(b.deferred().map((d) => d.path))
    expect(await sameBytes(await phone.readBinary('Video/big.mp4'), huge)).toBe(true)
    expect(b.deferred()).toEqual([])
  })

  it('treats a materialised file as an ordinary document afterwards', async () => {
    await b.pull()
    await b.materialize(['Video/big.mp4'])
    await b.fullSync()
    expect(space.listSync().filter((d) => d.record.path === 'Video/big.mp4')).toHaveLength(1)
    expect(await phone.exists('Video/big.mp4')).toBe(true)
  })

  it('reports what is waiting, and how big', async () => {
    await b.pull()
    expect(b.deferred()[0]!.size).toBe(huge.byteLength)
  })
})
