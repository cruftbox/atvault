export type Action =
  /**
   * Create or overwrite a file locally. If `fromPath` differs, move it first.
   *
   * When `binary`, `content` is not the file's text but the CID of the blob
   * holding its bytes — the engine fetches those rather than writing the string.
   */
  | { kind: 'write-local'; path: string; content: string; fromPath?: string; binary?: boolean }
  | { kind: 'delete-local'; path: string }
  | { kind: 'push-create'; rkey: string; path: string; content: string; binary?: boolean }
  | { kind: 'push-update'; rkey: string; path: string; content: string; swapCid: string | null; binary?: boolean }
  | { kind: 'push-delete'; rkey: string; path: string; swapCid: string | null }
  /** Record an already-agreeing local file as tracked, without any I/O. */
  | { kind: 'adopt'; rkey: string; cid: string; path: string; content: string }
  /** Stop tracking: the document is gone from both sides. */
  | { kind: 'forget'; rkey: string }
  /** The user edited a file in a space they cannot write to. */
  | { kind: 'mark-forked'; rkey: string }
  | { kind: 'notice'; severity: 'info' | 'warn'; message: string }

export function conflictPath(path: string, device: string, isoDate: string): string {
  const day = isoDate.slice(0, 10)
  const dot = path.lastIndexOf('.')
  const slash = path.lastIndexOf('/')
  const suffix = ` (conflict from ${device} ${day})`
  if (dot > slash) return `${path.slice(0, dot)}${suffix}${path.slice(dot)}`
  return `${path}${suffix}`
}
