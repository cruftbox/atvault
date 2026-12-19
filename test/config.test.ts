// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import { describe, expect, it } from 'vitest'
import { loopback, SCOPE } from '../src/auth/config'

describe('loopback client identity', () => {
  const id = loopback(8765)

  it('uses the localhost origin the spec reserves for development', () => {
    expect(id.clientId.startsWith('http://localhost/?')).toBe(true)
  })

  it('redirects to a loopback IP, since "localhost" is not permitted there', () => {
    expect(id.redirectUri).toBe('http://127.0.0.1:8765/oauth/callback.html')
  })

  it('declares the redirect and scope inside the client_id, as the AS reads them from there', () => {
    const params = new URLSearchParams(id.clientId.split('?')[1])
    expect(params.get('redirect_uri')).toBe(id.redirectUri)
    expect(params.get('scope')).toBe(SCOPE)
  })

  it('carries the port through', () => {
    expect(loopback(3000).redirectUri).toContain(':3000/')
  })
})

describe('space scope', () => {
  it('is keyed by space type, which is what makes the type the consent boundary', async () => {
    const { SPACE_SCOPE } = await import('../src/auth/config')
    const { SPACE_TYPE } = await import('../src/model/nsids')
    expect(SPACE_SCOPE.startsWith(`space:${SPACE_TYPE}?`)).toBe(true)
  })

  it('names every collection, because the default comes from a declaration the server resolves', async () => {
    const { SPACE_SCOPE } = await import('../src/auth/config')
    const { NSID_DOCUMENT, NSID_INFO } = await import('../src/model/nsids')
    // Documents, and the record carrying what the vault is called. A collection
    // the scope does not name is one the vault cannot write.
    expect(params(SPACE_SCOPE).getAll('collection')).toEqual([NSID_DOCUMENT, NSID_INFO])
  })

  it('declares the name record in the space type, so a host resolves it as ours', async () => {
    const { LEXICONS } = await import('../src/model/lexicons')
    const { NSID_INFO } = await import('../src/model/nsids')
    const space = LEXICONS['com.cruftbox.vault.space'] as { defs: { main: { collections: string[] } } }
    expect(space.defs.main.collections).toContain(NSID_INFO)
    expect(LEXICONS[NSID_INFO]).toBeDefined()
  })

  it('asks only to create spaces, since nothing here administers one', async () => {
    const { SPACE_SCOPE } = await import('../src/auth/config')
    // `manage=update` would also authorise addMember and removeMember. Asking
    // for it while sharing does not exist puts a permission on the consent
    // screen that nothing behind it uses.
    expect(params(SPACE_SCOPE).getAll('manage')).toEqual(['create'])
  })

  it('leaves authority unset so it defaults to the user\'s own DID', async () => {
    const { SPACE_SCOPE } = await import('../src/auth/config')
    // `authority=*` would reach spaces anchored on anyone and earns a warning
    // on the consent screen. A personal vault has no use for it.
    expect(params(SPACE_SCOPE).has('authority')).toBe(false)
  })

  it('uses no wildcards for action or manage, which the grammar does not define', async () => {
    const { SPACE_SCOPE } = await import('../src/auth/config')
    const allowed = new Set(['read_self', 'read', 'create', 'update', 'delete'])
    for (const a of params(SPACE_SCOPE).getAll('action')) expect(allowed.has(a)).toBe(true)
    for (const m of params(SPACE_SCOPE).getAll('manage')) {
      expect(['create', 'update', 'delete']).toContain(m)
    }
    expect(SPACE_SCOPE).not.toContain('=*')
  })

  it('declares the same scope in the client identity, or the server refuses it', async () => {
    const { SCOPE, loopback } = await import('../src/auth/config')
    expect(new URL(loopback(8765).clientId).searchParams.get('scope')).toBe(SCOPE)
  })
})

describe('lexicons', () => {
  it('declares a space type, whose name is what a consent screen can show', async () => {
    // Read through the same map the plugin publishes from, so a rename cannot
    // leave the code and the schemas pointing at different NSIDs.
    const { LEXICONS } = await import('../src/model/lexicons')
    const { SPACE_TYPE, NSID_DOCUMENT } = await import('../src/model/nsids')
    const dec = LEXICONS[SPACE_TYPE] as any
    expect(dec.id).toBe(SPACE_TYPE)
    expect(dec.defs.main.type).toBe('space')
    expect(dec.defs.main.name.length).toBeGreaterThan(0)
    expect(dec.defs.main.collections).toContain(NSID_DOCUMENT)
  })

  it('declares the document record under the id the plugin writes', async () => {
    const { LEXICONS } = await import('../src/model/lexicons')
    const { NSID_DOCUMENT } = await import('../src/model/nsids')
    const rec = LEXICONS[NSID_DOCUMENT] as any
    expect(rec.id).toBe(NSID_DOCUMENT)
    expect(rec.defs.main.type).toBe('record')
    expect(rec.defs.main.record.required).toContain('path')
  })

  it('keeps the hosted client metadata in step with the code', async () => {
    const fs = await import('node:fs')
    const url = new URL('../public/oauth/client-metadata.json', import.meta.url)
    const meta = JSON.parse(fs.readFileSync(url, 'utf8'))
    const { SCOPE, HOSTED } = await import('../src/auth/config')
    expect(meta.scope).toBe(SCOPE)
    // A redirect URI the server does not recognise fails the whole flow, and
    // these two are edited in different files.
    expect(meta.redirect_uris).toContain(HOSTED.redirectUri)
    expect(meta.client_id).toBe(HOSTED.clientId)
  })

  it('names a redirect that is a real file, so any static host can serve it', async () => {
    const { HOSTED } = await import('../src/auth/config')
    expect(HOSTED.redirectUri.endsWith('/callback.html')).toBe(true)
  })

  it('declares the plugin as mobile-capable, which is the whole platform decision', async () => {
    const fs = await import('node:fs')
    const manifest = JSON.parse(
      fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'))
    expect(manifest.isDesktopOnly).toBe(false)

    const versions = JSON.parse(
      fs.readFileSync(new URL('../versions.json', import.meta.url), 'utf8'))
    expect(versions[manifest.version]).toBe(manifest.minAppVersion)
  })
})

function params(scope: string): URLSearchParams {
  return new URLSearchParams(scope.split('?')[1] ?? '')
}

describe('lexicon resolution', () => {
  it('derives the authority domain the way a resolver does', async () => {
    const { lexiconAuthorityDomain } = await import('../src/model/lexicons')
    // Drop the final segment, reverse the rest.
    expect(lexiconAuthorityDomain('com.cruftbox.vault.space')).toBe('vault.cruftbox.com')
    expect(lexiconAuthorityDomain('com.cruftbox.vault.document')).toBe('vault.cruftbox.com')
    expect(lexiconAuthorityDomain('com.atmoboards.forum')).toBe('atmoboards.com')
  })

  it('names the exact DNS record a resolver looks for', async () => {
    const { requiredDnsRecord } = await import('../src/model/lexicons')
    expect(requiredDnsRecord('com.cruftbox.vault.space', 'did:plc:abc')).toEqual({
      name: '_lexicon.vault.cruftbox.com',
      type: 'TXT',
      value: 'did=did:plc:abc',
    })
  })

  it('publishes every schema under one authority, as the spec requires', async () => {
    const { LEXICONS, lexiconAuthorityDomain } = await import('../src/model/lexicons')
    const domains = new Set(Object.keys(LEXICONS).map(lexiconAuthorityDomain))
    expect(domains.size).toBe(1)
  })
})
