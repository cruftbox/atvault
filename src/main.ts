// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import { Notice, Platform, Plugin, requestUrl, TFile, TFolder, type TAbstractFile } from 'obsidian'
import { beginLogin, completeLogin, resumeLogin, sessionScope, signOut as oauthSignOut } from './auth/oauth'
import { MemoryBackend } from './backend/memory'
import { backendFor, storageFor } from './backend/select'
import {
	createVaultSpace, listVaultSpaces, readVaultInfo, writeVaultInfo, type VaultInfo,
} from './backend/spaces'
import type { SpaceBackend } from './backend/types'
import { SPACE_TYPE } from './model/nsids'
import { PublicDirectory, type Directory } from './platform/directory'
import { strandedFolders } from './platform/vault'
import { ObsidianVault } from './platform/obsidian-vault'
import { VaultSession, type SessionHost, type SyncStatus } from './session'
import { AtVaultSettingTab } from './settings-tab'
import { DEFAULT_SETTINGS, type AtVaultSettings } from './settings'
import { emptyState, type SyncState } from './sync/state'
import { HOSTED, loopback, OBSIDIAN_AUTH_ACTION, type ClientIdentity } from './auth/config'
import { isSyncable } from './model/syncable'

/**
 * The Obsidian side of atvault.
 *
 * Everything here is adapter work: OAuth, settings, commands, and translating
 * vault events into calls on a `VaultSession`. The decisions about *what* to
 * sync and *when* live in the session, where they can be tested without
 * launching Obsidian.
 */
export default class AtVaultPlugin extends Plugin {
	atSettings!: AtVaultSettings
	private session: VaultSession | null = null
	private statusBar!: HTMLElement
	private settingTab: AtVaultSettingTab | null = null
	/** Kept so settings can list and create spaces without a second sign-in. */
	agent: { handle(pathname: string, init: RequestInit): Promise<Response> } | null = null

	override async onload(): Promise<void> {
		this.atSettings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData())
		this.statusBar = this.addStatusBarItem()
		this.statusBar.setText('atvault: not connected')
		// "3 not downloaded" is not much use without somewhere to go. A deferred
		// attachment is not on disk, so it cannot be clicked in the file explorer
		// either, and the only other route is a command nobody knows to look for.
		this.statusBar.addClass('mod-clickable')
		this.registerDomEvent(this.statusBar, 'click', () => {
			if (this.pendingAttachments().length > 0) void this.downloadAttachments()
			else void this.session?.syncNow()
		})
		this.settingTab = new AtVaultSettingTab(this.app, this)
		this.addSettingTab(this.settingTab)
		this.listen()

		// The authorization server redirects to a static page we host, which
		// bounces here. A plugin has no URL of its own to be redirected to.
		this.registerObsidianProtocolHandler(OBSIDIAN_AUTH_ACTION, (params) => {
			void this.finishLogin(params as Record<string, string>)
		})

		this.addCommand({ id: 'sync-now', name: 'Sync now', callback: () => void this.session?.syncNow() })
		this.addCommand({
			id: 'download-attachments',
			name: 'Download all pending attachments',
			callback: () => void this.session?.downloadAll(),
		})
		this.addCommand({ id: 'connect', name: 'Connect account', callback: () => void this.beginLogin() })
		this.addCommand({
			id: 'tidy-stranded-folders',
			name: 'Remove empty folders left by an earlier version',
			callback: () => void this.tidyStrandedFolders(),
		})

		// Drives the real vault through the real engine against a Space that only
		// exists in memory. No account, no network, no hosted client metadata —
		// so renames, merges, conflicts and the delete guard can be exercised on
		// real files before any of that is set up. State is lost on reload, which
		// is the point: it is a test fixture, not a storage mode.
		this.addCommand({
			id: 'dev-offline-space',
			name: 'Developer: connect to an in-memory space',
			// Starts from nothing, deliberately. Handing the real sync state to an
			// empty backend makes every tracked document look deleted, and the
			// reconciler would faithfully delete the files to match.
			callback: () => void this.start(new MemoryBackend(), emptyState())
				.then(() => this.session?.fullSync())
				.then(() => new Notice('atvault: connected to an in-memory space. Nothing leaves this device.')),
		})

		if (this.atSettings.did) {
			try {
				await this.connect()
			} catch (err) {
				console.error('[atvault] could not resume session', err)
				this.statusBar.setText('atvault: offline')
				new Notice('atvault: could not resume your session. Reconnect in settings.')
			}
		}
	}

	/**
	 * Clean up after the parent-path bug fixed in 0.0.4.
	 *
	 * Until then, writing a file in the vault root created a folder named after
	 * it minus its last character. Those folders are real, and they stay until
	 * something removes them. Only empty folders whose name matches a file
	 * sitting beside them are touched, and they go to the trash rather than
	 * being unlinked, so a wrong guess is recoverable.
	 */
	private async tidyStrandedFolders(): Promise<void> {
		const files = this.app.vault.getFiles().map((f) => f.path)
		const empty = this.app.vault.getAllLoadedFiles()
			.filter((f): f is TFolder => f instanceof TFolder && f.children.length === 0)
			.map((f) => f.path)

		const stranded = strandedFolders(files, empty)
		if (stranded.length === 0) {
			new Notice('atvault: no folders to tidy.')
			return
		}

		console.info('[atvault] removing stranded folders:', stranded)
		let removed = 0
		for (const path of stranded) {
			const folder = this.app.vault.getAbstractFileByPath(path)
			// Re-checked rather than trusted: the list was taken a moment ago.
			if (!(folder instanceof TFolder) || folder.children.length > 0) continue
			await this.app.vault.trash(folder, true)
			removed++
		}
		new Notice(`atvault: moved ${removed} empty folder${removed === 1 ? '' : 's'} to the trash.`, 10_000)
	}

	/** Which client identity this vault authenticates as. */
	identity(): ClientIdentity {
		return this.atSettings.devLoopback ? loopback(this.atSettings.devLoopbackPort) : HOSTED
	}

	/**
	 * Start sign-in, and return the URL to send the user to.
	 *
	 * Building that URL means a round trip to the authorization server, so by the
	 * time there is anything to open, the tap that asked for it is long over. A
	 * mobile webview blocks a popup with no user activation behind it, silently,
	 * which is why this used to do nothing at all on a phone while working on
	 * desktop, where Electron does not enforce that.
	 *
	 * So opening is attempted but never relied upon. The caller is handed the URL
	 * and shows it as something to tap, which needs no activation to have
	 * survived and works everywhere.
	 */
	async beginLogin(identifier?: string): Promise<string | null> {
		const id = identifier?.trim() || this.atSettings.handle
		if (!id) { new Notice('atvault: enter your handle in settings first.'); return null }
		try {
			const url = await beginLogin(this.identity(), id)
			this.atSettings.handle = id
			await this.persistSettings()

			// Desktop opens from here. On mobile this is expected to do nothing.
			if (!Platform.isMobileApp) {
				// The system browser, deliberately: Obsidian's own window never
				// navigates away from the vault.
				window.open(url, '_blank')
			}
			return url
		} catch (err) {
			console.error('[atvault] login failed to start', err)
			new Notice(`atvault: could not start sign-in — ${(err as Error).message}`)
			return null
		}
	}

	private async finishLogin(params: Record<string, string>): Promise<void> {
		try {
			const search = new URLSearchParams()
			for (const [k, v] of Object.entries(params)) if (k !== 'action') search.set(k, v)

			// A refused authorization comes back through the same redirect as a
			// successful one, so it arrives here rather than as a thrown error.
			const failure = search.get('error')
			if (failure) {
				const detail = search.get('error_description') ?? ''
				console.error('[atvault] authorization refused', failure, detail)
				new Notice(`atvault: sign-in refused — ${failure}${detail ? `: ${detail}` : ''}`, 15_000)
				return
			}

			const { did, scope } = await completeLogin(this.identity(), search)
			console.info('[atvault] granted scope:', scope)
			this.atSettings.did = did
			await this.persistSettings()
			await this.connect()
			// Sign-in completes in a browser, so whatever the settings pane drew
			// before the round trip is now stale.
			this.settingTab?.refresh()
			new Notice('atvault: connected.')
		} catch (err) {
			console.error('[atvault] authorization failed', err)
			new Notice(`atvault: sign-in failed — ${(err as Error).message}`)
		}
	}

	/** What the server actually granted this session. */
	async grantedScope(): Promise<string> {
		if (!this.atSettings.did) return ''
		return sessionScope(this.identity(), this.atSettings.did)
	}

	async listSpaces(): Promise<string[]> {
		if (!this.agent) throw new Error('not connected')
		const spaces = await listVaultSpaces(this.agent, this.atSettings.did!, SPACE_TYPE)
		return spaces.map((s) => s.uri)
	}

	async createSpace(): Promise<string> {
		if (!this.agent) throw new Error('not connected')
		return createVaultSpace(this.agent, SPACE_TYPE)
	}

	/**
	 * Handle lookup, for the fields that take a person.
	 *
	 * Deliberately goes through `requestUrl` rather than `fetch`: it is not
	 * subject to CORS, so a directory that has not thought about browser clients
	 * still works, and on mobile there is nothing else to use anyway.
	 */
	readonly directory: Directory = new PublicDirectory(
		async (url) => (await requestUrl({ url })).json,
	)

	/** The Obsidian vault this plugin instance belongs to. */
	vaultLabel(): string {
		return this.app.vault.getName()
	}

	/** What the vault is doing, or null when nothing is bound. */
	syncStatus(): SyncStatus | null {
		return this.session?.status() ?? null
	}

	/** Attachments known about but not downloaded, largest first. */
	pendingAttachments(): { path: string; size: number }[] {
		return (this.session?.pendingAttachments() ?? [])
			.slice()
			.sort((a, b) => b.size - a.size)
	}

	async downloadAttachments(): Promise<void> {
		await this.session?.downloadAll()
	}

	/** Sync on demand, from the settings pane. */
	async syncNow(): Promise<void> {
		await this.session?.syncNow()
	}

	/** What this vault is called, as stored in the space itself. */
	async vaultName(uri: string): Promise<VaultInfo | undefined> {
		if (!this.agent || !this.atSettings.did) return undefined
		return readVaultInfo(this.agent, this.atSettings.did, uri)
	}

	async renameVault(uri: string, info: VaultInfo): Promise<void> {
		if (!this.agent || !this.atSettings.did) throw new Error('not connected')
		await writeVaultInfo(this.agent, this.atSettings.did, uri, info, new Date().toISOString())
	}

	async signOut(): Promise<void> {
		const did = this.atSettings.did
		await this.teardown()
		this.atSettings.did = null
		this.agent = null
		await this.persistSettings()
		if (did) await oauthSignOut(this.identity(), did)
		this.statusBar.setText('atvault: not connected')
		this.settingTab?.refresh()
	}

	/**
	 * Bind this vault to a space, or to null for public records.
	 *
	 * Sync state is discarded, deliberately. Base CIDs describe documents in the
	 * space we are leaving, and carrying them over would make every local file
	 * look like a document the new space had deleted — which the reconciler would
	 * faithfully act on. Starting untracked means every note is simply published
	 * into the new space, and nothing local is touched.
	 */
	async selectSpace(uri: string | null, publicRepo = false): Promise<void> {
		// Tear down first, and only then discard the state. The old session
		// flushes whatever was queued as it goes, and saving that writes its sync
		// state back — so clearing first meant the new Space inherited the old
		// one's tracked documents. Every local file then looked like a document
		// the new Space had deleted, and the reconciler deleted it.
		await this.teardown()
		this.atSettings.spaceUri = uri
		this.atSettings.publicRepo = uri === null && publicRepo
		this.atSettings.syncState = emptyState()
		await this.persistSettings()
		await this.connect()
	}

	private async connect(): Promise<void> {
		const did = this.atSettings.did
		if (!did) return
		const agent = await resumeLogin(this.identity(), did)
		this.agent = agent

		// Signing in does not start publishing. Somewhere has to be chosen first,
		// and until it is, nothing leaves the machine. Installing this on a vault
		// of existing notes and having them published on sign-in would be the
		// worst thing it could do, and "no space yet" must not mean "public".
		const storage = storageFor(this.atSettings.spaceUri, this.atSettings.publicRepo)
		if (!storage) {
			await this.teardown()
			this.statusBar.setText('atvault: nowhere to sync')
			new Notice('atvault: signed in. Nothing syncs until you choose where notes go, in settings.', 12_000)
			return
		}

		await this.start(backendFor(agent, did, storage))
		if (storage.kind === 'public') {
			new Notice('atvault: notes are being stored as public records. Anyone who knows your account can read them.', 12_000)
		}
		await this.session?.resume()
	}

	/** Everything the session needs from Obsidian, and nothing more. */
	private host(): SessionHost {
		return {
			notice: (severity, message) => new Notice(`atvault: ${message}`, severity === 'warn' ? 12_000 : 6_000),
			status: (text) => this.statusBar.setText(text),
			schedule: (ms, fn) => {
				const handle = window.setTimeout(fn, ms)
				return () => window.clearTimeout(handle)
			},
			save: async (state: SyncState) => {
				this.atSettings.syncState = state
				await this.saveData(this.atSettings)
			},
		}
	}

	/**
	 * Vault events, wired once for the life of the plugin.
	 *
	 * `registerEvent` ties a listener to the plugin, not to a session, so doing
	 * this inside `start()` stacked another full set every time a vault was bound
	 * to a different Space. Every edit then fired as many times as the user had
	 * ever rebound. They dispatch to whichever session exists now, or to nothing.
	 */
	private listen(): void {
		// Registered once the layout is ready, deliberately. Obsidian replays
		// `create` for every existing file during startup, which would mark a whole
		// vault dirty and make every launch re-read every note. `resume()` scans
		// the working copy instead, and reads only what actually changed.
		this.app.workspace.onLayoutReady(() => {
			// Obsidian only ever says a file is different, never how, which is
			// exactly why the engine keeps the last synced content as a merge base.
			this.registerEvent(this.app.vault.on('modify', (f) => this.touch(f)))
			this.registerEvent(this.app.vault.on('create', (f) => this.touch(f)))
			this.registerEvent(this.app.vault.on('rename', (f: TAbstractFile, oldPath: string) => {
				void this.session?.renamed(oldPath, f.path)
			}))
			this.registerEvent(this.app.vault.on('delete', (f: TAbstractFile) => {
				// A folder carries its documents with it. Obsidian does not
				// necessarily report each one going, so they are found by prefix.
				void (f instanceof TFile
					? this.session?.deleted(f.path)
					: this.session?.deletedFolder(f.path))
			}))
		})
		this.registerEvent(this.app.workspace.on('file-open', (file) => {
			if (file) void this.session?.opened(file.path, () => this.app.vault.cachedRead(file))
		}))
		// Switching away is the moment to publish: the alternative is holding an
		// edit until the next poll on a vault nobody is looking at.
		this.registerDomEvent(window, 'blur', () => void this.session?.flush())
		// Coming back is the moment to pull, for the same reason in reverse.
		this.registerDomEvent(window, 'focus', () => void this.session?.focused())
		// A phone never blurs a window. Backgrounding is the only warning there is
		// that the app may not get another chance to write.
		this.registerDomEvent(document, 'visibilitychange', () => {
			if (document.hidden) void this.session?.flush()
			else void this.session?.focused()
		})
	}

	private async start(backend: SpaceBackend, state = this.atSettings.syncState): Promise<void> {
		// Whatever the previous session still had queued goes out before the new
		// one takes over — a rebind must not drop edits made a second ago.
		await this.teardown()

		this.session = new VaultSession(
			new ObsidianVault(this.app.vault),
			backend,
			this.host(),
			{ device: this.atSettings.deviceName, syncable: isSyncable },
			state,
		)

		this.session.start()
	}

	private touch(f: TAbstractFile): void {
		// Folders arrive here too, and have no content to publish.
		if (!(f instanceof TFile)) return
		this.session?.touch(f.path)
	}

	async persistSettings(): Promise<void> {
		await this.saveData(this.atSettings)
	}

	private async teardown(): Promise<void> {
		const session = this.session
		this.session = null
		await session?.dispose()
	}

	override async onunload(): Promise<void> {
		await this.teardown()
		await this.persistSettings()
	}
}
