import { describe, expect, it, vi } from 'vitest'
import { WriteQueue } from '../src/sync/queue'

describe('WriteQueue', () => {
  it('coalesces a burst of edits into one flush', async () => {
    vi.useFakeTimers()
    const flushes: string[][] = []
    const q = new WriteQueue(async (paths) => { flushes.push(paths) }, 1000)

    q.markDirty('a.md')
    q.markDirty('a.md')
    q.markDirty('b.md')
    await vi.advanceTimersByTimeAsync(1500)

    expect(flushes).toEqual([['a.md', 'b.md']])
    q.dispose()
    vi.useRealTimers()
  })

  it('waits for the typing to stop before committing', async () => {
    vi.useFakeTimers()
    const flushes: string[][] = []
    const q = new WriteQueue(async (paths) => { flushes.push(paths) }, 1000)

    q.markDirty('a.md')
    await vi.advanceTimersByTimeAsync(800)
    q.markDirty('a.md')
    await vi.advanceTimersByTimeAsync(800)
    expect(flushes).toEqual([])

    await vi.advanceTimersByTimeAsync(400)
    expect(flushes).toEqual([['a.md']])
    q.dispose()
    vi.useRealTimers()
  })

  it('keeps edits queued when the flush fails', async () => {
    let fail = true
    const seen: string[][] = []
    const q = new WriteQueue(async (paths) => {
      seen.push(paths)
      if (fail) throw new Error('PDS unreachable')
    }, 50)

    q.markDirty('a.md')
    await q.flush()
    expect(q.pending).toBe(1)

    fail = false
    await q.flush()
    expect(q.pending).toBe(0)
    expect(seen).toEqual([['a.md'], ['a.md']])
    q.dispose()
  })
})
