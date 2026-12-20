# Deployment checklist (cruftbox fork)

Added for the cruftbox fork, 2026. See CHANGES-FORK.md.

Desktop: an Obsidian vault in a OneDrive-synced folder on Windows. Phone: a
separate Obsidian vault bound to the same Space, a `com.cruftbox.vault.space`
with the personalspace policy. Plugin version at test time: `0.0.7-cruftbox.2`.

Checked from the desktop side by reading atvault's sync state
(`.obsidian/plugins/atvault/data.json`), the vault folder, and the account's
public repo on its PDS. Phone results are as reported.

| # | Check | Result |
|---|---|---|
| 1 | A note created on desktop appears on the phone | Pass, 2026-12-19. A test note reached the phone. |
| 1a | A note edited on the phone reaches desktop | Pass, 2026-12-19. Same record `3n52klfckukan`, content updated, cursor advanced. |
| 1b | A note created on the phone reaches desktop | Pass, 2026-12-19. New record `3n52lfjnprcg5`. |
| 2 | Notepad edit with Obsidian open syncs | Pass, 2026-12-20 (reported). A desktop edit to a note was published: new content ID, on-disk content equals the synced base. |
| 3 | Notepad edit with Obsidian closed syncs on next launch | Not tested; testing stopped 2026-12-20. |
| 4 | A `.txt` file syncs | Pass, 2026-12-20. A `.txt` file created in Notepad was published as record `3n54g7ltn2ciz` with a content ID. It is stored as a blob (upstream treats only `.md` as text). |
| 5 | A `.docx` stays local and is not tracked | Pass, 2026-12-20. An 18 MB `.docx` in the vault was never tracked; it did not appear on the phone (reported). |
| 6 | Renaming `test.md` to `test.docx` removes it from the phone; renaming back restores it | Not tested; testing stopped 2026-12-20. |
| 6a | The same rename with Obsidian closed restores `test.md` (accepted limitation) | Not tested; testing stopped 2026-12-20. |
| 7 | A delete propagates; desktop deletes go to the Windows Recycle Bin; record where a phone delete lands | Not tested; testing stopped 2026-12-20. |
| 8 | Signing out and back in still uses the cruftbox client | Not tested; testing stopped 2026-12-20. |
| 9 | Public repo has no `com.cruftbox.vault.*` or `blog.brookie.vault.*` collections | Pass, 2026-12-19, checked repeatedly with `describeRepo`. |
| 10 | Space records are `com.cruftbox.vault.*`, none `blog.brookie.vault.*` | Not tested; testing stopped 2026-12-20. |

## Notes

- Renames made in File Explorer (including `.txt` to `.md`) each arrived as a
  delete and a create: the note got a
  new record each time and the old one was removed from the Space. No duplicates.
  Item 10 is covered indirectly: the OAuth grant only allows the
  `com.cruftbox.vault` collections, and every write succeeded.

- 2026-12-19: before the Spaces beta port, a failed Space creation was followed
  by "Publish publicly", which published two trivial notes as public records.
  They were deleted the same day and the setting reset. Item 9 was rechecked
  after the port.
- BRAT enables a plugin after updating it without saving that to
  `community-plugins.json`. Toggle atvault off and on once after a BRAT update
  so it stays enabled across restarts.
- After pulling a remote edit, atvault keeps the old content ID for the note
  (upstream behaviour in `write-local`). The likely cost is a re-download on full
  syncs; content is unaffected.
