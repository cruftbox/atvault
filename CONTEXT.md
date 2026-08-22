# atvault

Your notes live in an atproto Space; Obsidian is one client for it. This context
covers the language of documents, the Space they live in, and the reconciliation
that keeps a folder on disk in step with it.

## The Space

**Space**:
An access perimeter over records — who may read and write them — rather than a
place records are stored. Each member's documents live in that member's own repo.
_Avoid_: workspace, container, folder, bucket

**Space type**:
The kind of Space this project defines. Access is granted per type rather than
per Space, so the type is what a person actually consents to.
_Avoid_: schema, kind, category

**Document**:
One note or one attachment, as a single record. The unit that gets created,
renamed, merged and deleted.
_Avoid_: file, note, page, entry

**Identity**:
A document's permanent key. Minted once, never changes, and survives every
rename. Distinct from path, which is expected to change.
_Avoid_: id, slug — and never "path"

**Path**:
A document's location as a plain string field, e.g. `Books/The Dispossessed.md`.
Looks like a file path and is not one: folders are a projection of these strings,
which is why nothing below this layer knows what a folder is.
_Avoid_: filename, location, key

**Author**:
The one person who owns a document and may write it. Documents are author-scoped,
so a shared Space projects as per-author subtrees and two people never edit one
document.
_Avoid_: owner, editor, collaborator

**Attachment**:
A document that is not Markdown — an image, audio, a PDF. Compared by address
rather than by content, because there is nothing inside one to merge.
_Avoid_: asset, media, binary, file

**Blob**:
The bytes of an attachment, addressed by their content. Two versions of an image
are two blobs, never a merge of one.
_Avoid_: file, upload, attachment (that is the document, not its bytes)

**Revision**:
The Space's current head, as one opaque value. Whether it moved is the only
question ever asked of it.
_Avoid_: version, commit, timestamp

## The working copy

**Working copy**:
The real folder on disk that Obsidian edits. Authoritative between syncs, exactly
as the Space is — which is what makes this a reconciler rather than a replicator.
_Avoid_: mirror, replica, cache, local copy

**Vault**:
One working copy bound to one Space. The pairing, not either half of it.
_Avoid_: using it for the folder alone (that is the working copy) or the Space
alone (that is the Space)

**Deferred**:
A document known to exist in the Space and deliberately not downloaded, because
it is large. Its absence from disk is our decision, so it is neither a deletion
to propagate nor a file to restore.
_Avoid_: pending, missing, lazy, skipped

**Materialise**:
To bring a deferred document's bytes to disk, making it an ordinary document
again.
_Avoid_: hydrate, resolve, download, sync

## Reconciliation

**Reconcile**:
To compare a document's three versions — working copy, Space, and base — and
decide what each side should become. Both sides may have changed, and neither
wins by default.
_Avoid_: sync, replicate, push, pull (each names half of it)

**Base**:
The content a document had when the two sides last agreed. The common ancestor
every three-way merge needs.
_Avoid_: original, snapshot, cache, last known good

**Conflict copy**:
The second real file kept when two edits genuinely overlap. Both versions survive
as documents, and conflict markers are never written into a note.
_Avoid_: duplicate, backup, .conflict

**Fork**:
A document that has stopped tracking the Space and belongs to the working copy
alone — what an edit becomes in a Space the editor cannot write to.
_Avoid_: detach, orphan, local copy

**Observed delete**:
A deletion witnessed as it happened, which is the only evidence accepted for
propagating one. A file merely absent during a scan is not this.
_Avoid_: missing, removed, gone

**Tombstone**:
The record that a document was deleted, kept for a grace period so a bad sync
stays recoverable.
_Avoid_: deletion marker, grave

**Re-derivation**:
Rebuilding what we know by enumerating both sides completely, rather than by
reading a log of what changed. Where we fall back to whenever the revision moved
and we cannot say why.
_Avoid_: full sync, resync, rebuild
