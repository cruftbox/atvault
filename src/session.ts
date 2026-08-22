import { describeError } from './backend/xrpc'
import type { SpaceBackend } from './backend/types'
import { isTextDocument } from './model/media'
import { referencedAmong } from './model/references'
import type { VaultPort } from './platform/vault'
import { SyncEngine, type DeferredDoc } from './sync/engine'
import { WriteQueue } from './sync/queue'
import { emptyState, type SyncState } from './sync/state'

export type SessionStatus = 'idle' | 'pending' | 'syncing' | 'offline'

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
  /** Run `fn` every `ms` until the returned cancel is called. */
  every(ms: number, fn: () => void): () => void
  save(state: SyncState): Promise<void>
}

export interface SessionOptions {
  device: string
  /** Seconds of no typing before edits are committed. */
  idleMs: number
  /** How often to poll for remote changes. */
  pollMs: number
  now?: () => Date
}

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
  private state: SessionStatus = 'idle'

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
        onNotice: (severity, message) => host.notice(severity, message),
        // The engine saves its own state, after every operation it completes.
        store: { save: (s) => host.save(s) },
      },
      state,
    )

    this.queue = new WriteQueue(async (paths) => {
      await this.engine.pushPaths(paths)
    }, opts.idleMs)
  }

  /** Begin polling and report ready. */
  start(): void {
    this.stopPolling?.()
    this.stopPolling = this.host.every(this.opts.pollMs, () => void this.sync())
    this.setStatus('idle')
  }

  /**
   * Pull, then push.
   *
   * Spaces have no compare-and-swap, so this ordering is the only thing standing
   * between a concurrent remote write and a silent overwrite: whatever is already
   * published gets merged into the local copy before that copy is written back.
   */
  async sync(): Promise<void> {
    this.setStatus('syncing')
    try {
      await this.engine.pull()
      await this.queue.flush()
      this.setStatus('idle')
    } catch (err) {
      console.error('[atvault] sync failed', err)
      this.setStatus('offline')
      if (/ScopeMissing/i.test(String(err))) this.host.notice('warn', describeError(err))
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
    this.setStatus('syncing')
    try {
      await this.engine.scanLocal()
    } catch (err) {
      console.error('[atvault] startup scan failed', err)
    }
    await this.sync()
  }

  /** Enumerate both sides completely. First run, and after switching spaces. */
  async fullSync(): Promise<void> {
    this.setStatus('syncing')
    try {
      await this.engine.fullSync()
      this.setStatus('idle')
    } catch (err) {
      console.error('[atvault] full sync failed', err)
      this.setStatus('offline')
    }
  }

  /** A file was created or modified. */
  touch(path: string): void {
    this.queue.markDirty(path)
    this.setStatus('pending')
  }

  async renamed(from: string, to: string): Promise<void> {
    await this.engine.observeRename(from, to)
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

    this.host.notice('info', `Fetching ${wanted.length} attachment${wanted.length === 1 ? '' : 's'}…`)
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
      this.host.notice('info', 'Nothing pending.')
      return
    }

    const mb = Math.round(pending.reduce((n, d) => n + d.size, 0) / (1024 * 1024))
    this.host.notice('info', `Downloading ${pending.length} attachment${pending.length === 1 ? '' : 's'} (~${mb} MB)…`)
    try {
      await this.engine.materialize(pending.map((d) => d.path))
      this.setStatus(this.state)
      this.host.notice('info', 'Attachments downloaded.')
    } catch (err) {
      console.error('[atvault] attachment download failed', err)
      this.host.notice('warn', `Download failed — ${describeError(err)}`)
    }
  }

  /** Commit whatever is queued right now. */
  flush(): Promise<void> {
    return this.queue.flush()
  }

  async dispose(): Promise<void> {
    this.stopPolling?.()
    this.stopPolling = null
    await this.queue.flush()
    this.queue.dispose()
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
