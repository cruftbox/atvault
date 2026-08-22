/**
 * The subset of Obsidian's vault we actually use.
 *
 * Obsidian's vault adapter is not a pluggable extension point — a plugin cannot
 * back a TFile with a remote record. So the local folder is a real working copy
 * and this port is how we drive it. Keeping it this narrow is also what lets the
 * whole sync engine be tested without launching Obsidian.
 */
/** What the filesystem can tell us about a file without opening it. */
export interface FileStat {
  mtime: number
  size: number
}

export interface VaultPort {
  /** Every file, not only Markdown — attachments are documents too. */
  list(): Promise<string[]>
  /**
   * Modification time and size, or undefined if there is no such file.
   *
   * Cheap enough to call for every file in a vault, which is the point: it lets
   * a full re-derivation skip reading and hashing files that demonstrably have
   * not changed since we last agreed with the Space about them.
   */
  stat(path: string): Promise<FileStat | undefined>
  read(path: string): Promise<string>
  readBinary(path: string): Promise<Uint8Array>
  write(path: string, content: string): Promise<void>
  writeBinary(path: string, data: Uint8Array): Promise<void>
  move(from: string, to: string): Promise<void>
  delete(path: string): Promise<void>
  exists(path: string): Promise<boolean>
}

export class FakeVault implements VaultPort {
  files = new Map<string, Uint8Array>()

  /** Stands in for a clock. Every write advances it, as a real mtime would. */
  private clock = 0
  private mtimes = new Map<string, number>()

  constructor(init: Record<string, string | Uint8Array> = {}) {
    for (const [k, v] of Object.entries(init)) {
      this.files.set(k, typeof v === 'string' ? new TextEncoder().encode(v) : v)
      this.mtimes.set(k, ++this.clock)
    }
  }

  async list() { return [...this.files.keys()].sort() }
  async stat(path: string) {
    const v = this.files.get(path)
    if (v === undefined) return undefined
    return { mtime: this.mtimes.get(path) ?? 0, size: v.byteLength }
  }
  async read(path: string) {
    return new TextDecoder().decode(await this.readBinary(path))
  }
  async readBinary(path: string) {
    const v = this.files.get(path)
    if (v === undefined) throw new Error(`no such file: ${path}`)
    return v
  }
  async write(path: string, content: string) {
    this.files.set(path, new TextEncoder().encode(content))
    this.mtimes.set(path, ++this.clock)
  }
  async writeBinary(path: string, data: Uint8Array) {
    this.files.set(path, data)
    this.mtimes.set(path, ++this.clock)
  }
  async move(from: string, to: string) {
    if (from === to) return
    const v = this.files.get(from)
    if (v === undefined) return
    const mtime = this.mtimes.get(from) ?? 0
    this.files.delete(from)
    this.mtimes.delete(from)
    this.files.set(to, v)
    // A move does not touch the content, so it does not touch the mtime.
    this.mtimes.set(to, mtime)
  }
  async delete(path: string) { this.files.delete(path); this.mtimes.delete(path) }
  async exists(path: string) { return this.files.has(path) }
}
