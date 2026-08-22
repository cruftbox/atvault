import { describe, expect, it } from 'vitest'
import { reconcile, type ReconcileCtx } from '../src/sync/reconcile'
import type { DocState } from '../src/sync/state'

const ctx: ReconcileCtx = { canWrite: true, device: 'laptop', now: '2026-08-21T10:00:00.000Z' }
const ro: ReconcileCtx = { ...ctx, canWrite: false }

const state = (over: Partial<DocState> = {}): DocState => ({
  rkey: '3kabcdefghijk',
  path: 'Books/The Dispossessed.md',
  baseCid: 'bafy1',
  baseContent: 'original',
  ...over,
})

const remoteAt = (over: Partial<{ path: string; content: string; cid: string }> = {}) => ({
  rkey: '3kabcdefghijk',
  cid: over.cid ?? 'bafy1',
  path: over.path ?? 'Books/The Dispossessed.md',
  content: over.content ?? 'original',
})

const kinds = (a: { kind: string }[]) => a.map((x) => x.kind)

describe('reconcile — untracked', () => {
  it('pushes a new local file', () => {
    const out = reconcile({ local: { path: 'a.md', content: 'hi' } }, ctx)
    expect(kinds(out)).toEqual(['push-create'])
  })

  it('materialises a remote-only document', () => {
    const out = reconcile({ remote: remoteAt() }, ctx)
    expect(kinds(out)).toEqual(['write-local', 'adopt'])
  })

  it('adopts without I/O when the two sides already agree', () => {
    const out = reconcile({ local: { path: 'Books/The Dispossessed.md', content: 'original' }, remote: remoteAt() }, ctx)
    expect(kinds(out)).toEqual(['adopt'])
  })

  it('does not push into a read-only space', () => {
    expect(reconcile({ local: { path: 'a.md', content: 'hi' } }, ro)).toEqual([])
  })
})

describe('reconcile — one-sided change', () => {
  it('pushes a local edit', () => {
    const out = reconcile({ base: state(), local: { path: state().path, content: 'edited' }, remote: remoteAt() }, ctx)
    expect(out).toEqual([{ kind: 'push-update', rkey: '3kabcdefghijk', path: state().path, content: 'edited', swapCid: 'bafy1' }])
  })

  it('writes a remote edit to disk', () => {
    const out = reconcile({ base: state(), local: { path: state().path, content: 'original' }, remote: remoteAt({ content: 'edited', cid: 'bafy2' }) }, ctx)
    expect(kinds(out)).toEqual(['write-local'])
  })

  it('does nothing when both sides are already in step', () => {
    expect(reconcile({ base: state(), local: { path: state().path, content: 'original' }, remote: remoteAt() }, ctx)).toEqual([])
  })
})

describe('reconcile — renames', () => {
  it('pushes a local rename as a path update, not a delete and recreate', () => {
    const out = reconcile({ base: state(), local: { path: 'Books/Dispossessed.md', content: 'original' }, remote: remoteAt() }, ctx)
    expect(out).toEqual([{ kind: 'push-update', rkey: '3kabcdefghijk', path: 'Books/Dispossessed.md', content: 'original', swapCid: 'bafy1' }])
  })

  it('moves the local file when the rename happened elsewhere', () => {
    const out = reconcile({ base: state(), local: { path: state().path, content: 'original' }, remote: remoteAt({ path: 'Fiction/Dispossessed.md', cid: 'bafy2' }) }, ctx)
    expect(out).toEqual([{ kind: 'write-local', path: 'Fiction/Dispossessed.md', content: 'original', fromPath: state().path }])
  })

  it('prefers the local path when both sides renamed', () => {
    const out = reconcile({ base: state(), local: { path: 'A.md', content: 'original' }, remote: remoteAt({ path: 'B.md', cid: 'bafy2' }) }, ctx)
    expect(out).toEqual([{ kind: 'push-update', rkey: '3kabcdefghijk', path: 'A.md', content: 'original', swapCid: 'bafy2' }])
  })
})

describe('reconcile — concurrent edits', () => {
  const base = state({ baseContent: 'line one\nline two\nline three' })

  it('merges non-overlapping edits and pushes the result', () => {
    const out = reconcile({
      base,
      local: { path: base.path, content: 'LINE ONE\nline two\nline three' },
      remote: remoteAt({ content: 'line one\nline two\nLINE THREE', cid: 'bafy2' }),
    }, ctx)
    expect(kinds(out)).toEqual(['write-local', 'push-update'])
    const write = out[0] as { content: string }
    expect(write.content).toBe('LINE ONE\nline two\nLINE THREE')
  })

  it('keeps both versions when the edits genuinely overlap', () => {
    const out = reconcile({
      base,
      local: { path: base.path, content: 'laptop\nline two\nline three' },
      remote: remoteAt({ content: 'phone\nline two\nline three', cid: 'bafy2' }),
    }, ctx)
    expect(kinds(out)).toEqual(['write-local', 'push-create', 'push-update', 'notice'])

    const copy = out[0] as { path: string; content: string }
    expect(copy.path).toBe('Books/The Dispossessed (conflict from laptop 2026-08-21).md')
    expect(copy.content).toBe('phone\nline two\nline three')

    // The version the user is looking at stays where it is.
    const keep = out[2] as { path: string; content: string }
    expect(keep.path).toBe(base.path)
    expect(keep.content).toBe('laptop\nline two\nline three')
  })
})

describe('reconcile — deletion safety', () => {
  it('propagates a delete we actually watched happen', () => {
    const out = reconcile({ base: state(), remote: remoteAt(), localDeleteObserved: true }, ctx)
    expect(out).toEqual([{ kind: 'push-delete', rkey: '3kabcdefghijk', path: state().path, swapCid: 'bafy1' }])
  })

  it('restores rather than deletes when a file is merely absent', () => {
    const out = reconcile({ base: state(), remote: remoteAt() }, ctx)
    expect(kinds(out)).toEqual(['write-local'])
  })

  it('refuses to delete a document that was edited elsewhere', () => {
    const out = reconcile({ base: state(), remote: remoteAt({ content: 'edited elsewhere', cid: 'bafy2' }), localDeleteObserved: true }, ctx)
    expect(kinds(out)).toEqual(['write-local', 'notice'])
  })

  it('applies a remote delete locally when there is nothing to lose', () => {
    const out = reconcile({ base: state(), local: { path: state().path, content: 'original' } }, ctx)
    expect(kinds(out)).toEqual(['delete-local', 'forget'])
  })

  it('restores a document deleted elsewhere but edited here', () => {
    const out = reconcile({ base: state(), local: { path: state().path, content: 'edited here' } }, ctx)
    expect(kinds(out)).toEqual(['push-create', 'notice'])
  })
})

describe('reconcile — read-only spaces', () => {
  it('forks instead of reverting the user typing', () => {
    const out = reconcile({ base: state(), local: { path: state().path, content: 'my edit' }, remote: remoteAt() }, ro)
    expect(kinds(out)).toEqual(['mark-forked', 'notice'])
  })

  it('leaves a forked document alone forever after', () => {
    const out = reconcile({ base: state({ forked: true }), local: { path: state().path, content: 'my edit' }, remote: remoteAt({ content: 'theirs', cid: 'bafy9' }) }, ro)
    expect(out).toEqual([])
  })

  it('still accepts remote updates while the file is untouched', () => {
    const out = reconcile({ base: state(), local: { path: state().path, content: 'original' }, remote: remoteAt({ content: 'theirs', cid: 'bafy9' }) }, ro)
    expect(kinds(out)).toEqual(['write-local'])
  })
})
