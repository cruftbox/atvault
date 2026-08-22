/**
 * What kind of thing a document is, judged by its path.
 *
 * This is knowledge about documents rather than about syncing, which is why it
 * lives here and not in the engine: whether a path is text decides how it is
 * compared, merged, stored and published.
 */

/**
 * Markdown is the only thing this tool can merge, and the only thing it stores
 * as text. Everything else — images, audio, PDFs — is bytes in a blob.
 */
export function isTextDocument(path: string): boolean {
	return path.toLowerCase().endsWith('.md')
}

const MIME: Record<string, string> = {
	png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
	webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif',
	pdf: 'application/pdf', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
	ogg: 'audio/ogg', mp4: 'video/mp4', mov: 'video/quicktime',
	json: 'application/json', canvas: 'application/json', txt: 'text/plain',
}

/** The content type a blob is published under. */
export function mimeType(path: string): string {
	const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
	return MIME[ext] ?? 'application/octet-stream'
}
