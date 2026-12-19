// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
/**
 * Reverse-DNS authority for every lexicon this project defines, derived from
 * `vault.cruftbox.com`.
 *
 * The cruftbox fork's own authority, replacing upstream's `blog.brookie.vault`
 * (see CHANGES-FORK.md). It is load-bearing in a way a name usually is not: records are
 * written under it, and changing it orphans every record already written, with
 * no migration path. Anything published under the previous authority is already
 * unreachable.
 *
 * Resolution starts at DNS — `_lexicon.vault.cruftbox.com` must carry a
 * `did=` TXT record pointing at the repo holding these schemas.
 */
const AUTHORITY = 'com.cruftbox.vault'

export const NSID_DOCUMENT = `${AUTHORITY}.document` as const

/**
 * What a vault is called.
 *
 * A singleton record inside the space, because the protocol gives a space no
 * name of its own: `simplespace` config carries only policy and app access, and
 * the `name` in a space type declaration names the *type*, so every vault would
 * read alike. Keeping it in the space means it travels with the space and is
 * visible to everyone it is shared with, rather than being a note-to-self on one
 * device.
 */
export const NSID_INFO = `${AUTHORITY}.info` as const

/** Reserved for v0.2, when relationships stop being Markdown-only syntax. */
export const NSID_LINK = `${AUTHORITY}.link` as const

/**
 * The space *type* — ours, not a protocol constant. It declares what kind of
 * space this is, and it is the OAuth consent boundary: users grant access "to
 * your atvault vaults", by type, rather than space by space.
 *
 * Not to be confused with `com.atproto.simplespace`, which is the space
 * *management* implementation every PDS must support. Using that for creation
 * and membership is what saves us from operating a space service.
 */
export const SPACE_TYPE = `${AUTHORITY}.space` as const
