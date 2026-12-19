// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import { App, Notice, Platform, PluginSettingTab, Setting } from 'obsidian'
import { describeError } from './backend/xrpc'
import { HandleSuggest } from './handle-suggest'
import type AtVaultPlugin from './main'

export class AtVaultSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: AtVaultPlugin) {
		super(app, plugin)
	}

	/** Populated on demand; listing spaces is a network call. */
	private spaces: string[] | null = null
	private loadingSpaces = false
	/** True while the user is being asked to confirm a rebind. */
	private rebinding = false
	/** The sign-in URL, once there is one to send the user to. */
	private authUrl: string | null = null
	private spacesError: string | null = null

	/** Space URI to the name it carries, once read. */
	private names = new Map<string, string>()

	/**
	 * Whether this tab is on screen.
	 *
	 * Sign-in finishes asynchronously, in a browser, long after the settings pane
	 * was drawn — so the pane has to be told to redraw itself when it lands, or
	 * the account section stays empty until Obsidian restarts.
	 */
	private visible = false

	override hide(): void {
		this.visible = false
	}

	/** Re-render if the user is actually looking at this. */
	refresh(): void {
		if (this.visible) this.display()
	}

	/**
	 * What this vault is bound to.
	 *
	 * A binding, not a mode. Obsidian keeps plugin data per vault, so one Obsidian
	 * vault already means one Space — and the two switch together, by switching
	 * Obsidian vault. Offering a dropdown made rebinding look like changing view,
	 * when it publishes this folder into another Space and pulls that Space's
	 * notes down into it. So the picker appears while nothing is bound, and after
	 * that only behind a warning that says what it will do.
	 */
	private renderSpaces(containerEl: HTMLElement): void {
		const current = this.plugin.atSettings.spaceUri

		const publicRepo = this.plugin.atSettings.publicRepo

		if (publicRepo && !this.rebinding) {
			const row = new Setting(containerEl)
				.setName('Storage')
				.setDesc(
					'Notes are stored as public records in your repo. Anyone who knows your ' +
					'account can read every one of them.',
				)
				.addButton((b) => b.setButtonText('Change…').setWarning().onClick(() => {
					this.rebinding = true
					this.display()
				}))
			row.nameEl.addClass('atvault-error')
			return
		}

		if (current && !this.rebinding) {
			new Setting(containerEl)
				.setName('Space')
				.setDesc(`Obsidian vault “${this.plugin.vaultLabel()}” stores its notes in ${this.names.get(current) ?? shortSpace(current)}.`)
				.addButton((b) => b.setButtonText('Change…').setWarning().onClick(() => {
					this.rebinding = true
					this.display()
				}))

			new Setting(containerEl)
				.setName('Somewhere else to keep notes?')
				.setDesc(
					'Make another Obsidian vault and connect it to its own Space. Obsidian keeps ' +
					'each vault separate, so switching between them switches Space too.',
				)

			this.renderName(containerEl, current)
			return
		}

		if (this.rebinding) {
			const warning = new Setting(containerEl)
				.setName('Changing Space')
				.setDesc(
					'Every note in this vault will be published into the Space you pick, and ' +
					'every note already in that Space will be added to this vault. Both end up ' +
					'with everything. Nothing is deleted, here or there.',
				)
				.addButton((b) => b.setButtonText('Cancel').onClick(() => {
					this.rebinding = false
					this.display()
				}))
			warning.nameEl.addClass('atvault-error')
		}

		const setting = new Setting(containerEl)
			.setName(this.rebinding ? 'Move to' : 'Space')
			.setDesc(this.rebinding
				? 'Pick the Space to move this vault to.'
				: 'Nothing syncs until you choose where this vault keeps its notes.')

		if (this.spaces === null) {
			if (this.spacesError) {
				setting.setDesc(this.spacesError)
				setting.addButton((b) => b.setButtonText('Try again').onClick(() => {
					this.spacesError = null
					this.refresh()
				}))
			} else {
				setting.setDesc('Looking for your spaces…')
				if (!this.loadingSpaces) {
					this.loadingSpaces = true
					void this.plugin.listSpaces()
						.then((spaces) => { this.spaces = spaces })
						.catch((err) => { this.spacesError = describeError(err) })
						.finally(() => { this.loadingSpaces = false; this.refresh() })
				}
			}
		} else if (this.spaces.length > 0) {
			// Needed on a second device, where the Space already exists and this vault
			// is the new thing.
			setting.addDropdown((d) => {
				d.addOption('', 'Choose…')
				for (const uri of this.spaces!) d.addOption(uri, this.names.get(uri) ?? shortSpace(uri))
				d.setValue('')
				d.onChange(async (v) => {
					if (!v) return
					this.rebinding = false
					await this.plugin.selectSpace(v)
					this.display()
				})
			})
		}

		setting.addButton((b) => b.setCta().setButtonText('Create new').onClick(async () => {
			try {
				const uri = await this.plugin.createSpace()
				this.spaces = null
				this.spacesError = null
				this.names.clear()
				this.rebinding = false
				await this.plugin.selectSpace(uri)
				new Notice('atvault: space created, and this vault now stores its notes there.')
				this.display()
			} catch (err) {
				new Notice(`atvault: could not create a space — ${describeError(err)}`, 12_000)
			}
		}))

		// Offered, never defaulted to. A Space is the private option; this one
		// publishes every note in the vault to anyone who knows the account.
		const risky = new Setting(containerEl)
			.setName('Or store notes as public records')
			.setDesc(
				'No Space, no access control. Every note in this vault becomes readable by ' +
				'anyone who knows your account. Works on any PDS, including ones without ' +
				'Spaces.',
			)
			.addButton((b) => b.setButtonText('Publish publicly').setWarning().onClick(async () => {
				this.rebinding = false
				await this.plugin.selectSpace(null, true)
				this.display()
			}))
		risky.nameEl.addClass('atvault-error')
	}

	/** Read the names of every listed space, so they are legible as names. */
	private loadNames(uris: string[]): void {
		const missing = uris.filter((uri) => !this.names.has(uri))
		if (missing.length === 0) return
		void Promise.all(missing.map(async (uri) => {
			const info = await this.plugin.vaultName(uri).catch(() => undefined)
			if (info) this.names.set(uri, info.name)
		})).then(() => this.refresh())
	}

	/**
	 * What the vault is doing, and what went wrong last time.
	 *
	 * The status bar has room for one word and a Notice is gone in twelve
	 * seconds, so a sync that failed while nobody was looking used to leave no
	 * trace outside the developer console. This is where that goes now.
	 */
	private renderStatus(containerEl: HTMLElement): void {
		const status = this.plugin.syncStatus()
		if (!status) {
			new Setting(containerEl).setName('Status').setDesc('Not connected.')
			return
		}

		new Setting(containerEl)
			.setName('Status')
			.setDesc(describeState(status))
			.addButton((b) => b.setButtonText('Sync now').onClick(async () => {
				await this.plugin.syncNow()
				this.display()
			}))
			.addButton((b) => b.setButtonText('Refresh').onClick(() => this.display()))

		if (status.lastError) {
			const row = new Setting(containerEl).setName('Last error').setDesc(status.lastError)
			row.nameEl.addClass('atvault-error')
		}

		new Setting(containerEl)
			.setName('Documents')
			.setDesc(
				`${status.tracked} tracked` +
				(status.unsent > 0 ? ` · ${status.unsent} waiting to be published` : '') +
				(status.deferred > 0 ? ` · ${status.deferred} not downloaded` : ''),
			)

		// The cursor is how far through the Space's history we are. Meaningless
		// to a user, and the first thing worth seeing when a sync misbehaves.
		const synced = new Setting(containerEl)
			.setName('Synced through')
			.setDesc(status.cursor ? '' : 'nothing yet, so the next sync reads the whole Space')
		if (status.cursor) synced.descEl.createDiv({ text: status.cursor, cls: 'atvault-value' })

		const pending = this.plugin.pendingAttachments()
		if (pending.length > 0) {
			const mb = pending.reduce((n, d) => n + d.size, 0) / (1024 * 1024)
			const row = new Setting(containerEl)
				.setName('Waiting to be downloaded')
				.setDesc(
					`${pending.length} attachment${pending.length === 1 ? '' : 's'}, ` +
					`${mb.toFixed(1)} MB. Anything over 5 MB waits until a note you open ` +
					'refers to it, so a vault full of video does not hold up a first sync.',
				)
				.addButton((b) => b.setCta().setButtonText('Download now').onClick(async () => {
					await this.plugin.downloadAttachments()
					this.display()
				}))
			// Named, because a deferred attachment is not on disk and so cannot be
			// found in the file explorer to be asked for.
			for (const d of pending.slice(0, 8)) {
				row.descEl.createDiv({
					text: `${d.path}  (${(d.size / (1024 * 1024)).toFixed(1)} MB)`,
					cls: 'atvault-value',
				})
			}
			if (pending.length > 8) {
				row.descEl.createDiv({ text: `and ${pending.length - 8} more`, cls: 'atvault-value' })
			}
		}

		if (status.activity.length === 0) return

		new Setting(containerEl).setName('Recent activity').setHeading()
		const list = containerEl.createDiv({ cls: 'atvault-activity' })
		for (const entry of status.activity.slice(0, 12)) {
			const row = list.createDiv({ cls: 'atvault-activity-row' })
			row.createSpan({ text: since(entry.at), cls: 'atvault-activity-when' })
			row.createSpan({
				text: entry.message,
				cls: entry.severity === 'warn' ? 'atvault-error' : 'atvault-activity-message',
			})
		}
	}

	private renderAuthLink(containerEl: HTMLElement, url: string): void {
		const setting = new Setting(containerEl)
			.setName('Open the sign-in page')
			.setDesc(Platform.isMobileApp
				? 'Tap Sign in to authorise atvault in your browser. It will send you back here.'
				: 'Authorise atvault in your browser, then come back. If it did not open by itself, use this link.')

		const link = setting.controlEl.createEl('a', { text: 'Sign in', href: url })
		link.setAttr('target', '_blank')
		link.setAttr('rel', 'noopener')

		setting.addButton((b) => b.setButtonText('Copy link').onClick(async () => {
			await navigator.clipboard.writeText(url)
			new Notice('atvault: sign-in link copied. Paste it into your browser.')
		}))
	}

	private renderName(containerEl: HTMLElement, space: string): void {
		let draft = this.names.get(space) ?? ''
		new Setting(containerEl)
			.setName('Name')
			.setDesc('Stored in the space itself, so it is the same on every device and for everyone you share it with.')
			.addText((t) => t
				.setPlaceholder('Work notes')
				.setValue(draft)
				.onChange((v) => { draft = v }))
			.addButton((b) => b.setButtonText('Save').onClick(async () => {
				const name = draft.trim()
				if (!name) { new Notice('atvault: give the vault a name first.'); return }
				try {
					await this.plugin.renameVault(space, { name })
					this.names.set(space, name)
					new Notice('atvault: renamed.')
					this.display()
				} catch (err) {
					new Notice(`atvault: could not rename — ${describeError(err)}`, 12_000)
				}
			}))
	}

	override display(): void {
		this.visible = true
		if (this.plugin.atSettings.did) this.authUrl = null
		const { containerEl } = this
		containerEl.empty()
		// Scopes settings CSS to this pane, so wrapping rules cannot leak into
		// other plugins' settings.
		containerEl.addClass('atvault-settings')

		new Setting(containerEl).setName('Account').setHeading()

		const did = this.plugin.atSettings.did
		if (did) {
			new Setting(containerEl)
				.setName('Signed in')
				.setDesc(this.plugin.atSettings.handle ?? did)
				.addButton((b) => b.setButtonText('Reconnect')
					.setTooltip('Sign in again — needed after the permissions this plugin asks for change.')
					.onClick(async () => {
						const handle = this.plugin.atSettings.handle
						await this.plugin.signOut()
						// Same as Connect: the URL has to be rendered as something to
						// tap, since nothing opens by itself on a phone.
						this.authUrl = handle ? await this.plugin.beginLogin(handle) : null
						this.display()
					}))
				.addButton((b) => b.setButtonText('Sign out').onClick(() => void this.plugin.signOut().then(() => this.display())))
		} else {
			let handle = this.plugin.atSettings.handle ?? ''
			new Setting(containerEl)
				.setName('Handle or DID')
				.setDesc('Sign in through your browser to authorise this vault.')
				.addText((t) => {
					t.setPlaceholder('you.bsky.social')
					t.setValue(handle)
					t.onChange((v) => { handle = v })
					// A mistyped handle fails at sign-in with nothing useful to say,
					// so it is worth turning into a list to pick from. Off by request,
					// since it is the one call here that reaches a third party.
					if (this.plugin.atSettings.handleSuggestions) {
						new HandleSuggest(this.app, t.inputEl, this.plugin.directory, (actor) => { handle = actor.handle })
					}
				})
				.addButton((b) => b.setCta().setButtonText('Connect').onClick(async () => {
					b.setDisabled(true).setButtonText('Preparing…')
					this.authUrl = await this.plugin.beginLogin(handle)
					this.display()
				}))

			// Building the URL takes a round trip, so the tap that asked for it has
			// expired by the time there is anything to open. A mobile webview
			// refuses to open a window without one, silently. A link the user taps
			// carries its own activation and works everywhere.
			if (this.authUrl) this.renderAuthLink(containerEl, this.authUrl)
		}

		if (did) {
			const row = new Setting(containerEl)
				.setName('Granted permissions')
				.setDesc('Checking…')
			void this.plugin.grantedScope().then((scope) => {
				const hasSpace = scope.split(/\s+/).some((s) => s.startsWith('space:'))
				row.setDesc(hasSpace
					? 'Includes space access.'
					: 'No space access was granted, so creating or opening a space will fail. Reconnect.')
				// A scope is one long unbroken token. Left in the description it
				// cannot wrap, so it widens the whole settings pane on a phone.
				row.descEl.createDiv({ text: scope || 'unknown', cls: 'atvault-value' })
			}).catch(() => row.setDesc('Could not read the granted permissions.'))
		}

		new Setting(containerEl).setName('Storage').setHeading()

		if (did) this.renderSpaces(containerEl)

		new Setting(containerEl)
			.setName(this.plugin.atSettings.spaceUri ? 'What a space protects' : 'These notes are public')
			.setDesc(this.plugin.atSettings.spaceUri
				? 'A space controls who can read your notes. It does not encrypt them — your host ' +
				  'can always read what you store, the same as any hosted notes app.'
				: 'Without a space, every note is a public record. Anyone who knows your DID can ' +
				  'read all of it.')

		new Setting(containerEl).setName('Sync').setHeading()

		this.renderStatus(containerEl)

		new Setting(containerEl)
			.setName('Device name')
			.setDesc('Used to name conflict copies, so you can tell which device wrote which.')
			.addText((t) => t
				.setValue(this.plugin.atSettings.deviceName)
				.onChange(async (v) => { this.plugin.atSettings.deviceName = v || 'this device'; await this.plugin.persistSettings() }))

		new Setting(containerEl)
			.setName('Suggest handles while signing in')
			.setDesc(
				'Completes handles against typeahead.waow.tech, a public directory of atproto ' +
				'accounts. It sees what you type into that field. Turn this off and type your ' +
				'handle in full instead.',
			)
			.addToggle((t) => t
				.setValue(this.plugin.atSettings.handleSuggestions)
				.onChange(async (v) => { this.plugin.atSettings.handleSuggestions = v; await this.plugin.persistSettings(); this.display() }))

		new Setting(containerEl).setName('Development').setHeading()

		new Setting(containerEl)
			.setName('Sign in without a domain')
			.setDesc(
				'Uses the OAuth localhost exception, so no hosted client metadata is needed. ' +
				'Serve the plugin\'s public/ folder on the port below before connecting. ' +
				'Servers are only encouraged to support this, so yours may refuse.',
			)
			.addToggle((t) => t
				.setValue(this.plugin.atSettings.devLoopback)
				.onChange(async (v) => { this.plugin.atSettings.devLoopback = v; await this.plugin.persistSettings(); this.display() }))

		if (this.plugin.atSettings.devLoopback) {
			new Setting(containerEl)
				.setName('Local callback port')
				.setDesc(`Serve public/ there, e.g. cd public && python3 -m http.server ${this.plugin.atSettings.devLoopbackPort}`)
				.addText((t) => t
					.setValue(String(this.plugin.atSettings.devLoopbackPort))
					.onChange(async (v) => {
						const n = Number(v)
						if (Number.isInteger(n) && n > 0 && n < 65536) {
							this.plugin.atSettings.devLoopbackPort = n
							await this.plugin.persistSettings()
						}
					}))
		}
	}
}

function describeState(status: { state: string; lastSyncAt: number | null; pollDelayMs: number }): string {
	const last = status.lastSyncAt ? `last synced ${since(status.lastSyncAt)}` : 'not synced yet'
	const next = status.state === 'offline'
		? 'retrying'
		: `checking again in ${Math.round(status.pollDelayMs / 1000)}s`
	return `${status.state} · ${last} · ${next}`
}

/** Rough is fine here; the point is "recently" versus "a while ago". */
function since(at: number): string {
	const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
	if (seconds < 60) return `${seconds}s ago`
	const minutes = Math.round(seconds / 60)
	if (minutes < 60) return `${minutes}m ago`
	return `${Math.round(minutes / 60)}h ago`
}

/** `at:space/did:plc:xyz/com.cruftbox.vault.space/3kabc` reads better as its type and key. */
function shortSpace(uri: string): string {
	const parts = uri.split('/')
	return parts.length > 1 ? `${parts[parts.length - 2]} · ${parts[parts.length - 1]}` : uri
}
