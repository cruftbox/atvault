import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryBackend } from '../src/backend/memory'
import { FakeVault } from '../src/platform/vault'
import { SyncEngine } from '../src/sync/engine'

/**
 * One Space, two clients. This is the shape the whole design rests on: not
 * device A talking to device B, but both talking to the Space.
 */
describe('two devices against one space', () => {
  let space: MemoryBackend
  let laptopVault: FakeVault
  let phoneVault: FakeVault
  let laptop: SyncEngine
  let phone: SyncEngine

  const now = () => new Date('2026-08-21T10:00:00.000Z')

  beforeEach(() => {
    space = new MemoryBackend()
    laptopVault = new FakeVault()
    phoneVault = new FakeVault()
    laptop = new SyncEngine(laptopVault, space, { device: 'laptop', now })
    phone = new SyncEngine(phoneVault, space, { device: 'phone', now })
  })

  const settle = async () => {
    await laptop.pull()
    await phone.pull()
  }

  it('carries a new note from one client to the other', async () => {
    await laptopVault.write('Books/The Dispossessed.md', '# The Dispossessed\n\nI really loved it.')
    await laptop.fullSync()
    await phone.pull()

    expect(await phoneVault.read('Books/The Dispossessed.md')).toContain('I really loved it.')
  })

  it('propagates an edit made on the other client', async () => {
    await laptopVault.write('note.md', 'one')
    await laptop.fullSync()
    await phone.pull()

    await phoneVault.write('note.md', 'one\ntwo')
    await phone.pushPaths(['note.md'])
    await laptop.pull()

    expect(await laptopVault.read('note.md')).toBe('one\ntwo')
  })

  it('merges concurrent edits to different parts of a note', async () => {
    await laptopVault.write('note.md', 'alpha\nbeta\ngamma')
    await laptop.fullSync()
    await phone.pull()

    await laptopVault.write('note.md', 'ALPHA\nbeta\ngamma')
    await phoneVault.write('note.md', 'alpha\nbeta\nGAMMA')

    await laptop.pushPaths(['note.md'])
    await phone.pushPaths(['note.md'])
    await settle()

    expect(await phoneVault.read('note.md')).toBe('ALPHA\nbeta\nGAMMA')
    expect(await laptopVault.read('note.md')).toBe('ALPHA\nbeta\nGAMMA')
  })

  it('keeps both versions when concurrent edits overlap, and loses nothing', async () => {
    await laptopVault.write('note.md', 'original\ntail')
    await laptop.fullSync()
    await phone.pull()

    await laptopVault.write('note.md', 'laptop wrote this\ntail')
    await phoneVault.write('note.md', 'phone wrote this\ntail')

    await laptop.pushPaths(['note.md'])
    await phone.pushPaths(['note.md'])
    await settle()

    const everything = (await space.list()).map((d) => d.record.content ?? '')
    expect(everything.some((c) => c.includes('laptop wrote this'))).toBe(true)
    expect(everything.some((c) => c.includes('phone wrote this'))).toBe(true)

    // The device that synced second keeps its own text where it was typing.
    expect(await phoneVault.read('note.md')).toBe('phone wrote this\ntail')
    const conflictCopy = (await phoneVault.list()).find((p) => p.includes('conflict from phone'))
    expect(conflictCopy).toBeDefined()
    expect(await phoneVault.read(conflictCopy!)).toBe('laptop wrote this\ntail')
  })

  it('moves the file on the other client after a rename, preserving identity', async () => {
    await laptopVault.write('Inbox/thought.md', 'a thought')
    await laptop.fullSync()
    await phone.pull()
    const rkeyBefore = Object.keys(phone.snapshot().docs)[0]

    await laptopVault.move('Inbox/thought.md', 'Ideas/A Good Thought.md')
    await laptop.observeRename('Inbox/thought.md', 'Ideas/A Good Thought.md')
    await phone.pull()

    expect(await phoneVault.exists('Inbox/thought.md')).toBe(false)
    expect(await phoneVault.read('Ideas/A Good Thought.md')).toBe('a thought')
    // Same record throughout — a rename is a field update, so links survive.
    expect(Object.keys(phone.snapshot().docs)).toEqual([rkeyBefore])
  })

  it('propagates a deletion the client actually watched happen', async () => {
    await laptopVault.write('temp.md', 'scratch')
    await laptop.fullSync()
    await phone.pull()

    await laptopVault.delete('temp.md')
    await laptop.observeDelete('temp.md')
    await phone.pull()

    expect(await phoneVault.exists('temp.md')).toBe(false)
    expect(await space.list()).toHaveLength(0)
  })

  it('restores rather than deletes when files merely go missing', async () => {
    await laptopVault.write('important.md', 'do not lose me')
    await laptopVault.write('also-important.md', 'nor me')
    await laptop.fullSync()
    await phone.pull()

    // A vault that failed to mount, a half-finished sync, a moved folder — the
    // files are simply gone, with no delete event. This must not empty the Space.
    laptopVault.files.clear()
    await laptop.fullSync()

    expect(await space.list()).toHaveLength(2)
    expect(await laptopVault.read('important.md')).toBe('do not lose me')
    expect(await phoneVault.exists('also-important.md')).toBe(true)
  })

  it('will not delete a document just because a flush found the file missing', async () => {
    await laptopVault.write('note.md', 'text')
    await laptop.fullSync()
    await phone.pull()

    // A flush racing a move, or an unmounted folder. `pushPaths` has no
    // authority to delete, whatever it finds on disk.
    await laptopVault.delete('note.md')
    await laptop.pushPaths(['note.md'])

    expect(await space.list()).toHaveLength(1)
    expect(await phoneVault.read('note.md')).toBe('text')
  })

  it('recovers when the host loses its log and forces a reset', async () => {
    await laptopVault.write('a.md', 'one')
    await laptopVault.write('b.md', 'two')
    await laptop.fullSync()
    await phone.pull()

    space.forgetLogBefore = 9999
    await phoneVault.delete('a.md')
    await phone.pull()

    expect(await phoneVault.read('a.md')).toBe('one')
    expect(await space.list()).toHaveLength(2)
  })
})
