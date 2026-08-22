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

  constructor(
    private readonly flushFn: (paths: string[]) => Promise<void>,
    private readonly idleMs = 10_000,
  ) {}

  markDirty(path: string): void {
    this.dirty.add(path)
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), this.idleMs)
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
    }

    if (this.again) { this.again = false; await this.flush() }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
