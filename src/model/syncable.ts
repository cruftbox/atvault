// Added for the cruftbox fork, 2026. See CHANGES-FORK.md.

/**
 * Which files this fork syncs at all: Markdown notes and plain text.
 *
 * Everything else in the vault (Word documents, PDFs, images) stays local and
 * is invisible to the sync engine in both directions. The engine takes this as
 * its `syncable` option; without the option it syncs every file, as upstream
 * does.
 *
 * `.txt` is still stored as a blob rather than as text, because `media.ts`
 * treats only `.md` as a text document. That is upstream's rule and is kept.
 */
const EXTENSIONS = ['.md', '.txt']

export function isSyncable(path: string): boolean {
	const lower = path.toLowerCase()
	return EXTENSIONS.some((ext) => lower.endsWith(ext))
}
