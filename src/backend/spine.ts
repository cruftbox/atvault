import type { PullResult, WriteOp } from './types'

/**
 * The parts of a backend that are the same whatever lexicon family it speaks.
 *
 * Both adapters page a cursor, both poll a revision rather than read an
 * operation log, and both map our write ops onto a `#create`/`#update`/`#delete`
 * union. Written twice, those three things can drift apart silently — and the
 * middle one is load-bearing: it is the "enumeration is cheap; downloading is
 * not" decision, expressed as code.
 *
 * The lexicon names deliberately stay in the adapters and arrive here as
 * arguments. `com.atproto.space.*` is alpha, and when it changes shape that has
 * to remain an edit in one adapter rather than a change to something shared.
 */

/** Drain a cursor-paged endpoint. */
export async function paginate<T>(
  page: (cursor: string | undefined) => Promise<{ cursor?: string; items: T[] }>,
): Promise<T[]> {
  const out: T[] = []
  let cursor: string | undefined
  do {
    const { cursor: next, items } = await page(cursor)
    out.push(...items)
    cursor = next
  } while (cursor)
  return out
}

/**
 * Turn a repo revision into a pull result.
 *
 * Neither backend offers a usable operation log — a public repo has none without
 * parsing CAR diffs, and a space's `getLatestCommit` only says whether the
 * revision moved. So a moved revision means "re-derive from a full enumeration",
 * which is affordable precisely because enumeration does not mean downloading.
 */
export function pullByRevision(cursor: string | null, rev: string): PullResult {
  if (cursor === rev) return { cursor: rev, changed: [], deleted: [] }
  return { cursor: rev, changed: [], deleted: [], reset: true }
}

/**
 * Map write ops onto an `applyWrites` union.
 *
 * `schema` is the lexicon the caller speaks — `com.atproto.repo.applyWrites` or
 * `com.atproto.space.applyWrites` — and stays the adapter's business.
 */
export function mapWrites(ops: WriteOp[], schema: string, collection: string): Record<string, unknown>[] {
  return ops.map((op) => op.op === 'delete'
    ? { $type: `${schema}#delete`, collection, rkey: op.rkey }
    : { $type: `${schema}#${op.op}`, collection, rkey: op.rkey, value: op.record })
}
