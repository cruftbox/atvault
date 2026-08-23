import { normalizePath, TFile, TFolder, type Vault } from 'obsidian'
import { parentPath, type VaultPort } from './vault'

export class ObsidianVault implements VaultPort {
  constructor(private readonly vault: Vault) {}

  async list(): Promise<string[]> {
    // Every file, not getMarkdownFiles(): a vault with images that silently
    // do not sync is a broken vault, and people paste screenshots constantly.
    return this.vault.getFiles().map((f) => f.path)
  }

  async stat(path: string): Promise<{ mtime: number; size: number } | undefined> {
    const f = this.vault.getAbstractFileByPath(normalizePath(path))
    if (!(f instanceof TFile)) return undefined
    return { mtime: f.stat.mtime, size: f.stat.size }
  }

  async read(path: string): Promise<string> {
    const f = this.vault.getAbstractFileByPath(normalizePath(path))
    if (!(f instanceof TFile)) throw new Error(`no such file: ${path}`)
    return this.vault.read(f)
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const f = this.vault.getAbstractFileByPath(normalizePath(path))
    if (!(f instanceof TFile)) throw new Error(`no such file: ${path}`)
    return new Uint8Array(await this.vault.readBinary(f))
  }

  async writeBinary(path: string, data: Uint8Array): Promise<void> {
    const p = normalizePath(path)
    const f = this.vault.getAbstractFileByPath(p)
    const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
    if (f instanceof TFile) {
      await this.vault.modifyBinary(f, buf)
      return
    }
    await this.ensureFolder(p)
    await this.vault.createBinary(p, buf)
  }

  async write(path: string, content: string): Promise<void> {
    const p = normalizePath(path)
    const f = this.vault.getAbstractFileByPath(p)
    if (f instanceof TFile) {
      await this.vault.modify(f, content)
      return
    }
    await this.ensureFolder(p)
    await this.vault.create(p, content)
  }

  async move(from: string, to: string): Promise<void> {
    const f = this.vault.getAbstractFileByPath(normalizePath(from))
    if (!(f instanceof TFile)) return
    await this.ensureFolder(normalizePath(to))
    await this.vault.rename(f, normalizePath(to))
  }

  async delete(path: string): Promise<void> {
    const f = this.vault.getAbstractFileByPath(normalizePath(path))
    if (!(f instanceof TFile)) return
    // Obsidian's trash, not a hard unlink: a sync bug should be recoverable
    // from the UI the user already knows.
    await this.vault.trash(f, true)
  }

  async exists(path: string): Promise<boolean> {
    return this.vault.getAbstractFileByPath(normalizePath(path)) instanceof TFile
  }

  async deleteFolderIfEmpty(path: string): Promise<void> {
    const f = this.vault.getAbstractFileByPath(normalizePath(path))
    if (!(f instanceof TFolder) || f.children.length > 0) return
    await this.vault.trash(f, true)
  }

  /** Folders are a projection of paths, but Obsidian still needs them to exist. */
  private async ensureFolder(path: string): Promise<void> {
    const dir = parentPath(path)
    if (!dir) return
    if (this.vault.getAbstractFileByPath(dir)) return
    try {
      await this.vault.createFolder(dir)
    } catch {
      // Raced another create. Fine.
    }
  }
}
