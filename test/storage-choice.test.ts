// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import { describe, expect, it } from 'vitest'
import { backendFor, storageFor } from '../src/backend/select'
import { PublicRepoBackend } from '../src/backend/public-repo'
import { SpacesBackend } from '../src/backend/spaces'
import { DEFAULT_SETTINGS } from '../src/settings'

const agent = { handle: async () => new Response('{}') } as never
const DID = 'did:plc:gytmd6qtieop5agehwy3oajn'
const SPACE = `at://${DID}/space/com.cruftbox.vault.space/3kspacekey`

describe('where a vault keeps its notes', () => {
  it('is nowhere, on a fresh install', () => {
    // The whole point: installing on a vault of existing notes and signing in
    // must not publish them. Nothing is chosen, so nothing syncs.
    expect(DEFAULT_SETTINGS.spaceUri).toBeNull()
    expect(DEFAULT_SETTINGS.publicRepo).toBe(false)
    expect(storageFor(DEFAULT_SETTINGS.spaceUri, DEFAULT_SETTINGS.publicRepo)).toBeNull()
  })

  it('does not read "no space yet" as "publish publicly"', () => {
    expect(storageFor(null, false)).toBeNull()
  })

  it('publishes publicly only when that was asked for', () => {
    expect(storageFor(null, true)).toEqual({ kind: 'public' })
  })

  it('prefers a space over the public flag, whatever the flag says', () => {
    expect(storageFor(SPACE, true)).toEqual({ kind: 'space', uri: SPACE })
  })

  it('builds the backend each choice names', () => {
    expect(backendFor(agent, DID, { kind: 'space', uri: SPACE })).toBeInstanceOf(SpacesBackend)
    expect(backendFor(agent, DID, { kind: 'public' })).toBeInstanceOf(PublicRepoBackend)
  })
})
