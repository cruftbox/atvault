// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import { describeError } from './backend/xrpc'
import type { SpaceBackend } from './backend/types'
import { isTextDocument } from './model/media'
import { referencedAmong } from './model/references'
import type { VaultPort } from './platform/vault'
import { SyncEngine, type DeferredDoc } from './sync/engine'
import { WriteQueue } from './sync/queue'
import { emptyState, type SyncState } from './sync/state'

export type SessionStatus = 'idle' | 'pending' | 'syncing' | 'offline'

/** Something the vault did, or failed to do, worth showing after the fact. */
export interface ActivityEntry {
  at: number
  severity: 'info' | 'warn'
  message: string
}

/**
 * What the vault is doing, for somewhere a person can look.
 *
 * The status bar has room for one word and a Notice is gone in twelve seconds,
 * which between them mean a sync that failed while nobody was watching leaves no
 * trace. This is that trace.
 */
export interface SyncStatus {
  state: SessionStatus
  /** When a sync last finished without error. */
  lastSyncAt: number | null
  /** Why the last attempt failed, still here after the Notice has gone. */
  lastError: string | null
  tracked: number
  /** Edits typed but not yet committed. */
  unsent: number
  deferred: number
  /** How far through the Space's history we are. */
  cursor: string | null
  /** How long until the next poll, at the current cadence. */
  pollDelayMs: number
  activity: ActivityEntry[]
}

/** Kept small: this is a tail, not a log file. */
const ACTIVITY_LIMIT = 50

/**
 * What a session needs from whatever is hosting it.
 *
 * Four things, none of them Obsidian-shaped: somewhere to put a message,
 * somewhere to put a status, a way to run something on an interval, and
 * somewhere to keep sync state. The Obsidian plugin satisfies these with
 * `Notice`, the status bar, `window.setInterval` and `saveData`; a test
 * satisfies them with four closures.
 */
export interface SessionHost {
  notice(severity: 'info' | 'warn', message: string): void
  status(text: string): void
  /**
   * Run `fn` once, `ms` from now. Returns a cancel.
   *
   * One-shot rather than an interval, because the session picks each delay: it
   * polls quickly while a vault is being edited and backs off once it is not.
   */
  schedule(ms: number, fn: () => void): () => void
  save(state: SyncState): Promise<void>
}

export interface SessionOptions {
  device: string
  /** How long typing must pause before edits are committed. */
  idleMs?: number
  /** The slowest we ever poll, once a vault has gone quiet. */
  pollMs?: number
  /** The fastest we poll, while something is actually happening. */
  activePollMs?: number
  /** Floor on how often edits are committed automatically. */
  minCommitMs?: number
  now?: () => Date
  /** Which paths sync at all; passed to the engine. Omitted means every path. */
  syncable?: (path: string) => boolean
}

/**
 * Cadence is not a setting.
 *
 * These were two sliders, from when the poll was a fixed interval and its cost
 * was worth trading against freshness. The poll now adapts on its own — fast
 * while a vault is live, backing off when it is not — so a number here would be
 * asking the user to tune something the vault already tunes, and to understand
 * the commit-rate interaction below to do it well.
 */
const IDLE_MS = 3_000
const POLL_CEILING_MS = 60_000

/**
 * How fast we poll while a vault is live.
 *
 * This also sets the ceiling on commit rate during sustained typing, which is
 * why it is not lower. Our own commit moves the revision, so the next poll
 * re-derives, and re-deriving reconciles — which publishes whatever newer edits
 * it finds. The write queue's floor governs the typing path; this governs that
 * one. Ten seconds is six times quicker than the old fixed poll and still bounds
 * a hard typing session to a few commits a minute.
 */
const ACTIVE_POLL_MS = 10_000
const MIN_COMMIT_MS = 15_000

/**
 * One vault, bound to one Space, for as long as the binding lasts.
 *
 * This is where the decisions live that used to be spread through the plugin
 * entry point: when to sync, what to do with a vault event, which deferred
 * attachments an opened note actually needs, and what the status bar should say.
 * None of it needs Obsidian, so all of it can be tested.
 *
 * The plugin above this is an adapter — vault events in, notices out — and the
 * engine below it is untouched by any of it.
 */
export class VaultSession {
  private readonly engine: SyncEngine
  private readonly queue: WriteQueue
  private stopPolling: (() => void) | null = null
  private pollDelay = 0
  private state: SessionStatus = 'idle'
  private activity: ActivityEntry[] = []
  private lastSyncAt: number | null = null
  private lastError: string | null = null
  private disposed = false

  constructor(
    vault: VaultPort,
    backend: SpaceBackend,
    private readonly host: SessionHost,
    private readonly opts: SessionOptions,
    state: SyncState = emptyState(),
  ) {
    this.engine = new SyncEngine(
      vault,
      backend,
      {
        device: opts.device,
        ...(opts.now ? { now: opts.now } : {}),
        ...(opts.syncable ? { syncable: opts.syncable } : {}),
        onNotice: (severity, message) => this.announce(severity, message),
        // The engine saves its own state, after every operation it completes —
        // until this session is disposed. A save landing after that belongs to a
        // binding that no longer exists, and would overwrite whatever replaced it.
        store: { save: async (s) => { if (!this.disposed) await host.save(s) } },
      },
      state,
    )

    this.queue = new WriteQueue(
      async (paths) => { await this.engine.pushPaths(paths) },
      opts.idleMs ?? IDLE_MS,
      opts.minCommitMs ?? MIN_COMMIT_MS,
    )
  }

  /** Note something happened. The only way into the log, so the cap holds. */
  private record(severity: 'info' | 'warn', message: string): void {
    this.activity.unshift({ at: this.clock(), severity, message })
    if (this.activity.length > ACTIVITY_LIMIT) this.activity.length = ACTIVITY_LIMIT
  }

  /** Tell the user, and remember having told them. */
  private announce(severity: 'info' | 'warn', message: string): void {
    this.record(severity, message)
    this.host.notice(severity, message)
  }

  private clock(): number {
    return (this.opts.now?.() ?? new Date()).getTime()
  }

  /** Everything a status panel needs, and nothing that costs a vault walk. */
  status(): SyncStatus {
    const { tracked, deferred, cursor } = this.engine.stats()
    return {
      state: this.state,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      tracked,
      unsent: this.queue.pending,
      deferred,
      cursor,
      pollDelayMs: this.pollDelay,
      activity: [...this.activity],
    }
  }

  private get pollCeilingMs(): number {
    return this.opts.pollMs ?? POLL_CEILING_MS
  }

  private get activePollMs(): number {
    return Math.min(this.opts.activePollMs ?? ACTIVE_POLL_MS, this.pollCeilingMs)
  }

  /**
   * Begin polling and report ready.
   *
   * The cadence is adaptive: start fast, double the gap after each poll that
   * finds nothing, and drop straight back to fast the moment anything happens on
   * either side. A quiet vault settles to one revision check per `pollMs`; a
   * live one stays within a few seconds of its other devices.
   */
  start(): void {
    this.pollDelay = this.activePollMs
    this.armPoll()
    this.setStatus('idle')
  }

  private armPoll(): void {
    this.stopPolling?.()
    this.stopPolling = this.host.schedule(this.pollDelay, () => void this.tick())
  }

  private async tick(): Promise<void> {
    const moved = await this.sync()
    this.pollDelay = moved ? this.activePollMs : Math.min(this.pollDelay * 2, this.pollCeilingMs)
    this.armPoll()
  }

  /** Something happened. Go back to watching closely. */
  private quicken(): void {
    if (!this.stopPolling) return
    this.pollDelay = this.activePollMs
    this.armPoll()
  }

  /**
   * Obsidian came back to the foreground.
   *
   * Whatever happened elsewhere while it was in the background is the thing the
   * user is about to look at, so this is the one moment worth spending a round
   * trip on unconditionally.
   */
  async focused(): Promise<void> {
    this.quicken()
    await this.syncNow()
  }

  /** Sync, committing anything queued rather than waiting for the floor. */
  async syncNow(): Promise<boolean> {
    await this.queue.flush()
    return this.sync()
  }

  /**
   * Pull, then push.
   *
   * Spaces have no compare-and-swap, so this ordering is the only thing standing
   * between a concurrent remote write and a silent overwrite: whatever is already
   * published gets merged into the local copy before that copy is written back.
   */
  async sync(): Promise<boolean> {
    this.setStatus('syncing')
    try {
      const moved = await this.engine.pull()
      const unsent = this.queue.pending > 0
      await this.queue.flushIfDue()
      this.lastSyncAt = this.clock()
      this.lastError = null
      this.setStatus('idle')
      return moved || unsent
    } catch (err) {
      console.error('[atvault] sync failed', err)
      this.lastError = describeError(err)
      this.setStatus('offline')
      // Only a scope failure gets a Notice — it is the one the user must act on,
      // and a flapping connection should not interrupt them every ten seconds.
      // Everything else waits in the status panel.
      if (/ScopeMissing/i.test(String(err))) this.announce('warn', describeError(err))
      else this.record('warn', this.lastError)
      return false
    }
  }

  /**
   * Pick up where we left off.
   *
   * Scans the working copy first, because a note edited in another app while
   * Obsidian was closed fires no vault event — nothing else would ever notice
   * it. The scan trusts recorded mtimes, so it reads only what actually moved.
   */
  async resume(): Promise<void> {
    // Pull first, then scan — the same ordering everything else rests on, and it
    // matters most here. Scanning first publishes every untracked file blind,
    // which on a Space we have no sync state for means publishing a second
    // document at a path the Space already holds. Pulling first pairs the two by
    // path, so a first look at a Space merges with it instead of duplicating it.
    await this.sync()
    this.setStatus('syncing')
    try {
      await this.engine.scanLocal()
    } catch (err) {
      console.error('[atvault] startup scan failed', err)
      this.lastError = describeError(err)
      this.record('warn', `Startup scan failed — ${this.lastError}`)
    }
    this.setStatus('idle')
  }

  /** Enumerate both sides completely. First run, and after switching spaces. */
  async fullSync(): Promise<void> {
    this.setStatus('syncing')
    try {
      await this.engine.fullSync()
      this.setStatus('idle')
    } catch (err) {
      console.error('[atvault] full sync failed', err)
      this.lastError = describeError(err)
      this.setStatus('offline')
    }
  }

  /** A file was created or modified. */
  touch(path: string): void {
    this.queue.markDirty(path)
    this.quicken()
    this.setStatus('pending')
  }

  async renamed(from: string, to: string): Promise<void> {
    await this.engine.observeRename(from, to)
  }

  /** A folder went. Everything that was in it went with it. */
  async deletedFolder(path: string): Promise<void> {
    await this.engine.observeFolderDelete(path)
  }

  /** A live delete event — the only evidence we accept for propagating one. */
  async deleted(path: string): Promise<void> {
    await this.engine.observeDelete(path)
  }

  /**
   * A note was opened, so fetch the attachments it actually points at.
   *
   * A deferred image is a broken embed until something asks for it. Opening the
   * attachment itself counts as asking.
   */
  async opened(path: string, read: () => Promise<string>): Promise<void> {
    const pending = this.engine.deferred()
    if (pending.length === 0) return

    if (pending.some((d) => d.path === path)) {
      await this.engine.materialize([path])
      this.setStatus(this.state)
      return
    }

    if (!isTextDocument(path)) return
    const wanted = referencedAmong(await read(), pending.map((d) => d.path))
    if (wanted.length === 0) return

    this.announce('info', `Fetching ${wanted.length} attachment${wanted.length === 1 ? '' : 's'}…`)
    await this.engine.materialize(wanted)
    this.setStatus(this.state)
  }

  /** Everything still on the shelf. */
  pendingAttachments(): DeferredDoc[] {
    return this.engine.deferred()
  }

  async downloadAll(): Promise<void> {
    const pending = this.pendingAttachments()
    if (pending.length === 0) {
      this.announce('info', 'Nothing pending.')
      return
    }

    const mb = Math.round(pending.reduce((n, d) => n + d.size, 0) / (1024 * 1024))
    this.announce('info', `Downloading ${pending.length} attachment${pending.length === 1 ? '' : 's'} (~${mb} MB)…`)
    try {
      await this.engine.materialize(pending.map((d) => d.path))
      this.setStatus(this.state)
      this.announce('info', 'Attachments downloaded.')
    } catch (err) {
      console.error('[atvault] attachment download failed', err)
      this.announce('warn', `Download failed — ${describeError(err)}`)
    }
  }

  /** Commit whatever is queued right now. */
  flush(): Promise<void> {
    return this.queue.flush()
  }

  async dispose(): Promise<void> {
    this.stopPolling?.()
    this.stopPolling = null
    // Flush before detaching the store, so the last edits are both published and
    // recorded — then nothing more from this session can reach the settings.
    await this.queue.flush()
    this.queue.dispose()
    this.disposed = true
  }

  private setStatus(state: SessionStatus): void {
    this.state = state
    const unsent = this.queue.pending
    if (state === 'pending' && unsent > 0) {
      this.host.status(`atvault: ${unsent} pending`)
      return
    }
    const waiting = this.engine.deferred().length
    this.host.status(waiting > 0 ? `atvault: ${state} · ${waiting} not downloaded` : `atvault: ${state}`)
  }
}
