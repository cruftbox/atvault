import { describe, expect, it } from 'vitest'
import { PublicDirectory } from '../src/platform/directory'

const actor = (did: string, handle: string, displayName?: string) => ({ did, handle, displayName })

describe('PublicDirectory — search', () => {
  it('finds people by a partial handle', async () => {
    const urls: string[] = []
    const dir = new PublicDirectory(async (url) => {
      urls.push(url)
      return { actors: [actor('did:plc:aaa', 'brooke.bsky.social', 'Brooke')] }
    })

    expect(await dir.search('broo')).toEqual([
      { did: 'did:plc:aaa', handle: 'brooke.bsky.social', displayName: 'Brooke' },
    ])
    expect(urls[0]).toContain('q=broo')
  })

  it('strips a leading @, which is how people type a handle', async () => {
    const urls: string[] = []
    const dir = new PublicDirectory(async (url) => { urls.push(url); return { actors: [] } })

    await dir.search('@brooke')

    expect(urls[0]).toContain('q=brooke')
  })

  it('asks nothing for an empty query', async () => {
    let called = false
    const dir = new PublicDirectory(async () => { called = true; return { actors: [] } })

    expect(await dir.search('   ')).toEqual([])
    expect(called).toBe(false)
  })

  it('returns nothing when the directory is down, rather than failing', async () => {
    // It indexes public accounts and is no part of the permission model, so it
    // being unreachable must not break the field it is completing.
    const dir = new PublicDirectory(async () => { throw new Error('ENOTFOUND') })

    expect(await dir.search('brooke')).toEqual([])
  })

  it('skips entries that are missing the two fields that matter', async () => {
    const dir = new PublicDirectory(async () => ({
      actors: [{ handle: 'no-did.example' }, { did: 'did:plc:bbb' }, actor('did:plc:ccc', 'ok.example')],
    }))

    expect(await dir.search('x')).toEqual([{ did: 'did:plc:ccc', handle: 'ok.example' }])
  })

  it('omits an empty display name rather than storing one', async () => {
    const dir = new PublicDirectory(async () => ({ actors: [actor('did:plc:aaa', 'a.example', '')] }))

    expect((await dir.search('a'))[0]).not.toHaveProperty('displayName')
  })
})
