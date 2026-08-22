import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryBackend } from '../src/backend/memory'
import { FakeVault } from '../src/platform/vault'
import { SyncEngine } from '../src/sync/engine'

const now = () => new Date('2026-08-22T06:00:00.000Z')

describe('sync cost', () => {
  let space: MemoryBackend
  let vault: FakeVault
  let engine: SyncEngine

  beforeEach(() => {
    space = new MemoryBackend()
    const files: Record<string, string> = {}
    for (let i = 0; i < 250; i++) files[`Notes/n${i}.md`] = `note ${i}`
    vault = new FakeVault(files)
    engine = new SyncEngine(vault, space, { device: 'laptop', now })
  })

  it('publishes a whole vault in batched commits, not one per note', async () => {
    await engine.fullSync()
    expect(space.listSync()).toHaveLength(250)
    // A commit per note would be 250 signed writes and 250 repo revisions,
    // which is how a first sync walks into a rate limit.
    expect(space.calls.applyWrites).toBe(3)
  })

  it('costs nothing but a revision check when nothing changed', async () => {
    await engine.fullSync()
    space.resetCalls()
    await engine.pull()
    expect(space.calls.applyWrites).toBe(0)
    expect(space.calls.list).toBe(0)
  })

  it('sends one commit for a batch of edits', async () => {
    await engine.fullSync()
    space.resetCalls()
    const edited: string[] = []
    for (let i = 0; i < 20; i++) {
      const path = `Notes/n${i}.md`
      await vault.write(path, `edited ${i}`)
      edited.push(path)
    }
    await engine.pushPaths(edited)
    expect(space.calls.applyWrites).toBe(1)
  })

  it('does not re-upload unchanged documents on a full re-derivation', async () => {
    await engine.fullSync()
    space.resetCalls()
    await engine.fullSync()
    expect(space.calls.applyWrites).toBe(0)
  })
})

describe('re-deriving state', () => {
  let space: MemoryBackend
  let vault: FakeVault
  let engine: SyncEngine

  beforeEach(async () => {
    space = new MemoryBackend()
    const files: Record<string, string> = {}
    for (let i = 0; i < 250; i++) files[`Notes/n${i}.md`] = `note ${i}`
    vault = new FakeVault(files)
    engine = new SyncEngine(vault, space, { device: 'laptop', now })
    await engine.fullSync()
  })

  it('downloads nothing when every document is unchanged', async () => {
    space.resetCalls()
    await engine.fullSync()
    // A CID that still matches is proof enough; the body is already on disk.
    expect(space.calls.listMeta).toBe(1)
    expect(space.calls.getRecord).toBe(0)
    expect(space.calls.list).toBe(0)
  })

  it('downloads only the documents that moved', async () => {
    const other = new SyncEngine(new FakeVault(), space, { device: 'phone', now })
    await other.pull()
    await other.materialize(other.deferred().map((d) => d.path))

    // Three documents change elsewhere.
    const outside = new FakeVault({ 'x.md': 'x' })
    const writer = new SyncEngine(outside, space, { device: 'other', now })
    await writer.fullSync()
    for (const i of [3, 40, 200]) {
      await outside.write(`Notes/n${i}.md`, `changed ${i}`)
    }
    await writer.pushPaths([3, 40, 200].map((i) => `Notes/n${i}.md`))

    space.resetCalls()
    await engine.fullSync()
    expect(space.calls.listMeta).toBe(1)
    // Three changed, plus the one document the writer introduced. The other 250
    // are recognised as unchanged from their CIDs alone.
    expect(space.calls.getRecord).toBe(4)
  })

  it('falls back to a full listing when the backend cannot list metadata', async () => {
    const limited = Object.create(space) as MemoryBackend
    Object.defineProperty(limited, 'listMeta', { value: undefined })
    const fresh = new SyncEngine(new FakeVault(), limited, { device: 'phone', now })
    space.resetCalls()
    await fresh.fullSync()
    expect(space.calls.list).toBe(1)
    expect(space.calls.listMeta).toBe(0)
  })
})

/**
 * A re-derivation is the engine's safety net: whenever the revision moves and we
 * cannot say what changed, it re-reads the world rather than guessing. That is
 * only affordable if "re-read the world" does not mean reading every file in the
 * vault and downloading every record — which is what these pin down.
 */
describe('re-deriving does not walk the vault', () => {
  class CountingVault extends FakeVault {
    reads = 0
    override async readBinary(path: string) { this.reads++; return super.readBinary(path) }
  }

  const vaultOf = (n: number) => {
    const files: Record<string, string> = {}
    for (let i = 0; i < n; i++) files[`Notes/${i}.md`] = `note number ${i}`
    return files
  }

  let space: MemoryBackend
  let vault: CountingVault
  let settled: ReturnType<SyncEngine['snapshot']>

  beforeEach(async () => {
    space = new MemoryBackend()
    vault = new CountingVault(vaultOf(50))
    // Two passes: the first publishes the vault, the second confirms every
    // document against what was published and records a stat for it. That is the
    // steady state a reopen resumes from.
    const seed = new SyncEngine(vault, space, { device: 'laptop', now })
    await seed.fullSync()
    await seed.fullSync()
    settled = seed.snapshot()
  })

  it('reads no files at all when nothing has changed on disk', async () => {
    const resumed = new SyncEngine(vault, space, { device: 'laptop', now }, settled)
    vault.reads = 0
    space.resetCalls()
    await resumed.fullSync()

    expect(vault.reads).toBe(0)
    // One metadata listing, and no record bodies: every CID still matches.
    expect(space.calls.listMeta).toBe(1)
    expect(space.calls.getRecord).toBe(0)
    expect(space.calls.list).toBe(0)
  })

  it('reads only the file that actually changed', async () => {
    await vault.write('Notes/7.md', 'changed on disk')

    const resumed = new SyncEngine(vault, space, { device: 'laptop', now }, settled)
    vault.reads = 0
    await resumed.fullSync()

    expect(vault.reads).toBe(1)
    expect(space.listSync().find((d) => d.record.path === 'Notes/7.md')!.record.content)
      .toBe('changed on disk')
  })

  it('never trusts the stat cache for a file Obsidian reported as changed', async () => {
    const resumed = new SyncEngine(vault, space, { device: 'laptop', now }, settled)

    // A pathological editor: same byte length, same mtime, different content.
    const before = await vault.stat('Notes/7.md')
    vault.files.set('Notes/7.md', new TextEncoder().encode('NOTE NUMBER 7'))
    expect(await vault.stat('Notes/7.md')).toEqual(before)

    await resumed.pushPaths(['Notes/7.md'])

    expect(space.listSync().find((d) => d.record.path === 'Notes/7.md')!.record.content)
      .toBe('NOTE NUMBER 7')
  })

  it('flushing a few edits does not download every record', async () => {
    const resumed = new SyncEngine(vault, space, { device: 'laptop', now }, settled)

    await vault.write('Notes/3.md', 'edited')
    space.resetCalls()
    await resumed.pushPaths(['Notes/3.md'])

    // The metadata listing answers "did anything move", and only what moved is
    // fetched. Asking for a full listing here downloaded all 50 record bodies.
    expect(space.calls.list).toBe(0)
    expect(space.calls.listMeta).toBe(1)
    expect(space.calls.getRecord).toBe(0)
  })

  it('still works against a backend with no metadata listing', async () => {
    const limited = new MemoryBackend()
    ;(limited as { listMeta?: unknown }).listMeta = undefined
    const plain = new FakeVault(vaultOf(5))
    const e = new SyncEngine(plain, limited, { device: 'laptop', now })
    await e.fullSync()

    await plain.write('Notes/3.md', 'edited')
    await e.pushPaths(['Notes/3.md'])

    expect(limited.listSync().find((d) => d.record.path === 'Notes/3.md')!.record.content)
      .toBe('edited')
  })
})

/**
 * A backend with an operation log — which is what a Space is, via
 * `listRepoOps` — should never need to re-derive during ordinary use. These pin
 * the difference, because losing it would show up only as a slow vault.
 */
describe('an operation log removes re-derivation from the common path', () => {
  const vaultOf = (n: number) => {
    const files: Record<string, string> = {}
    for (let i = 0; i < n; i++) files[`Notes/${i}.md`] = `note number ${i}`
    return files
  }

  let space: MemoryBackend
  let vault: FakeVault
  let engine: SyncEngine

  beforeEach(async () => {
    space = new MemoryBackend()
    vault = new FakeVault(vaultOf(50))
    engine = new SyncEngine(vault, space, { device: 'laptop', now })
    await engine.fullSync()
    await engine.pull()
    await engine.pull()
  })

  it('does not re-derive after publishing our own edit', async () => {
    await vault.write('Notes/7.md', 'edited here')
    await engine.pushPaths(['Notes/7.md'])

    space.resetCalls()
    await engine.pull()

    // Under revision polling this was a full re-derivation every single time,
    // because our own commit moved the revision past our cursor.
    expect(space.calls.listMeta).toBe(0)
    expect(space.calls.list).toBe(0)
    expect(space.calls.pull).toBe(1)
  })

  it('applies another device edit without re-deriving', async () => {
    const other = new SyncEngine(
      new FakeVault({ 'Notes/9.md': 'from the phone' }), space, { device: 'phone', now })
    await other.fullSync()

    space.resetCalls()
    const moved = await engine.pull()

    expect(moved).toBe(true)
    expect(await vault.read('Notes/9.md')).toBe('from the phone')
    expect(space.calls.listMeta).toBe(0)
    expect(space.calls.list).toBe(0)
  })

  it('reports a quiet poll as quiet, so the caller can back off', async () => {
    space.resetCalls()

    expect(await engine.pull()).toBe(false)
    expect(space.calls.pull).toBe(1)
    expect(space.calls.listMeta).toBe(0)
  })
})
