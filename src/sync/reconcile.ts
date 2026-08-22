import { merge3 } from '../merge/merge'
import { mintTid } from '../model/tid'
import type { Action } from './actions'
import { conflictPath } from './actions'
import type { DocState } from './state'

export interface LocalFile {
  path: string
  content: string
}

export interface RemoteView {
  rkey: string
  cid: string
  path: string
  content: string
  /** Bytes, for blob-backed documents. */
  size?: number
}

export interface ReconcileInput {
  base?: DocState
  local?: LocalFile
  remote?: RemoteView
  /**
   * True only when a live vault event told us this file was deleted.
   *
   * This flag is the difference between a working sync tool and one that empties
   * someone's Space. A file being absent during a scan is not evidence of
   * deletion — it is equally consistent with a half-finished sync, an unmounted
   * folder, or a vault that was moved. We propagate a delete only when we
   * actually watched it happen.
   */
  localDeleteObserved?: boolean
  /**
   * The document is bytes, not text.
   *
   * `content` on both sides is then the CID of the blob holding those bytes,
   * which is enough to answer the only question worth asking about an image:
   * is it the same image. There is nothing to merge.
   */
  binary?: boolean
}

export interface ReconcileCtx {
  canWrite: boolean
  device: string
  now: string
}

export function reconcile(input: ReconcileInput, ctx: ReconcileCtx): Action[] {
  const actions = decide(input, ctx)
  if (!input.binary) return actions
  // Mark the file operations so the engine moves bytes rather than strings.
  return actions.map((a) =>
    a.kind === 'write-local' || a.kind === 'push-create' || a.kind === 'push-update'
      ? { ...a, binary: true }
      : a)
}

function decide(input: ReconcileInput, ctx: ReconcileCtx): Action[] {
  const { base, local, remote } = input

  // A forked file has left the building: the user edited someone else's note in
  // a space they can't write to, so it is theirs now. We neither push it nor let
  // the remote overwrite it.
  if (base?.forked) return []

  if (!base) return reconcileUntracked(local, remote, ctx)

  if (!local && !remote) return [{ kind: 'forget', rkey: base.rkey }]

  if (local && !remote) return remoteDeleted(base, local, ctx)

  if (!local && remote) return localMissing(base, remote, input.localDeleteObserved === true)

  return bothPresent(base, local!, remote!, ctx, input.binary === true)
}

function reconcileUntracked(local: LocalFile | undefined, remote: RemoteView | undefined, ctx: ReconcileCtx): Action[] {
  if (local && !remote) {
    if (!ctx.canWrite) return []
    return [{ kind: 'push-create', rkey: mintTid(), path: local.path, content: local.content }]
  }
  if (!local && remote) {
    return [
      { kind: 'write-local', path: remote.path, content: remote.content },
      { kind: 'adopt', rkey: remote.rkey, cid: remote.cid, path: remote.path, content: remote.content },
    ]
  }
  if (local && remote) {
    if (local.content === remote.content) {
      return [{ kind: 'adopt', rkey: remote.rkey, cid: remote.cid, path: remote.path, content: remote.content }]
    }
    // No common ancestor, so there is nothing to merge against. Keep both.
    return splitConflict(remote, local, ctx)
  }
  return []
}

function remoteDeleted(base: DocState, local: LocalFile, ctx: ReconcileCtx): Action[] {
  const localChanged = local.content !== base.baseContent
  if (localChanged) {
    if (!ctx.canWrite) return []
    // Deleted elsewhere, edited here. The edit is work; the delete is not.
    return [
      { kind: 'push-create', rkey: base.rkey, path: local.path, content: local.content },
      { kind: 'notice', severity: 'info', message: `"${local.path}" was deleted elsewhere but had local edits, so it was restored.` },
    ]
  }
  return [{ kind: 'delete-local', path: local.path }, { kind: 'forget', rkey: base.rkey }]
}

function localMissing(base: DocState, remote: RemoteView, deleteObserved: boolean): Action[] {
  if (!deleteObserved) {
    // See the note on `localDeleteObserved`. Restore rather than propagate.
    return [{ kind: 'write-local', path: remote.path, content: remote.content }]
  }
  const remoteChanged = remote.content !== base.baseContent
  if (remoteChanged) {
    return [
      { kind: 'write-local', path: remote.path, content: remote.content },
      { kind: 'notice', severity: 'warn', message: `"${remote.path}" was deleted here but edited elsewhere, so it was restored.` },
    ]
  }
  return [{ kind: 'push-delete', rkey: base.rkey, path: remote.path, swapCid: remote.cid }]
}

function bothPresent(base: DocState, local: LocalFile, remote: RemoteView, ctx: ReconcileCtx, binary: boolean): Action[] {
  const localChanged = local.content !== base.baseContent
  const remoteChanged = remote.content !== base.baseContent
  const localMoved = local.path !== base.path
  const remoteMoved = remote.path !== base.path

  if (!ctx.canWrite) {
    if (localChanged || localMoved) {
      return [
        { kind: 'mark-forked', rkey: base.rkey },
        { kind: 'notice', severity: 'info', message: `"${local.path}" is in a read-only space. Your edit was kept as a local copy.` },
      ]
    }
    if (remoteChanged || remoteMoved) {
      return [{ kind: 'write-local', path: remote.path, content: remote.content, fromPath: local.path }]
    }
    return []
  }

  // A local rename beats a remote one: the user just did it, on purpose, and is
  // looking at the result.
  const targetPath = localMoved ? local.path : remote.path
  const pathSettled = targetPath === remote.path

  if (!localChanged && !remoteChanged) {
    if (localMoved) return [{ kind: 'push-update', rkey: base.rkey, path: targetPath, content: local.content, swapCid: remote.cid }]
    if (remoteMoved) return [{ kind: 'write-local', path: remote.path, content: remote.content, fromPath: local.path }]
    return []
  }

  if (localChanged && !remoteChanged) {
    return [{ kind: 'push-update', rkey: base.rkey, path: targetPath, content: local.content, swapCid: remote.cid }]
  }

  if (!localChanged && remoteChanged) {
    const write: Action = { kind: 'write-local', path: targetPath, content: remote.content, fromPath: local.path }
    return pathSettled
      ? [write]
      : [write, { kind: 'push-update', rkey: base.rkey, path: targetPath, content: remote.content, swapCid: remote.cid }]
  }

  // Two versions of an image are simply two images. Keep both.
  if (binary) return splitConflict(remote, local, ctx, base.rkey)

  const merged = merge3(base.baseContent, local.content, remote.content)
  if (merged.clean) {
    return [
      { kind: 'write-local', path: targetPath, content: merged.content, fromPath: local.path },
      { kind: 'push-update', rkey: base.rkey, path: targetPath, content: merged.content, swapCid: remote.cid },
    ]
  }
  return splitConflict(remote, local, ctx, base.rkey)
}

/**
 * Genuine overlap. Both versions survive as real files, and both end up in the
 * Space so every device sees both.
 *
 * The local version keeps the original path deliberately. The user may well be
 * typing into that buffer right now, and replacing text under a live cursor is
 * both alarming and a good way for Obsidian to save the stale buffer back over
 * whatever we just wrote.
 */
function splitConflict(remote: RemoteView, local: LocalFile, ctx: ReconcileCtx, rkey?: string): Action[] {
  const copy = conflictPath(local.path, ctx.device, ctx.now)
  const actions: Action[] = [
    { kind: 'write-local', path: copy, content: remote.content },
    { kind: 'push-create', rkey: mintTid(), path: copy, content: remote.content },
  ]
  if (ctx.canWrite) {
    actions.push(rkey
      ? { kind: 'push-update', rkey, path: local.path, content: local.content, swapCid: remote.cid }
      : { kind: 'push-update', rkey: remote.rkey, path: local.path, content: local.content, swapCid: remote.cid })
  }
  actions.push({ kind: 'notice', severity: 'warn', message: `"${local.path}" changed in two places. Both versions were kept.` })
  return actions
}
