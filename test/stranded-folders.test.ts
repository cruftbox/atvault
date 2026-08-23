import { describe, expect, it } from 'vitest'
import { strandedFolders } from '../src/platform/vault'

describe('strandedFolders', () => {
  it('finds the folder a root-level note left behind', () => {
    expect(strandedFolders(['note.md', 'cat.png'], ['note.m', 'cat.pn']))
      .toEqual(['note.m', 'cat.pn'])
  })

  it('leaves a folder that holds something', () => {
    // Only empty folders are offered as candidates, so this never appears.
    expect(strandedFolders(['note.md'], [])).toEqual([])
  })

  it('leaves an empty folder the user made themselves', () => {
    expect(strandedFolders(['note.md'], ['Inbox', 'Archive'])).toEqual([])
  })

  it('leaves a folder that only looks similar', () => {
    // `Note` is not `note.md` minus one character.
    expect(strandedFolders(['note.md'], ['Note', 'notes.m'])).toEqual([])
  })

  it('ignores nested folders, which the bug could not produce', () => {
    // A path with a slash took the correct parent, so nothing was stranded.
    expect(strandedFolders(['Notes/a.md'], ['Notes/a.m'])).toEqual([])
  })

  it('does not match a file in a folder against a root folder', () => {
    expect(strandedFolders(['Notes/note.md'], ['note.m'])).toEqual([])
  })

  it('finds nothing in a vault that never had the bug', () => {
    expect(strandedFolders(['a.md', 'b.md'], [])).toEqual([])
  })
})
