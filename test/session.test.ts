import { beforeEach, describe, expect, it } from 'vitest'
import { MemoryBackend } from '../src/backend/memory'
import { EAGER_BLOB_LIMIT } from '../src/model/document'
import { FakeVault } from '../src/platform/vault'
import { VaultSession, type SessionHost } from '../src/session'
import { emptyState, type SyncState } from '../src/sync/state'

const now = () => new Date('2026-08-22T06:00:00.000Z')
const huge = new Uint8Array(EAGER_BLOB_LIMIT + 1024).fill(9)

/**
 * Everything the session asks of its host, satisfied by four closures — which is
 * the point of the port. None of this needs Obsidian.
 */
function fakeHost() {
  const notices: { severity: string; message: string }[] = []
  const saved: SyncState[] = []
  const timers: { ms: number; fn: () => void }[] = []
  let status = ''

  const host: SessionHost = {
    notice: (severity, message) => { notices.push({ severity, message }) },
    status: (text) => { status = text },
    schedule: (ms, fn) => {
      const timer = { ms, fn }
      timers.push(timer)
      return () => { timers.splice(timers.indexOf(timer), 1) }
    },
    save: async (state) => { saved.push(structuredClone(state)) },
  }

  return { host, notices, saved, timers, statusText: () => status }
}

/** A host that persists into a shared array, for resuming across sessions. */
function hostSaving(saved: SyncState[]): SessionHost {
  const h = fakeHost().host
  return { ...h, save: async (state) => { saved.push(structuredClone(state)) } }
}

const options = { device: 'laptop', idleMs: 10, pollMs: 1000, now }

describe('VaultSession — vault events', () => {
  let space: MemoryBackend
  let vault: FakeVault
  let h: ReturnType<typeof fakeHost>
  let session: VaultSession

  beforeEach(() => {
    space = new MemoryBackend()
    vault = new FakeVault({ 'note.md': 'hello' })
    h = fakeHost()
    session = new VaultSession(vault, space, h.host, options)
  })

  it('publishes a touched file once the queue flushes', async () => {
    session.touch('note.md')
    await session.flush()

    expect(space.listSync().map((d) => d.record.path)).toEqual(['note.md'])
  })

  it('carries a rename to the Space as a path update, not a new document', async () => {
    await session.fullSync()
    const rkeyBefore = space.listSync()[0]!.rkey

    await vault.move('note.md', 'Notes/note.md')
    await session.renamed('note.md', 'Notes/note.md')

    expect(space.listSync()).toHaveLength(1)
    expect(space.listSync()[0]!.rkey).toBe(rkeyBefore)
    expect(space.listSync()[0]!.record.path).toBe('Notes/note.md')
  })

  it('propagates a delete it was told about', async () => {
    await session.fullSync()
    await vault.delete('note.md')
    await session.deleted('note.md')

    expect(space.listSync()).toEqual([])
  })

  it('polls on the interval it was given, and stops on dispose', async () => {
    session.start()
    expect(h.timers).toHaveLength(1)
    expect(h.timers[0]!.ms).toBe(1000)

    await session.dispose()
    expect(h.timers).toEqual([])
  })

  it('reports a sync failure as offline rather than throwing', async () => {
    const broken = new MemoryBackend()
    broken.pull = async () => { throw new Error('network is down') }
    const offline = new VaultSession(vault, broken, h.host, options)

    await offline.sync()

    expect(h.statusText()).toBe('atvault: offline')
  })
})

describe('VaultSession — sync state', () => {
  it('saves after every operation, with nobody having to remember to', async () => {
    const space = new MemoryBackend()
    const vault = new FakeVault({ 'note.md': 'hello' })
    const h = fakeHost()
    const session = new VaultSession(vault, space, h.host, options)

    await session.fullSync()

    const last = h.saved.at(-1)!
    expect(Object.values(last.docs).map((d) => d.path)).toEqual(['note.md'])
    // The merge base is what makes the next concurrent edit a merge rather than
    // a conflict, so it has to survive a restart.
    expect(Object.values(last.docs)[0]!.baseContent).toBe('hello')
  })

  it('resumes from saved state instead of republishing the vault', async () => {
    const space = new MemoryBackend()
    const vault = new FakeVault({ 'note.md': 'hello' })
    const first = fakeHost()

    await new VaultSession(vault, space, first.host, options).fullSync()
    const carried = first.saved.at(-1)!

    const second = fakeHost()
    const resumed = new VaultSession(vault, space, second.host, options, carried)
    await resumed.fullSync()

    expect(space.listSync()).toHaveLength(1)
  })

  it('starting from empty state adopts what is already published', async () => {
    const space = new MemoryBackend()
    const laptop = new FakeVault({ 'note.md': 'hello' })
    await new VaultSession(laptop, space, fakeHost().host, options).fullSync()

    const phone = new FakeVault()
    const h = fakeHost()
    await new VaultSession(phone, space, h.host, options, emptyState()).fullSync()

    expect(await phone.read('note.md')).toBe('hello')
    expect(space.listSync()).toHaveLength(1)
  })
})

describe('VaultSession — resuming after Obsidian was closed', () => {
  async function closedAndReopened(mutate: (vault: FakeVault) => Promise<void>) {
    const space = new MemoryBackend()
    const vault = new FakeVault({ 'note.md': 'hello', 'other.md': 'unchanged' })
    const saved: SyncState[] = []
    // Publish the vault, then settle: a second pass records a stat for every
    // document, which is the state a real second launch resumes from.
    const seed = new VaultSession(vault, space, hostSaving(saved), options)
    await seed.fullSync()
    await seed.sync()

    await mutate(vault)

    const h = fakeHost()
    const reopened = new VaultSession(vault, space, h.host, options, saved.at(-1)!)
    await reopened.resume()
    return { space, vault, reopened, h }
  }

  it('publishes a note edited in another app while it was closed', async () => {
    // No vault event ever fires for this, so nothing else would notice.
    const { space } = await closedAndReopened(async (v) => v.write('note.md', 'edited elsewhere'))

    expect(space.listSync().find((d) => d.record.path === 'note.md')!.record.content)
      .toBe('edited elsewhere')
  })

  it('publishes a note added while it was closed', async () => {
    const { space } = await closedAndReopened(async (v) => v.write('new.md', 'brand new'))

    expect(space.listSync().map((d) => d.record.path).sort())
      .toEqual(['new.md', 'note.md', 'other.md'])
  })

  it('does not treat a file missing at startup as a deletion', async () => {
    // Absence is not evidence: an unmounted folder looks exactly like this.
    const { space } = await closedAndReopened(async (v) => v.delete('other.md'))

    expect(space.listSync().map((d) => d.record.path).sort()).toEqual(['note.md', 'other.md'])
  })

  it('reads nothing when nothing changed while it was closed', async () => {
    class CountingVault extends FakeVault {
      reads = 0
      override async readBinary(path: string) { this.reads++; return super.readBinary(path) }
    }
    const space = new MemoryBackend()
    const vault = new CountingVault({ 'note.md': 'hello', 'other.md': 'unchanged' })
    const saved: SyncState[] = []
    const seed = new VaultSession(vault, space, hostSaving(saved), options)
    await seed.fullSync()
    await seed.sync()

    vault.reads = 0
    await new VaultSession(vault, space, hostSaving(saved), options, saved.at(-1)!).resume()

    expect(vault.reads).toBe(0)
  })
})

describe('VaultSession — opening a note fetches what it embeds', () => {
  let space: MemoryBackend
  let phone: FakeVault
  let h: ReturnType<typeof fakeHost>
  let session: VaultSession

  beforeEach(async () => {
    space = new MemoryBackend()
    const laptop = new FakeVault({
      'note.md': 'see ![[Video/big.mp4]]',
      'other.md': 'no embeds here',
      'Video/big.mp4': huge,
      'Video/unused.mp4': huge,
    })
    await new VaultSession(laptop, space, fakeHost().host, options).fullSync()

    phone = new FakeVault()
    h = fakeHost()
    session = new VaultSession(phone, space, h.host, options)
    await session.fullSync()
  })

  it('leaves large attachments on the shelf until asked', () => {
    expect(session.pendingAttachments().map((d) => d.path).sort())
      .toEqual(['Video/big.mp4', 'Video/unused.mp4'])
    expect(phone.files.has('Video/big.mp4')).toBe(false)
  })

  it('fetches only what the opened note embeds', async () => {
    await session.opened('note.md', async () => phone.read('note.md'))

    expect(phone.files.has('Video/big.mp4')).toBe(true)
    expect(phone.files.has('Video/unused.mp4')).toBe(false)
    expect(session.pendingAttachments().map((d) => d.path)).toEqual(['Video/unused.mp4'])
  })

  it('fetches nothing for a note that embeds nothing', async () => {
    await session.opened('other.md', async () => phone.read('other.md'))

    expect(session.pendingAttachments()).toHaveLength(2)
  })

  it('fetches a deferred attachment opened directly, without reading it as a note', async () => {
    await session.opened('Video/unused.mp4', async () => { throw new Error('must not read bytes as text') })

    expect(phone.files.has('Video/unused.mp4')).toBe(true)
  })

  it('does not read the note at all when nothing is deferred', async () => {
    await session.opened('note.md', async () => phone.read('note.md'))
    await session.opened('Video/unused.mp4', async () => { throw new Error('unreachable') })

    await session.opened('note.md', async () => { throw new Error('must not read when nothing is pending') })
  })

  it('downloads everything on request, and says how much', async () => {
    await session.downloadAll()

    expect(session.pendingAttachments()).toEqual([])
    expect(h.notices.some((n) => /Downloading 2 attachments/.test(n.message))).toBe(true)
  })

  it('says so plainly when there is nothing to download', async () => {
    await session.downloadAll()
    h.notices.length = 0
    await session.downloadAll()

    expect(h.notices.map((n) => n.message)).toEqual(['Nothing pending.'])
  })
})

describe('VaultSession — binding to a Space', () => {
  /** What selectSpace does: discard sync state, rebind, resume. */
  const bind = (vault: FakeVault, space: MemoryBackend, saved: SyncState[]) =>
    new VaultSession(vault, space, hostSaving(saved), options, emptyState()).resume()

  it('publishes the working copy into a Space that is empty', async () => {
    const vault = new FakeVault({ 'note.md': 'hello' })
    const space = new MemoryBackend()
    await bind(vault, space, [])

    expect(space.listSync().map((d) => d.record.path)).toEqual(['note.md'])
  })

  it('does not publish a second document at a path the Space already holds', async () => {
    // The regression this guards: scanning before pulling published every local
    // file blind, so binding to a populated Space produced two documents at one
    // path — which no amount of later reconciling can merge back together.
    const other = new FakeVault({ 'note.md': 'their version' })
    const space = new MemoryBackend()
    await new VaultSession(other, space, hostSaving([]), options).resume()

    const mine = new FakeVault({ 'note.md': 'my version' })
    await bind(mine, space, [])

    const atNotePath = space.listSync().filter((d) => d.record.path === 'note.md')
    expect(atNotePath).toHaveLength(1)
  })

  it('merges with a populated Space rather than replacing or duplicating it', async () => {
    const other = new FakeVault({ 'note.md': 'their version', 'only-theirs.md': 't' })
    const space = new MemoryBackend()
    await new VaultSession(other, space, hostSaving([]), options).resume()

    const mine = new FakeVault({ 'note.md': 'my version', 'only-mine.md': 'm' })
    await bind(mine, space, [])

    // Both sides' documents survive, and the one genuine collision is kept as a
    // conflict copy rather than one version quietly winning.
    expect((await mine.list()).sort()).toEqual([
      'note (conflict from laptop 2026-08-22).md',
      'note.md',
      'only-mine.md',
      'only-theirs.md',
    ])
    expect(await mine.read('note.md')).toBe('my version')
  })

  it('adopts rather than republishes when both sides already agree', async () => {
    const space = new MemoryBackend()
    await new VaultSession(new FakeVault({ 'note.md': 'same' }), space, hostSaving([]), options).resume()

    await bind(new FakeVault({ 'note.md': 'same' }), space, [])

    expect(space.listSync()).toHaveLength(1)
  })
})

describe('VaultSession — rebinding to a different Space', () => {
  /**
   * Stands in for the plugin: one settings object the session saves into, and
   * the same order `selectSpace` does things in. The order is the whole point —
   * a session flushes and saves as it is disposed, so anything cleared before
   * that is written straight back.
   */
  function plugin(vault: FakeVault) {
    const settings: { syncState: SyncState } = { syncState: emptyState() }
    let session: VaultSession | null = null
    const host: SessionHost = {
      notice: () => {}, status: () => {}, schedule: () => () => {},
      save: async (s) => { settings.syncState = s },
    }
    return {
      settings,
      touch: (path: string) => session?.touch(path),
      async selectSpace(space: MemoryBackend) {
        await session?.dispose()
        settings.syncState = emptyState()
        session = new VaultSession(vault, space, host, options, settings.syncState)
        await session.resume()
      },
    }
  }

  it('does not carry the old Space\'s tracked documents into the new one', async () => {
    const vault = new FakeVault({ 'personal.md': 'my private note' })
    const p = plugin(vault)
    const spaceA = new MemoryBackend()
    await p.selectSpace(spaceA)

    // Type, then rebind before the debounce fires. Disposing flushes that edit,
    // which saves sync state — and if that lands after the state was cleared,
    // the new Space starts out believing it once held every one of these files.
    await vault.write('personal.md', 'edited just now')
    p.touch('personal.md')

    await p.selectSpace(new MemoryBackend())

    // Every one of those documents would look deleted from the new Space's
    // point of view, and a delete the reconciler believes in is a delete.
    expect(await vault.list()).toEqual(['personal.md'])
    expect(await vault.read('personal.md')).toBe('edited just now')
  })

  it('publishes the queued edit to the Space it was made in', async () => {
    const vault = new FakeVault({ 'personal.md': 'original' })
    const p = plugin(vault)
    const spaceA = new MemoryBackend()
    await p.selectSpace(spaceA)

    await vault.write('personal.md', 'edited just now')
    p.touch('personal.md')
    await p.selectSpace(new MemoryBackend())

    expect(spaceA.listSync()[0]!.record.content).toBe('edited just now')
  })

  it('starts the new Space from nothing, whatever the old one knew', async () => {
    const vault = new FakeVault({ 'a.md': 'x' })
    const p = plugin(vault)
    await p.selectSpace(new MemoryBackend())
    const before = Object.keys(p.settings.syncState.docs).length

    const spaceB = new MemoryBackend()
    await p.selectSpace(spaceB)

    expect(before).toBe(1)
    // Re-tracked against B, not inherited from A.
    expect(Object.values(p.settings.syncState.docs).map((d) => d.path)).toEqual(['a.md'])
    expect(spaceB.listSync()).toHaveLength(1)
  })
})

describe('VaultSession — what waits to be downloaded', () => {
  const bytes = (n: number) => new Uint8Array(n).fill(7)

  async function receiving(files: Record<string, Uint8Array | string>) {
    const space = new MemoryBackend()
    await new VaultSession(new FakeVault(files), space, fakeHost().host, options).fullSync()
    const phone = new FakeVault()
    const session = new VaultSession(phone, space, fakeHost().host, options)
    await session.fullSync()
    return { phone, session }
  }

  it('downloads a PDF under the limit straight away', async () => {
    const { phone, session } = await receiving({ 'doc.pdf': bytes(1024 * 1024) })

    expect(session.pendingAttachments()).toEqual([])
    expect(phone.files.has('doc.pdf')).toBe(true)
  })

  it('waits on one over the limit, and says how big it is', async () => {
    const size = EAGER_BLOB_LIMIT + 1024
    const { phone, session } = await receiving({ 'doc.pdf': bytes(size) })

    expect(session.pendingAttachments()).toEqual([
      { rkey: expect.any(String), path: 'doc.pdf', size },
    ])
    expect(phone.files.has('doc.pdf')).toBe(false)
  })

  it('downloads it on request, and stops reporting it', async () => {
    const { phone, session } = await receiving({ 'doc.pdf': bytes(EAGER_BLOB_LIMIT + 1024) })

    await session.downloadAll()

    expect(phone.files.has('doc.pdf')).toBe(true)
    expect(session.pendingAttachments()).toEqual([])
  })

  it('never waits on a note, whatever its size', async () => {
    const { session } = await receiving({ 'huge.md': 'x'.repeat(EAGER_BLOB_LIMIT + 1024) })

    expect(session.pendingAttachments()).toEqual([])
  })
})

describe('VaultSession — an empty backend is not a mass deletion', () => {
  it('does not delete the vault when pointed at a backend that knows nothing', async () => {
    // What the in-memory developer command does. Handing real sync state to an
    // empty backend makes every tracked document look deleted from the remote,
    // and the reconciler acts on deletions it believes in.
    const space = new MemoryBackend()
    const vault = new FakeVault({ 'a.md': 'one', 'b.md': 'two' })
    const saved: SyncState[] = []
    const real = new VaultSession(vault, space, hostSaving(saved), options)
    await real.fullSync()
    const stateForTheRealSpace = saved.at(-1)!
    expect(Object.keys(stateForTheRealSpace.docs)).toHaveLength(2)

    // Starting from nothing is what makes it safe.
    const scratch = new VaultSession(new FakeVault({ 'a.md': 'one', 'b.md': 'two' }),
      new MemoryBackend(), fakeHost().host, options, emptyState())
    await scratch.fullSync()

    expect((await vault.list()).sort()).toEqual(['a.md', 'b.md'])
  })

  it('deletes everything if the old state is carried across, which is the trap', async () => {
    const space = new MemoryBackend()
    const vault = new FakeVault({ 'a.md': 'one', 'b.md': 'two' })
    const saved: SyncState[] = []
    await new VaultSession(vault, space, hostSaving(saved), options).fullSync()

    // Pinning the failure mode rather than the fix: this is what the developer
    // command used to do, and it emptied the vault.
    const wrong = new VaultSession(vault, new MemoryBackend(), fakeHost().host, options, saved.at(-1)!)
    await wrong.fullSync()

    expect(await vault.list()).toEqual([])
  })
})

describe('VaultSession — deleting a folder', () => {
  async function twoDevices(files: Record<string, string>) {
    const space = new MemoryBackend()
    const laptop = new FakeVault(files)
    const phone = new FakeVault()
    const a = new VaultSession(laptop, space, fakeHost().host, options)
    const b = new VaultSession(phone, space, fakeHost().host, options)
    await a.fullSync()
    await b.fullSync()
    return { space, laptop, phone, a, b }
  }

  it('carries every document in the folder to the other device', async () => {
    const { space, laptop, phone, a, b } = await twoDevices({
      'Trip/day one.md': 'arrived',
      'Trip/day two.md': 'left',
      'Keep/other.md': 'untouched',
    })
    expect(await phone.list()).toHaveLength(3)

    // Obsidian reports the folder going. The documents inside it have to be
    // found by prefix, or the other device keeps all of them.
    await laptop.delete('Trip/day one.md')
    await laptop.delete('Trip/day two.md')
    await a.deletedFolder('Trip')
    await b.sync()

    expect(space.listSync().map((d) => d.record.path)).toEqual(['Keep/other.md'])
    expect(await phone.list()).toEqual(['Keep/other.md'])
  })

  it('leaves documents outside the folder alone', async () => {
    const { space, laptop, a } = await twoDevices({
      'Trip/a.md': 'x',
      'Trips-elsewhere.md': 'not in that folder',
    })

    await laptop.delete('Trip/a.md')
    await a.deletedFolder('Trip')

    // A prefix match without the slash would have taken Trips-elsewhere.md too.
    expect(space.listSync().map((d) => d.record.path)).toEqual(['Trips-elsewhere.md'])
  })

  it('tidies the folder away on the other device once it is empty', async () => {
    const { laptop, phone, a, b } = await twoDevices({ 'Trip/only.md': 'x' })

    await laptop.delete('Trip/only.md')
    await a.deletedFolder('Trip')
    await b.sync()

    expect(await phone.list()).toEqual([])
    // An empty folder left behind reads as a delete that did not arrive.
    expect(phone.emptiedFolders).toContain('Trip')
  })

  it('does nothing for a folder that held nothing tracked', async () => {
    const { space, a } = await twoDevices({ 'Keep/other.md': 'x' })

    await a.deletedFolder('Empty')

    expect(space.listSync()).toHaveLength(1)
  })
})

describe('VaultSession — polling cadence', () => {
  const settle = () => new Promise((r) => setTimeout(r, 0))
  // pollMs is the ceiling, activePollMs the floor.
  const cadence = { ...options, pollMs: 40_000, activePollMs: 5_000 }

  function live() {
    const space = new MemoryBackend()
    const vault = new FakeVault({ 'note.md': 'hello' })
    const h = fakeHost()
    const session = new VaultSession(vault, space, h.host, cadence)
    return { space, vault, h, session }
  }

  /** Fire the pending timer and let the sync it starts finish. */
  async function fire(h: ReturnType<typeof fakeHost>) {
    const timer = h.timers[0]!
    timer.fn()
    await settle()
  }

  it('starts fast', () => {
    const { session, h } = live()
    session.start()

    expect(h.timers).toHaveLength(1)
    expect(h.timers[0]!.ms).toBe(5_000)
  })

  it('backs off while nothing is happening, up to the ceiling', async () => {
    const { session, h } = live()
    session.start()

    const seen: number[] = []
    for (let i = 0; i < 5; i++) {
      seen.push(h.timers[0]!.ms)
      await fire(h)
    }

    expect(seen).toEqual([5_000, 10_000, 20_000, 40_000, 40_000])
  })

  it('drops back to fast the moment a file is edited', async () => {
    const { session, h } = live()
    session.start()
    await fire(h)
    await fire(h)
    expect(h.timers[0]!.ms).toBe(20_000)

    session.touch('note.md')

    expect(h.timers[0]!.ms).toBe(5_000)
  })

  it('drops back to fast when a poll finds a remote change', async () => {
    const space = new MemoryBackend()
    const h = fakeHost()
    const session = new VaultSession(new FakeVault(), space, h.host, cadence)
    session.start()
    await fire(h)
    await fire(h)
    expect(h.timers[0]!.ms).toBe(20_000)

    // Another device publishes a note.
    await new VaultSession(new FakeVault({ 'from-phone.md': 'hi' }), space, fakeHost().host, cadence).fullSync()
    await fire(h)

    expect(h.timers[0]!.ms).toBe(5_000)
  })

  it('keeps exactly one timer alive, and none after dispose', async () => {
    const { session, h } = live()
    session.start()
    await fire(h)
    session.touch('note.md')
    await fire(h)

    expect(h.timers).toHaveLength(1)
    await session.dispose()
    expect(h.timers).toEqual([])
  })

  it('syncs on returning to the foreground', async () => {
    const space = new MemoryBackend()
    const vault = new FakeVault()
    const h = fakeHost()
    const session = new VaultSession(vault, space, h.host, cadence)
    session.start()
    await fire(h)
    await fire(h)

    await new VaultSession(new FakeVault({ 'elsewhere.md': 'written' }), space, fakeHost().host, cadence).fullSync()
    await session.focused()

    expect(await vault.read('elsewhere.md')).toBe('written')
    expect(h.timers[0]!.ms).toBe(5_000)
  })
})

describe('VaultSession — commit rate', () => {
  it('publishes an edit once typing pauses', async () => {
    const space = new MemoryBackend()
    const vault = new FakeVault({ 'note.md': 'hello' })
    const session = new VaultSession(vault, space, fakeHost().host, { ...options, idleMs: 5 })
    await session.fullSync()

    await vault.write('note.md', 'typed something')
    session.touch('note.md')
    await new Promise((r) => setTimeout(r, 30))

    expect(space.listSync()[0]!.record.content).toBe('typed something')
  })

  it('does not commit again inside the floor, but never loses the edit', async () => {
    const space = new MemoryBackend()
    const vault = new FakeVault({ 'note.md': 'hello' })
    const session = new VaultSession(vault, space, fakeHost().host,
      { ...options, idleMs: 5, minCommitMs: 60_000 })
    await session.fullSync()

    await vault.write('note.md', 'first')
    session.touch('note.md')
    await new Promise((r) => setTimeout(r, 30))
    expect(space.listSync()[0]!.record.content).toBe('first')

    // Straight back to typing. The idle timer must not fire again inside the
    // floor, or stop-start typing becomes a commit every few seconds.
    await vault.write('note.md', 'second')
    session.touch('note.md')
    await new Promise((r) => setTimeout(r, 30))
    expect(space.listSync()[0]!.record.content).toBe('first')

    // Closing the vault ignores the floor, because the alternative is losing it.
    await session.dispose()
    expect(space.listSync()[0]!.record.content).toBe('second')
  })
})

describe('VaultSession — what the status panel shows', () => {
  it('counts what the engine is holding', async () => {
    const space = new MemoryBackend()
    const vault = new FakeVault({ 'a.md': 'x', 'b.md': 'y' })
    const session = new VaultSession(vault, space, fakeHost().host, options)
    await session.fullSync()

    const status = session.status()
    expect(status.tracked).toBe(2)
    expect(status.unsent).toBe(0)
    expect(status.deferred).toBe(0)
  })

  it('records when a sync last succeeded', async () => {
    const session = new VaultSession(new FakeVault(), new MemoryBackend(), fakeHost().host, options)
    expect(session.status().lastSyncAt).toBeNull()

    await session.sync()

    expect(session.status().lastSyncAt).toBe(now().getTime())
    expect(session.status().lastError).toBeNull()
  })

  it('keeps the reason a sync failed after the Notice would have gone', async () => {
    const broken = new MemoryBackend()
    broken.pull = async () => { throw new Error('the host is unreachable') }
    const session = new VaultSession(new FakeVault(), broken, fakeHost().host, options)

    await session.sync()

    expect(session.status().lastError).toMatch(/unreachable/)
    expect(session.status().activity[0]!.message).toMatch(/unreachable/)
  })

  it('does not interrupt with a Notice every time a flaky connection fails', async () => {
    const broken = new MemoryBackend()
    broken.pull = async () => { throw new Error('ETIMEDOUT') }
    const h = fakeHost()
    const session = new VaultSession(new FakeVault(), broken, h.host, options)

    await session.sync()
    await session.sync()

    // It is in the panel, not in the user's face.
    expect(h.notices).toEqual([])
    expect(session.status().activity).toHaveLength(2)
  })

  it('still interrupts for a scope failure, which only the user can fix', async () => {
    const broken = new MemoryBackend()
    broken.pull = async () => { throw new Error('ScopeMissingError: needs reauthorisation') }
    const h = fakeHost()
    const session = new VaultSession(new FakeVault(), broken, h.host, options)

    await session.sync()

    expect(h.notices).toHaveLength(1)
    expect(h.notices[0]!.severity).toBe('warn')
  })

  it('clears the last error once a sync gets through', async () => {
    const flaky = new MemoryBackend()
    let fail = true
    const good = flaky.pull.bind(flaky)
    flaky.pull = async (c) => { if (fail) throw new Error('down'); return good(c) }
    const session = new VaultSession(new FakeVault(), flaky, fakeHost().host, options)

    await session.sync()
    expect(session.status().lastError).not.toBeNull()

    fail = false
    await session.sync()
    expect(session.status().lastError).toBeNull()
  })

  it('remembers what it told the user, newest first', async () => {
    const space = new MemoryBackend()
    const laptop = new FakeVault({ 'big.mp4': huge })
    await new VaultSession(laptop, space, fakeHost().host, options).fullSync()

    const session = new VaultSession(new FakeVault(), space, fakeHost().host, options)
    await session.fullSync()
    await session.downloadAll()

    const messages = session.status().activity.map((a) => a.message)
    expect(messages[0]).toMatch(/downloaded/i)
    expect(messages.some((m) => /Downloading 1 attachment/.test(m))).toBe(true)
  })

  it('keeps the log to a tail rather than letting it grow forever', async () => {
    const broken = new MemoryBackend()
    broken.pull = async () => { throw new Error('down') }
    const session = new VaultSession(new FakeVault(), broken, fakeHost().host, options)

    for (let i = 0; i < 60; i++) await session.sync()

    expect(session.status().activity).toHaveLength(50)
  })

  it('reports the poll cadence, so a slow vault is explicable', async () => {
    const h = fakeHost()
    const session = new VaultSession(new FakeVault(), new MemoryBackend(), h.host,
      { ...options, pollMs: 40_000, activePollMs: 5_000 })
    session.start()

    expect(session.status().pollDelayMs).toBe(5_000)
  })
})

describe('VaultSession — status', () => {
  it('counts unsent edits while typing', async () => {
    const h = fakeHost()
    const session = new VaultSession(new FakeVault({ 'a.md': 'x' }), new MemoryBackend(), h.host, options)

    session.touch('a.md')
    expect(h.statusText()).toBe('atvault: 1 pending')

    await session.flush()
    await session.sync()
    expect(h.statusText()).toBe('atvault: idle')
  })

  it('says how much is waiting to be downloaded', async () => {
    const space = new MemoryBackend()
    const laptop = new FakeVault({ 'big.mp4': huge })
    await new VaultSession(laptop, space, fakeHost().host, options).fullSync()

    const h = fakeHost()
    const session = new VaultSession(new FakeVault(), space, h.host, options)
    await session.fullSync()

    expect(h.statusText()).toBe('atvault: idle · 1 not downloaded')
  })
})
