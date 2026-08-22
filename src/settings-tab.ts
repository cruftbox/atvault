import { App, Notice, PluginSettingTab, Setting } from 'obsidian'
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

	private renderSpaces(containerEl: HTMLElement): void {
		const current = this.plugin.atSettings.spaceUri

		const setting = new Setting(containerEl)
			.setName('Space')
			.setDesc(current
				? this.names.get(current) ?? shortSpace(current)
				: 'None — storing notes as public records.')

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
		} else {
			setting.addDropdown((d) => {
				d.addOption('', 'None (public records)')
				for (const uri of this.spaces!) d.addOption(uri, this.names.get(uri) ?? shortSpace(uri))
				d.setValue(current ?? '')
				d.onChange(async (v) => {
					await this.plugin.selectSpace(v || null)
					this.display()
				})
			})
		}

		setting.addButton((b) => b.setButtonText('Create').onClick(async () => {
			try {
				const uri = await this.plugin.createSpace()
				this.spaces = null
				this.spacesError = null
				this.names.clear()
				await this.plugin.selectSpace(uri)
				new Notice('atvault: space created and bound to this vault.')
				this.display()
			} catch (err) {
				new Notice(`atvault: could not create a space — ${describeError(err)}`, 12_000)
			}
		}))

		if (current) this.renderName(containerEl, current)
	}

	/** Read the names of every listed space, so the dropdown is legible. */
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
		new Setting(containerEl)
			.setName('Synced through')
			.setDesc(status.cursor ?? 'nothing yet — the next sync reads the whole Space')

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
		const { containerEl } = this
		containerEl.empty()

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
						this.display()
						if (handle) await this.plugin.beginLogin(handle)
					}))
				.addButton((b) => b.setButtonText('Sign out').onClick(() => void this.plugin.signOut().then(() => this.display())))
		} else {
			let handle = ''
			new Setting(containerEl)
				.setName('Handle or DID')
				.setDesc('Opens your browser to authorise this vault.')
				.addText((t) => {
					t.setPlaceholder('you.bsky.social')
					t.onChange((v) => { handle = v })
					// A mistyped handle fails at sign-in with nothing useful to say,
					// so it is worth turning into a list to pick from.
					new HandleSuggest(this.app, t.inputEl, this.plugin.directory, (actor) => { handle = actor.handle })
				})
				.addButton((b) => b.setCta().setButtonText('Connect').onClick(() => void this.plugin.beginLogin(handle)))
		}

		if (did) {
			const row = new Setting(containerEl)
				.setName('Granted permissions')
				.setDesc('Checking…')
			void this.plugin.grantedScope().then((scope) => {
				const hasSpace = scope.split(/\s+/).some((s) => s.startsWith('space:'))
				row.setDesc(
					(hasSpace
						? 'Includes space access. '
						: 'No space access was granted — creating or opening a space will fail. Reconnect. ') +
					(scope || 'unknown'),
				)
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
			.setName('Commit after')
			.setDesc('Seconds of no typing before edits are published. Bursts are still batched, so this cannot commit more than once every 15 seconds on its own.')
			.addSlider((s) => s
				.setLimits(2, 60, 1).setDynamicTooltip()
				.setValue(this.plugin.atSettings.idleSeconds)
				.onChange(async (v) => { this.plugin.atSettings.idleSeconds = v; await this.plugin.persistSettings() }))

		new Setting(containerEl)
			.setName('Check for changes at most every')
			.setDesc('How long between checks once a vault is idle. While you are editing, atvault checks every few seconds.')
			.addSlider((s) => s
				.setLimits(15, 300, 5).setDynamicTooltip()
				.setValue(this.plugin.atSettings.pollSeconds)
				.onChange(async (v) => { this.plugin.atSettings.pollSeconds = v; await this.plugin.persistSettings() }))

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

/** `at://did:plc:xyz/space/blog.brookie.vault.space/3kabc` reads better as its key. */
function shortSpace(uri: string): string {
	const parts = uri.split('/')
	return parts.length > 1 ? `${parts[parts.length - 2]} · ${parts[parts.length - 1]}` : uri
}
