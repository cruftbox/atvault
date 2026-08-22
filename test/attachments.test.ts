import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryBackend } from '../src/backend/memory'
import { FakeVault } from '../src/platform/vault'
import { SyncEngine } from '../src/sync/engine'
import { blobCid } from '../src/model/cid'
import { isTextDocument } from '../src/model/media'

const now = () => new Date('2026-08-22T06:00:00.000Z')
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const png2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9])

describe('blobCid', () => {
  it('produces a CIDv1 raw sha-256, as atproto gives blobs', async () => {
    const cid = await blobCid(png)
    expect(cid.startsWith('bafkrei')).toBe(true)
  })

  it('is stable for the same bytes and different for different bytes', async () => {
    expect(await blobCid(png)).toBe(await blobCid(new Uint8Array(png)))
    expect(await blobCid(png)).not.toBe(await blobCid(png2))
  })

  it('treats only Markdown as text', () => {
    expect(isTextDocument('a.md')).toBe(true)
    expect(isTextDocument('Images/cat.png')).toBe(false)
    expect(isTextDocument('Attachments/idea.m4a')).toBe(false)
  })
})

describe('attachments', () => {
  let space: MemoryBackend
  let laptop: FakeVault
  let phone: FakeVault
  let a: SyncEngine
  let b: SyncEngine

  beforeEach(() => {
    space = new MemoryBackend()
    laptop = new FakeVault({ 'note.md': 'see ![[cat.png]]', 'Images/cat.png': png })
    phone = new FakeVault()
    a = new SyncEngine(laptop, space, { device: 'laptop', now })
    b = new SyncEngine(phone, space, { device: 'phone', now })
  })

  it('publishes an image as a blob, not as text', async () => {
    await a.fullSync()
    const rec = space.listSync().find((d) => d.record.path === 'Images/cat.png')!.record
    expect(rec.contentBlob).toBeDefined()
    expect(rec.content).toBeUndefined()
    expect(rec.contentType).toBe('image/png')
  })

  it('carries the bytes to another client intact', async () => {
    await a.fullSync()
    await b.pull()
    expect(await phone.readBinary('Images/cat.png')).toEqual(png)
  })

  it('does not republish an unchanged image', async () => {
    await a.fullSync()
    const before = space.listSync().find((d) => d.record.path === 'Images/cat.png')!.cid
    await a.fullSync()
    const after = space.listSync().find((d) => d.record.path === 'Images/cat.png')!.cid
    expect(after).toBe(before)
  })

  it('publishes a replaced image as a new blob', async () => {
    await a.fullSync()
    await laptop.writeBinary('Images/cat.png', png2)
    await a.pushPaths(['Images/cat.png'])
    await b.pull()
    expect(await phone.readBinary('Images/cat.png')).toEqual(png2)
  })

  it('keeps both versions when two clients replace the same image', async () => {
    await a.fullSync()
    await b.pull()

    await laptop.writeBinary('Images/cat.png', png2)
    await phone.writeBinary('Images/cat.png', new Uint8Array([1, 1, 1]))
    await a.pushPaths(['Images/cat.png'])
    await b.pushPaths(['Images/cat.png'])

    // An image cannot be merged, so neither version is discarded.
    const paths = space.listSync().map((d) => d.record.path)
    expect(paths.filter((p) => p.startsWith('Images/cat')).length).toBe(2)
    expect(paths.some((p) => p.includes('conflict from phone'))).toBe(true)
  })

  it('still merges Markdown normally alongside attachments', async () => {
    await a.fullSync()
    await b.pull()
    await laptop.write('note.md', 'see ![[cat.png]]\nlaptop line')
    await phone.write('note.md', 'phone line\nsee ![[cat.png]]')
    await a.pushPaths(['note.md'])
    await b.pushPaths(['note.md'])
    await a.pull()
    expect(await laptop.read('note.md')).toContain('laptop line')
    expect(await laptop.read('note.md')).toContain('phone line')
  })
})
