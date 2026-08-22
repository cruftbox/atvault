import { diff3Merge } from 'node-diff3'

export type MergeOutcome =
  | { clean: true; content: string }
  | { clean: false }

/**
 * Three-way merge of two divergent versions of a note against their common
 * ancestor.
 *
 * The ancestor is the content at the CID we last synced, which we keep locally
 * precisely so this is possible. Without it every divergence is a conflict;
 * with it, the overwhelmingly common case — two devices editing different
 * paragraphs of the same note — resolves silently and correctly.
 *
 * We never emit conflict markers. A note with `<<<<<<<` in it is a broken note,
 * not a merged one; when the merge is genuinely ambiguous the caller keeps both
 * versions as separate files instead.
 */
export function merge3(base: string, local: string, remote: string): MergeOutcome {
  if (local === remote) return { clean: true, content: local }
  if (local === base) return { clean: true, content: remote }
  if (remote === base) return { clean: true, content: local }

  const regions = diff3Merge(
    local.split('\n'),
    base.split('\n'),
    remote.split('\n'),
    { excludeFalseConflicts: true },
  )

  const out: string[] = []
  for (const region of regions) {
    if (region.conflict) return { clean: false }
    out.push(...(region.ok ?? []))
  }
  return { clean: true, content: out.join('\n') }
}
