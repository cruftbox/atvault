// Added for the cruftbox fork, 2026. See CHANGES-FORK.md.
import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryBackend } from '../src/backend/memory'
import { NSID_DOCUMENT } from '../src/model/nsids'
import { isSyncable } from '../src/model/syncable'
import { FakeVault } from '../src/platform/vault'
import { SyncEngine } from '../src/sync/engine'

const now = () => new Date('2026-12-19T10:00:00.000Z')

describe('isSyncable', () => {
  it('accepts Markdown and plain text, in any case', () => {
    for (const p of ['note.md', 'Folder/Note.MD', 'a.txt', 'b/C.TxT']) expect(isSyncable(p)).toBe(true)
  })

  it('rejects everything else', () => {
    for (const p of ['report.docx', 'scan.pdf', 'img.png', 'notes.md.bak', 'md', 'txt', 'x.markdown']) {
      expect(isSyncable(p)).toBe(false)
    }
  })
})

describe('sync restricted to .md and .txt', () => {
  let space: MemoryBackend
  let laptopVault: FakeVault
  let phoneVault: FakeVault
  let laptop: SyncEngine
  let phone: SyncEngine

  beforeEach(() => {
    space = new MemoryBackend()
    laptopVault = new FakeVault()
    phoneVault = new FakeVault()
    laptop = new SyncEngine(laptopVault, space, { device: 'laptop', now, syncable: isSyncable })
    phone = new SyncEngine(phoneVault, space, { device: 'phone', now, syncable: isSyncable })
  })

  const remotePaths = () => space.listSync().map((d) => d.record.path).sort()

  it('syncs .md and .txt and ignores other files at startup', async () => {
    await laptopVault.write('note.md', '# hi')
    await laptopVault.write('todo.txt', 'milk')
    await laptopVault.write('report.docx', 'binary-ish')
    await laptop.fullSync()
    await phone.pull()

    expect(remotePaths()).toEqual(['note.md', 'todo.txt'])
    expect(await phoneVault.exists('note.md')).toBe(true)
    expect(await phoneVault.read('todo.txt')).toBe('milk')
    expect(await phoneVault.exists('report.docx')).toBe(false)
    expect(laptop.stats().tracked).toBe(2)
  })

  it('ignores edits to a file that does not sync', async () => {
    await laptop.fullSync()
    await laptopVault.write('report.docx', 'v1')
    await laptop.pushPaths(['report.docx'])
    await laptop.scanLocal()

    expect(remotePaths()).toEqual([])
  })

  it('renaming .md to .md stays a rename', async () => {
    await laptopVault.write('a.md', 'body')
    await laptop.fullSync()
    await laptopVault.move('a.md', 'b.md')
    await laptop.observeRename('a.md', 'b.md')

    expect(remotePaths()).toEqual(['b.md'])
  })

  it('renaming .md to a non-syncing type deletes it from the Space and the other device', async () => {
    await laptopVault.write('test.md', 'body')
    await laptop.fullSync()
    await phone.pull()
    expect(await phoneVault.exists('test.md')).toBe(true)

    await laptopVault.move('test.md', 'test.docx')
    await laptop.observeRename('test.md', 'test.docx')
    await phone.pull()

    expect(remotePaths()).toEqual([])
    expect(await phoneVault.exists('test.md')).toBe(false)
    expect(await phoneVault.exists('test.docx')).toBe(false)
    // The renamed file itself is untouched on the device that renamed it.
    expect(await laptopVault.read('test.docx')).toBe('body')
  })

  it('renaming a non-syncing file to .md creates it', async () => {
    await laptopVault.write('test.docx', 'body')
    await laptop.fullSync()
    await laptopVault.move('test.docx', 'test.md')
    await laptop.observeRename('test.docx', 'test.md')
    await phone.pull()

    expect(remotePaths()).toEqual(['test.md'])
    expect(await phoneVault.read('test.md')).toBe('body')
  })

  it('renaming between two non-syncing types does nothing', async () => {
    await laptopVault.write('a.docx', 'body')
    await laptop.fullSync()
    await laptopVault.move('a.docx', 'a.pdf')
    await laptop.observeRename('a.docx', 'a.pdf')

    expect(remotePaths()).toEqual([])
  })

  it('never writes a remote document at a non-syncing path', async () => {
    await space.applyWrites([{
      op: 'create',
      rkey: 'r1',
      record: {
        $type: NSID_DOCUMENT,
        path: 'smuggled.docx',
        contentType: 'text/markdown',
        content: 'from an unfiltered client',
        createdAt: now().toISOString(),
        updatedAt: now().toISOString(),
      },
    }])
    await phone.pull()
    await phone.fullSync()

    expect(await phoneVault.exists('smuggled.docx')).toBe(false)
    expect(phone.stats().tracked).toBe(0)
  })

  it('treats a remote rename to a non-syncing path as a delete', async () => {
    const unfiltered = new SyncEngine(laptopVault, space, { device: 'laptop', now })
    await laptopVault.write('note.md', 'body')
    await unfiltered.fullSync()
    await phone.pull()
    expect(await phoneVault.exists('note.md')).toBe(true)

    await laptopVault.move('note.md', 'note.docx')
    await unfiltered.observeRename('note.md', 'note.docx')
    await phone.pull()

    expect(await phoneVault.exists('note.docx')).toBe(false)
    expect(await phoneVault.exists('note.md')).toBe(false)
  })

  it('a rename made while closed restores the note rather than losing it', async () => {
    await laptopVault.write('test.md', 'body')
    await laptop.fullSync()
    await phone.pull()

    // No rename event: Obsidian was not running when the extension changed.
    await laptopVault.move('test.md', 'test.docx')
    await laptop.fullSync()
    await phone.pull()

    expect(await laptopVault.read('test.md')).toBe('body')
    expect(await laptopVault.read('test.docx')).toBe('body')
    expect(remotePaths()).toEqual(['test.md'])
    expect(await phoneVault.read('test.md')).toBe('body')
  })

  it('syncs every file when no filter is given, as upstream does', async () => {
    const plain = new SyncEngine(laptopVault, space, { device: 'laptop', now })
    await laptopVault.write('note.md', 'x')
    await laptopVault.write('report.docx', 'y')
    await plain.fullSync()

    expect(remotePaths()).toEqual(['note.md', 'report.docx'])
  })
})
