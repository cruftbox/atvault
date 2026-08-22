/**
 * Which attachments a note points at.
 *
 * A deferred attachment is a broken embed until something asks for it, so
 * opening a note has to fetch whatever that note actually references. Working
 * that out means reading Obsidian's two embed syntaxes and matching what they
 * name against paths — which is real logic, and used to live in the plugin
 * entry point where testing it meant launching Obsidian.
 */

/** Embed targets named by a note, in both `![[wikilink]]` and `![](path)` form. */
export function referencedAttachments(markdown: string): string[] {
  const found = new Set<string>()

  // ![[Images/cat.png]], ![[cat.png|300]], ![[cat.png#heading]]
  for (const m of markdown.matchAll(/!\[\[([^\]|#]+)/g)) found.add(m[1]!.trim())

  // ![alt](Images/cat.png), ![](Images/cat%20two.png?v=2)
  for (const m of markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = m[1]!.split(/[?#]/)[0]!.trim()
    try {
      found.add(decodeURIComponent(target))
    } catch {
      // A stray % that isn't an escape. Take it literally rather than dropping it.
      found.add(target)
    }
  }

  return [...found]
}

/**
 * The paths among `candidates` that this note embeds.
 *
 * A wikilink may name a bare filename rather than a full path, since Obsidian
 * resolves those itself — so a candidate matches on its full path, on a path
 * suffix, or on its filename alone.
 */
export function referencedAmong(markdown: string, candidates: readonly string[]): string[] {
  const referenced = referencedAttachments(markdown)
  if (referenced.length === 0) return []

  return candidates.filter((path) => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    return referenced.some((ref) => path === ref || path.endsWith(`/${ref}`) || name === ref)
  })
}
