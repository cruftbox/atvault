/**
 * A note as it exists in a Space.
 *
 * `path` looks like a file path but is not one — it is a field. The folder
 * hierarchy Obsidian shows is a projection of these strings, which is why the
 * protocol never needs to know what a folder is.
 */
export interface DocumentRecord {
  $type: string
  /** e.g. "Books/The Dispossessed.md". Mutable; not identity. */
  path: string
  /** Inline content, present when the document is under INLINE_LIMIT. */
  content?: string
  /** Blob ref, present when content spilled out of the record. */
  contentBlob?: BlobRef
  contentType: string
  createdAt: string
  updatedAt: string
}

export interface BlobRef {
  $type: 'blob'
  ref: { $link: string }
  mimeType: string
  size: number
}

/**
 * Above this, content moves to a blob. Chosen so that essentially every
 * hand-written note takes the one-round-trip path, while the day someone pastes
 * a 4MB transcript into a note is a slow save rather than a broken one.
 */
export const INLINE_LIMIT = 64 * 1024

/**
 * Attachments larger than this are not downloaded until they are opened.
 *
 * A vault full of video should not make first sync take an hour, but neither
 * should a screenshot need a round trip to appear. Most pasted images are well
 * under this.
 */
export const EAGER_BLOB_LIMIT = 5 * 1024 * 1024

/** A document plus where it currently sits in the repo. */
export interface RemoteDoc {
  rkey: string
  cid: string
  record: DocumentRecord
}
