/**
 * Turning people into DIDs, and back.
 *
 * Sharing is by DID, which is not a thing anyone can type or recognise. So a
 * name has to be searchable going in, and a DID has to be resolvable coming
 * back out — a member list is otherwise a column of `did:plc:` strings.
 *
 * Both directions are best-effort and non-essential: these are third-party
 * services that index public atproto accounts, and neither is part of the
 * permission model. When one is unreachable the interface says so by returning
 * nothing, and the caller falls back to showing the DID itself. Nothing about
 * sharing depends on either service being up.
 */

export interface Actor {
  did: string
  handle: string
  displayName?: string
}

export interface Directory {
  /** Accounts matching a partial handle or name. Empty when unavailable. */
  search(query: string, limit?: number): Promise<Actor[]>
  /** Fill in handles for DIDs. Missing entries simply stay missing. */
  describe(dids: string[]): Promise<Map<string, Actor>>
}

/** A JSON GET. Obsidian supplies `requestUrl`, which is not subject to CORS. */
export type FetchJson = (url: string) => Promise<unknown>

const TYPEAHEAD = 'https://typeahead.waow.tech/xrpc/tech.waow.typeahead.searchActors'
const PROFILES = 'https://public.api.bsky.app/xrpc/app.bsky.actor.getProfiles'

/** How many DIDs `getProfiles` accepts in one call. */
const PROFILE_BATCH = 25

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

  async describe(dids: string[]): Promise<Map<string, Actor>> {
    const out = new Map<string, Actor>()
    const wanted = [...new Set(dids)].filter((d) => d.startsWith('did:'))

    for (let i = 0; i < wanted.length; i += PROFILE_BATCH) {
      const batch = wanted.slice(i, i + PROFILE_BATCH)
      const params = batch.map((d) => `actors=${encodeURIComponent(d)}`).join('&')
      try {
        const data = await this.fetchJson(`${PROFILES}?${params}`)
        for (const actor of actorsOf((data as { profiles?: unknown[] } | null)?.profiles)) {
          out.set(actor.did, actor)
        }
      } catch {
        // Leave this batch unresolved; the caller shows the DID.
      }
    }
    return out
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
