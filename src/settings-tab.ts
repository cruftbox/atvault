import { App, Notice, PluginSettingTab, Setting } from 'obsidian'
import { describeError } from './backend/xrpc'
import { HandleSuggest } from './handle-suggest'
import type { Actor } from './platform/directory'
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
	/** Members of the bound space, and the handles behind their DIDs. */
	private members: string[] | null = null
	private handles = new Map<string, Actor>()
	private loadingMembers = false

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

		if (current) {
			this.renderName(containerEl, current)
			this.renderSharing(containerEl, current)
		}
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

	private renderSharing(containerEl: HTMLElement, space: string): void {
		new Setting(containerEl).setName('Sharing').setHeading()

		if (this.members === null) {
			const row = new Setting(containerEl).setName('Shared with').setDesc('Checking…')
			if (!this.loadingMembers) {
				this.loadingMembers = true
				void this.plugin.members(space)
					.then(async (dids) => {
						this.members = dids
						this.handles = await this.plugin.directory.describe(dids)
					})
					.catch((err) => { row.setDesc(describeError(err)) })
					.finally(() => { this.loadingMembers = false; this.refresh() })
			}
		} else if (this.members.length === 0) {
			new Setting(containerEl)
				.setName('Shared with')
				.setDesc('Nobody yet. Anyone you add can read this vault.')
		} else {
			for (const did of this.members) {
				const actor = this.handles.get(did)
				new Setting(containerEl)
					.setName(actor ? `@${actor.handle}` : did)
					.setDesc(actor?.displayName ?? did)
					.addButton((b) => b.setButtonText('Remove').setWarning().onClick(async () => {
						try {
							await this.plugin.unshare(space, did)
							this.members = null
							new Notice('atvault: removed.')
							this.refresh()
						} catch (err) {
							new Notice(`atvault: could not remove — ${describeError(err)}`, 12_000)
						}
					}))
			}
		}

		// A handle typed here has to become a DID, which is what the member list
		// actually holds. Picking from the suggestions carries the DID across;
		// typing one in full is resolved on the way through.
		let picked: Actor | null = null
		let typed = ''
		new Setting(containerEl)
			.setName('Add someone')
			.setDesc('They will be able to read every note in this vault.')
			.addText((t) => {
				t.setPlaceholder('handle or DID')
				t.onChange((v) => { typed = v; picked = null })
				new HandleSuggest(this.app, t.inputEl, this.plugin.directory, (actor) => {
					picked = actor
					typed = actor.handle
				})
			})
			.addButton((b) => b.setCta().setButtonText('Add').onClick(async () => {
				const did = picked?.did ?? (typed.trim().startsWith('did:') ? typed.trim() : null)
				if (!did) {
					new Notice('atvault: pick someone from the list, or paste their DID.', 10_000)
					return
				}
				try {
					await this.plugin.share(space, did)
					this.members = null
					new Notice('atvault: shared.')
					this.refresh()
				} catch (err) {
					new Notice(`atvault: could not share — ${describeError(err)}`, 12_000)
				}
			}))

		new Setting(containerEl)
			.setName('What sharing does today')
			.setDesc(
				'Members can read this vault. Opening a vault someone else shared with you is ' +
				'not built yet — it needs permission to reach spaces anchored on another ' +
				'account, and a place to put their notes.',
			)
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
				.addText((t) => t.setPlaceholder('you.bsky.social').onChange((v) => { handle = v }))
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

/** `at://did:plc:xyz/space/blog.brookie.vault.space/3kabc` reads better as its key. */
function shortSpace(uri: string): string {
	const parts = uri.split('/')
	return parts.length > 1 ? `${parts[parts.length - 2]} · ${parts[parts.length - 1]}` : uri
}
