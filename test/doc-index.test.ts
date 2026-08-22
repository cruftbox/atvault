import { describe, expect, it } from 'vitest'
import { DocIndex } from '../src/sync/doc-index'
import type { DocState } from '../src/sync/state'

const doc = (rkey: string, path: string, extra: Partial<DocState> = {}): DocState => ({
  rkey,
  path,
  baseCid: `cid-${rkey}`,
  baseContent: `content of ${rkey}`,
  ...extra,
})

describe('DocIndex', () => {
  it('answers both questions the engine keeps asking', () => {
    const index = new DocIndex()
    index.track(doc('a', 'Books/Dispossessed.md'))

    expect(index.byRkey('a')?.path).toBe('Books/Dispossessed.md')
    expect(index.rkeyForPath('Books/Dispossessed.md')).toBe('a')
  })

  it('follows a document to its new path, and frees the old one', () => {
    const index = new DocIndex()
    index.track(doc('a', 'inbox.md'))
    index.amend('a', { path: 'Notes/inbox.md' })

    expect(index.rkeyForPath('Notes/inbox.md')).toBe('a')
    expect(index.rkeyForPath('inbox.md')).toBeUndefined()
    // A rename must not sever identity — that is the whole reason paths are a field.
    expect(index.byRkey('a')?.baseContent).toBe('content of a')
  })

  it('keeps the first claimant when two documents hold one path', () => {
    // A conflict copy is written before the document it forked from has moved.
    const index = new DocIndex()
    index.track(doc('first', 'note.md'))
    index.track(doc('second', 'note.md'))

    expect(index.rkeyForPath('note.md')).toBe('first')

    index.forget('first')
    expect(index.rkeyForPath('note.md')).toBe('second')
  })

  it('does not hand a path to the second claimant when the first is updated', () => {
    const index = new DocIndex()
    index.track(doc('first', 'note.md'))
    index.track(doc('second', 'note.md'))

    // A commit result re-records the first document at the same path.
    index.track(doc('first', 'note.md', { baseCid: 'newer' }))

    expect(index.rkeyForPath('note.md')).toBe('first')
  })

  it('keeps the order documents were tracked in', () => {
    const index = new DocIndex()
    index.track(doc('a', 'a.md'))
    index.track(doc('b', 'b.md'))
    index.track(doc('a', 'a.md', { baseCid: 'newer' }))

    expect(index.rkeys()).toEqual(['a', 'b'])
    expect(Object.keys(index.toJSON())).toEqual(['a', 'b'])
  })

  it('stops answering for a forgotten document', () => {
    const index = new DocIndex()
    index.track(doc('a', 'note.md'))
    index.forget('a')

    expect(index.byRkey('a')).toBeUndefined()
    expect(index.rkeyForPath('note.md')).toBeUndefined()
    expect(index.has('a')).toBe(false)
  })

  it('removes a field amended to undefined rather than storing it', () => {
    const index = new DocIndex()
    index.track(doc('a', 'big.mp4', { deferred: true, size: 99 }))
    index.amend('a', { deferred: undefined })

    expect(index.byRkey('a')).not.toHaveProperty('deferred')
    expect(index.deferred()).toEqual([])
    expect(index.byRkey('a')?.size).toBe(99)
  })

  it('ignores an amendment to a document it does not hold', () => {
    const index = new DocIndex()
    index.amend('ghost', { path: 'nowhere.md' })
    expect(index.byRkey('ghost')).toBeUndefined()
  })

  it('lists what is deferred', () => {
    const index = new DocIndex()
    index.track(doc('a', 'note.md'))
    index.track(doc('b', 'big.mp4', { deferred: true, size: 10 }))

    expect(index.deferred().map((d) => d.rkey)).toEqual(['b'])
  })

  it('round-trips through the persisted shape', () => {
    const index = new DocIndex()
    index.track(doc('a', 'note.md'))
    index.track(doc('b', 'big.mp4', { deferred: true, size: 10 }))

    const revived = new DocIndex(index.toJSON())

    expect(revived.toJSON()).toEqual(index.toJSON())
    // The path index is rebuilt, not persisted.
    expect(revived.rkeyForPath('big.mp4')).toBe('b')
  })

  it('finds a path without walking every document', () => {
    const index = new DocIndex()
    for (let i = 0; i < 20_000; i++) index.track(doc(`r${i}`, `Notes/${i}.md`))

    const started = performance.now()
    for (let i = 0; i < 20_000; i++) index.rkeyForPath(`Notes/${i}.md`)
    // A linear scan here is 400M comparisons and takes minutes.
    expect(performance.now() - started).toBeLessThan(500)
  })
})
