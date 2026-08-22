import { AbstractInputSuggest, type App } from 'obsidian'
import type { Actor, Directory } from './platform/directory'

/**
 * Handle completion for a text field that takes a person.
 *
 * Sharing is by DID, which nobody can type. Searching by handle is how a person
 * becomes a DID, so the field completes against a public directory and hands
 * back the whole actor rather than the text that was typed.
 *
 * Debounced, because this fires per keystroke against someone else's service.
 * A typed handle that matches nothing is still valid input — the directory
 * indexes public accounts, and not being in it is not the same as not existing.
 */
export class HandleSuggest extends AbstractInputSuggest<Actor> {
	private timer: ReturnType<typeof setTimeout> | null = null

	constructor(
		app: App,
		input: HTMLInputElement,
		private readonly directory: Directory,
		private readonly onPick: (actor: Actor) => void,
		private readonly debounceMs = 200,
	) {
		super(app, input)
	}

	protected async getSuggestions(query: string): Promise<Actor[]> {
		const q = query.trim().replace(/^@/, '')
		if (q.length < 2) return []
		await this.settle()
		return this.directory.search(q)
	}

	/** Wait for typing to pause, so one search happens rather than one per key. */
	private settle(): Promise<void> {
		if (this.timer) clearTimeout(this.timer)
		return new Promise((resolve) => {
			this.timer = setTimeout(resolve, this.debounceMs)
		})
	}

	override renderSuggestion(actor: Actor, el: HTMLElement): void {
		el.createDiv({ text: actor.displayName || actor.handle })
		if (actor.displayName) {
			el.createDiv({ text: `@${actor.handle}`, cls: 'atvault-suggest-handle' })
		}
	}

	override selectSuggestion(actor: Actor): void {
		this.setValue(actor.handle)
		this.onPick(actor)
		this.close()
	}
}
