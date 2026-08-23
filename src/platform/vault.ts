/**
 * The subset of Obsidian's vault we actually use.
 *
 * Obsidian's vault adapter is not a pluggable extension point — a plugin cannot
 * back a TFile with a remote record. So the local folder is a real working copy
 * and this port is how we drive it. Keeping it this narrow is also what lets the
 * whole sync engine be tested without launching Obsidian.
 */
/**
 * The folder a path sits in, or null when it sits at the root.
 *
 * Null matters. `lastIndexOf('/')` returns -1 for a root-level path, and
 * slicing to -1 quietly drops the last character instead, so `note.md` became
 * the folder `note.m` and every note in a vault root created one.
 */
export function parentPath(path: string): string | null {
  const at = path.lastIndexOf('/')
  return at > 0 ? path.slice(0, at) : null
}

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
  /**
   * Remove a folder, but only if nothing is left in it.
   *
   * Applying a remote deletion empties the folder its document was in, and an
   * empty folder left behind reads as "the delete did not arrive". Conditional
   * on being empty, so a folder holding anything the user still has is never
   * touched.
   */
  deleteFolderIfEmpty(path: string): Promise<void>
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
  /** Folders are implied by paths here, so there is nothing to remove. Recorded
   *  so tests can see what the engine asked for. */
  emptiedFolders: string[] = []
  async deleteFolderIfEmpty(path: string) { this.emptiedFolders.push(path) }
  async exists(path: string) { return this.files.has(path) }
}

/**
 * Folders left behind by the parent-path bug, given every file and every empty
 * folder in the vault.
 *
 * The bug took a path's parent with `slice(0, -1)` when there was no slash, so
 * it only ever hit files in the vault root, and the folder it made was always
 * that filename minus its last character: `note.md` made `note.m`, `cat.png`
 * made `cat.pn`.
 *
 * Matching that shape exactly, and only against folders that are empty, is what
 * makes removing them safe. A folder holding anything is never a candidate, and
 * neither is one whose name does not correspond to a file sitting beside it.
 */
export function strandedFolders(files: readonly string[], emptyFolders: readonly string[]): string[] {
  const roots = new Set(files.filter((f) => !f.includes('/')))
  return emptyFolders.filter((folder) => {
    if (folder.includes('/')) return false
    for (const file of roots) if (file.slice(0, -1) === folder) return true
    return false
  })
}
