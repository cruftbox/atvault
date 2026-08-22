import { describe, expect, it } from 'vitest'
import { merge3 } from '../src/merge/merge'

const base = ['# Notes', '', 'first paragraph', '', 'second paragraph'].join('\n')

describe('merge3', () => {
  it('is a no-op when nothing changed', () => {
    expect(merge3(base, base, base)).toEqual({ clean: true, content: base })
  })

  it('takes the local side when only local changed', () => {
    const local = base.replace('first paragraph', 'FIRST paragraph')
    expect(merge3(base, local, base)).toEqual({ clean: true, content: local })
  })

  it('merges edits to different paragraphs silently', () => {
    const local = base.replace('first paragraph', 'edited on laptop')
    const remote = base.replace('second paragraph', 'edited on phone')
    const out = merge3(base, local, remote)
    expect(out.clean).toBe(true)
    if (!out.clean) throw new Error('unreachable')
    expect(out.content).toContain('edited on laptop')
    expect(out.content).toContain('edited on phone')
  })

  it('reports a conflict when both edited the same line', () => {
    const local = base.replace('first paragraph', 'laptop version')
    const remote = base.replace('first paragraph', 'phone version')
    expect(merge3(base, local, remote).clean).toBe(false)
  })

  it('treats identical concurrent edits as clean, not conflicting', () => {
    const both = base.replace('first paragraph', 'same edit')
    expect(merge3(base, both, both)).toEqual({ clean: true, content: both })
  })

  it('never emits conflict markers', () => {
    const local = base.replace('first paragraph', 'laptop')
    const remote = base.replace('first paragraph', 'phone')
    const out = merge3(base, local, remote)
    if (out.clean) expect(out.content).not.toContain('<<<<<<<')
  })
})
