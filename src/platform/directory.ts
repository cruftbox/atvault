/**
 * Finding an account by handle.
 *
 * A handle is what someone knows about themselves and can half-remember; it is
 * also easy to get subtly wrong, and a wrong one fails at sign-in with nothing
 * useful to say. Completing it against a directory of public accounts turns that
 * into picking from a list.
 *
 * Best-effort and outside the permission model: this is a third-party service
 * indexing public atproto accounts, and nothing depends on it being up. When it
 * is unreachable the field simply stops suggesting, and a handle typed in full
 * still works — not being indexed is not the same as not existing.
 */

export interface Actor {
  did: string
  handle: string
  displayName?: string
}

export interface Directory {
  /** Accounts matching a partial handle or name. Empty when unavailable. */
  search(query: string, limit?: number): Promise<Actor[]>
}

/** A JSON GET. Obsidian supplies `requestUrl`, which is not subject to CORS. */
export type FetchJson = (url: string) => Promise<unknown>

const TYPEAHEAD = 'https://typeahead.waow.tech/xrpc/tech.waow.typeahead.searchActors'

export class PublicDirectory implements Directory {
  constructor(private readonly fetchJson: FetchJson) {}

  async search(query: string, limit = 8): Promise<Actor[]> {
    const q = query.trim().replace(/^@/, '')
    if (q.length === 0) return []
    try {
      const data = await this.fetchJson(`${TYPEAHEAD}?q=${encodeURIComponent(q)}&limit=${limit}`)
      return actorsOf((data as { actors?: unknown[] } | null)?.actors)
    } catch {
      // A directory that is down is not an error the user can act on.
      return []
    }
  }
}

function actorsOf(raw: unknown): Actor[] {
  if (!Array.isArray(raw)) return []
  const out: Actor[] = []
  for (const item of raw) {
    const a = item as Record<string, unknown>
    if (typeof a?.['did'] !== 'string' || typeof a['handle'] !== 'string') continue
    const displayName = a['displayName']
    out.push({
      did: a['did'],
      handle: a['handle'],
      ...(typeof displayName === 'string' && displayName ? { displayName } : {}),
    })
  }
  return out
}
