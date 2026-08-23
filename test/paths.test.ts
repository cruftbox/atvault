import { describe, expect, it } from 'vitest'
import { parentPath } from '../src/platform/vault'

describe('parentPath', () => {
  it('gives the folder a nested file sits in', () => {
    expect(parentPath('Notes/Books/a.md')).toBe('Notes/Books')
  })

  it('gives null for a file at the vault root', () => {
    // The bug this exists for: lastIndexOf('/') is -1 at the root, and slicing
    // to -1 drops the last character instead, so `note.md` created a folder
    // called `note.m` and `cat.png` created `cat.pn`.
    expect(parentPath('note.md')).toBeNull()
    expect(parentPath('cat.png')).toBeNull()
  })

  it('gives null rather than an empty folder name for a leading slash', () => {
    expect(parentPath('/note.md')).toBeNull()
  })

  it('handles a dot in a folder name', () => {
    expect(parentPath('.obsidian/plugins/a.md')).toBe('.obsidian/plugins')
  })

  it('handles a trailing slash by naming what precedes it', () => {
    expect(parentPath('Notes/')).toBe('Notes')
  })
})
