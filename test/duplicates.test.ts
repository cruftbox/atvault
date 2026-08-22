import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryBackend } from '../src/backend/memory'
import { FakeVault } from '../src/platform/vault'
import { SyncEngine } from '../src/sync/engine'
import { emptyState } from '../src/sync/state'

const now = () => new Date('2026-08-22T06:00:00.000Z')

describe('a document must never be published twice', () => {
  let space: MemoryBackend
  let vault: FakeVault
  let engine: SyncEngine

  const paths = () => space.listSync().map((d) => d.record.path).sort()

  beforeEach(() => {
    space = new MemoryBackend()
    vault = new FakeVault({ 'note.md': 'hello', 'Books/a.md': 'aaa' })
    engine = new SyncEngine(vault, space, { device: 'laptop', now })
  })

  it('publishes each file once on a first sync', async () => {
    await engine.fullSync()
    expect(paths()).toEqual(['Books/a.md', 'note.md'])
  })

  it('does not republish on a second sync', async () => {
    await engine.fullSync()
    await engine.fullSync()
    expect(paths()).toEqual(['Books/a.md', 'note.md'])
  })

  it('adopts existing records instead of duplicating when sync state is lost', async () => {
    await engine.fullSync()
    // Rebinding a space, reinstalling, or a settings reset all land here: the
    // records exist remotely but nothing local remembers them.
    const fresh = new SyncEngine(vault, space, { device: 'laptop', now }, emptyState())
    await fresh.fullSync()
    expect(paths()).toEqual(['Books/a.md', 'note.md'])
  })

  it('survives two syncs running at once', async () => {
    // A poll firing while a connect-triggered sync is still in flight.
    await Promise.all([engine.fullSync(), engine.fullSync()])
    expect(paths()).toEqual(['Books/a.md', 'note.md'])
  })

  it('does not duplicate when a flush races a sync', async () => {
    await Promise.all([engine.fullSync(), engine.pushPaths(['note.md', 'Books/a.md'])])
    expect(paths()).toEqual(['Books/a.md', 'note.md'])
  })
})
