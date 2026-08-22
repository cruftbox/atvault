import { describe, expect, it } from 'vitest'
import { referencedAmong, referencedAttachments } from '../src/model/references'

describe('referencedAttachments', () => {
  it('reads a wikilink embed', () => {
    expect(referencedAttachments('here: ![[Images/cat.png]]')).toEqual(['Images/cat.png'])
  })

  it('reads a Markdown embed', () => {
    expect(referencedAttachments('here: ![a cat](Images/cat.png)')).toEqual(['Images/cat.png'])
  })

  it('drops a wikilink size hint and heading', () => {
    expect(referencedAttachments('![[cat.png|300]] ![[dog.png#top]]')).toEqual(['cat.png', 'dog.png'])
  })

  it('decodes an escaped path and drops a query', () => {
    expect(referencedAttachments('![](Images/two%20cats.png?v=2)')).toEqual(['Images/two cats.png'])
  })

  it('survives a stray percent that is not an escape', () => {
    expect(referencedAttachments('![](Images/100%.png)')).toEqual(['Images/100%.png'])
  })

  it('ignores a plain link, which embeds nothing', () => {
    expect(referencedAttachments('[not an embed](Images/cat.png)')).toEqual([])
  })

  it('counts a repeated embed once', () => {
    expect(referencedAttachments('![[cat.png]] and again ![[cat.png]]')).toEqual(['cat.png'])
  })

  it('finds nothing in a note with no embeds', () => {
    expect(referencedAttachments('# Just words\n\nand a [link](https://example.com).')).toEqual([])
  })
})

describe('referencedAmong', () => {
  const candidates = ['Images/cat.png', 'Video/big.mp4', 'Archive/old/cat.png']

  it('matches on the full path', () => {
    expect(referencedAmong('![[Images/cat.png]]', candidates)).toEqual(['Images/cat.png'])
  })

  it('matches a bare filename, since Obsidian resolves those itself', () => {
    expect(referencedAmong('![[big.mp4]]', candidates)).toEqual(['Video/big.mp4'])
  })

  it('matches a path suffix', () => {
    expect(referencedAmong('![[old/cat.png]]', candidates)).toEqual(['Archive/old/cat.png'])
  })

  it('returns every candidate a bare name is ambiguous between', () => {
    // Both are named `cat.png`; fetching both beats guessing wrong.
    expect(referencedAmong('![[cat.png]]', candidates)).toEqual(['Images/cat.png', 'Archive/old/cat.png'])
  })

  it('matches nothing when the note embeds nothing', () => {
    expect(referencedAmong('no embeds here', candidates)).toEqual([])
  })

  it('does not match a name that merely ends the same way', () => {
    expect(referencedAmong('![[at.png]]', candidates)).toEqual([])
  })
})
