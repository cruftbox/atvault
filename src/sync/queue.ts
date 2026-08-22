/**
 * Obsidian fires a modify event every few seconds while someone types, and each
 * commit to a repo is signed and rate-limited. Committing per keystroke-burst
 * would burn an account's write budget writing intermediate states nobody wants.
 *
 * So: coalesce per path, wait for a pause, then flush everything dirty as one
 * batch. Flushes are also forced on close and blur, because the alternative is
 * losing the last ten seconds of a session.
 */
export class WriteQueue {
  private dirty = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight: Promise<void> | null = null
  private again = false
  private lastFlushAt = 0

  constructor(
    private readonly flushFn: (paths: string[]) => Promise<void>,
    private readonly idleMs = 10_000,
    /**
     * Floor on how often edits are committed automatically.
     *
     * A short idle window is what makes another device see an edit quickly, but
     * on its own it would turn stop-start typing into a commit every few
     * seconds — each one signed, rate-limited, and a repo revision that makes
     * every other client re-sync. Explicit flushes ignore this: closing the
     * vault or switching away must never hold on to an edit.
     */
    private readonly minIntervalMs = 0,
  ) {}

  markDirty(path: string): void {
    this.dirty.add(path)
    this.arm()
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer)
    const since = Date.now() - this.lastFlushAt
    const wait = Math.max(this.idleMs, this.minIntervalMs - since)
    this.timer = setTimeout(() => void this.flush(), wait)
  }

  /** Commit now, but only if the floor has passed. */
  async flushIfDue(): Promise<void> {
    if (this.dirty.size === 0) return
    if (Date.now() - this.lastFlushAt < this.minIntervalMs) return
    await this.flush()
  }

  get pending(): number { return this.dirty.size }

  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (this.inFlight) { this.again = true; return this.inFlight }
    if (this.dirty.size === 0) return

    const batch = [...this.dirty]
    this.dirty.clear()

    this.inFlight = (async () => {
      try {
        await this.flushFn(batch)
      } catch {
        // Put them back: an unreachable PDS must not silently drop local edits.
        for (const p of batch) this.dirty.add(p)
      }
    })()

    try {
      await this.inFlight
    } finally {
      this.inFlight = null
      this.lastFlushAt = Date.now()
    }

    if (this.again) { this.again = false; await this.flush() }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
