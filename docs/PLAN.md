# Fylo: review and plan

Written 25 December 2026, after reading the backend, CLI and web app and running them against a fake Telegram and a fake database. Updated 26 December 2026, after a test on a real Telegram account, the first part of phase 2, and separate reviews of storage, security, AI, the web app, the CLI and the market.

## What Fylo is

Fylo stores files as messages in your own Telegram account. Each folder is a private channel. A Postgres database remembers which message holds which file. On top of that sit previews, AI summaries, semantic search, chat about a document, share links, and a command-line tool for uploading builds from a developer's machine or CI.

The project currently describes itself in two ways:

- The README says "AI-native Developer Artifact & Knowledge Vault".
- The landing page said "Self-Sovereign Decentralized Cloud Storage".

These are different products for different people. This plan follows the first one, and since 26 December the landing page and README do too.

## Is the idea worth building?

**As a free, unlimited Telegram drive: no.** That space is crowded and the established projects are far ahead. In December 2026, [tdl](https://github.com/iyear/tdl) had about 8,500 GitHub stars, [Telegram-Drive](https://github.com/caamer20/Telegram-Drive) about 6,300 and [teldrive](https://github.com/tgdrive/teldrive) about 3,300, all active. [teledrive](https://github.com/mgilangjanuar/teledrive), with about 2,000, is archived.

**As a vault for the output of AI agents: no longer.** An earlier version of this plan called that field new and small. It was wrong. This year [GitHub](https://github.blog/changelog/2026-12-10-issue-artifacts-ga/), [Anthropic](https://code.claude.com/docs/en/artifacts) and [Cloudflare](https://developers.cloudflare.com/artifacts/platform/pricing/) all shipped their own, and [Open Artifacts](https://github.com/openartifactsai/open-artifacts) reached about 2,100 stars in five weeks.

**As a self-hosted tool that keeps builds and files safe and proves it: useful, but unproven.** Nothing in it is hard to copy, so there is no moat today. Two things could become one: a place in people's CI workflows, and a record of never losing a file.

**The one signal worth testing** is that open-source Android projects already post their builds to Telegram from CI, and some run into its 50 MB limit for bots. [Rethink](https://github.com/celzero/rethink-app/blob/main/.github/workflows/nightly.yml) checks for that limit in its workflow. GitHub's own artifacts [can't be downloaded without an account](https://github.com/actions/upload-artifact/issues/51) (190 reactions, open since 2020). [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) and [Obtainium](https://github.com/ImranR98/Obtainium) may already be good enough for them, though, and nobody has been asked yet.

**The main risk is Telegram.** Its [API terms](https://core.telegram.org/api/terms) neither allow nor ban file storage, but:

- Accounts using unofficial clients are watched for abuse, and flooding can mean a permanent ban. A ban would take the files with it.
- The separate [terms for bots](https://telegram.org/tos/bot-developers) name "cloud storage sites" as a use that is not allowed. Fylo signs in as a user, not as a bot, so it can't switch to bots to avoid the point above.
- The terms broadly restrict using data obtained from Telegram for AI. Fylo's AI worker downloads files from Telegram before analysing them.
- The app must say clearly that it uses the Telegram API.

So Telegram should become one storage option among several, not the foundation.

## What is built right

- Uploads are split into clear steps (plan, strategy, retry), with resumable sessions and proper handling of Telegram's rate limits.
- Preview types and storage providers are easy to extend.
- Background jobs are rows in the database, so they survive a crash.
- The CLI works in CI, prints JSON, and picks up Git metadata by itself.

## Where the code did not match the idea

### Fixed on 25 December 2026

| Problem | Effect |
|---|---|
| The API had no authentication | Anyone who could reach the server could read and delete every file, and see the account's phone number |
| Duplicates pointed at the wrong message | A copy in another folder opened a different file, and deleting it destroyed that file |
| Deleting a duplicate deleted the original | Data loss |
| Copies of files over 10 MB were incomplete | A 25 MB copy came back as 10 MB |
| Text files were compressed and renamed | `README.md` became `README.md.gz`, with no preview, search or chat |
| A crafted file name could write outside the uploads folder | Security hole in the preview worker |
| `fylo sync` failed on nested text files | It still reported success |
| `fylo sync` re-uploaded files over 10 MB every time | Wasted time and Telegram quota |
| Folders and totals stopped at 20 files | Files looked missing |
| Code previews showed broken markup | Unreadable |
| `.png` and `.jpg` files were sent to Telegram as photos | Telegram re-encoded them. The originals were lost and downloads broke |
| Empty files could not be stored | Telegram refuses them, so syncs with a `.gitkeep` failed |
| `fylo sync` reported success after failed uploads | It now lists the failures and exits with code 1 |
| A download that broke halfway hung, or could look complete | The connection now closes, and sizes are checked |
| A share link was used up by a download that failed | Two visitors could also both take the last use |
| Checksums ran at 10 MB/s | 10 GB took about 17 minutes per pass. It is now about 20 times faster |
| The server used strangers' public proxies by default | They are now off unless you turn them on |
| Deleting a wrongly recorded file could delete an unrelated message | It could be in a private chat, and would go for both people. Fylo now deletes only messages it can match to the file |
| `fylo sync` removed your own `data.csv.gz` if `data.csv` was next to it | An archive could vanish without `--delete`, with exit code 0 |
| `fylo sync --delete --no-recursive` deleted files in subfolders | They were never looked at, so they counted as deleted locally |
| `fylo sync` guessed when two folders had the same name | With `--delete` it could empty the wrong one. It now stops and asks for the folder ID |
| A large file that changed during upload was stored damaged | The good older version was then removed. The upload is now refused |
| A crash while saving a large file left it half recorded | It could be served as if complete. All parts are now recorded together |
| Opening the share window published a 7-day link | Nothing is shared now until you press "Create link" |
| Semantic Search and AI Chat in the sidebar led to a "not found" page | The links are gone until those pages exist. Search is still in the file list |

New in the CLI: `fylo folders`, `download`, `restore`, `doctor` (with `--deep` and `--fix`), `index export` and `import`, and `sync --verify`.

`npm test` in `backend` and in `cli` covers the storage, access and sync fixes. A full run against a real Postgres database, with only Telegram faked, also passed: sync 218 files, wipe the database, import the index, restore, and compare every byte.

### Fixed on 26 December 2026

| Problem | Effect |
|---|---|
| Fylo needed RabbitMQ and Qdrant next to Postgres | When Qdrant stopped answering, search by meaning silently became search by name. Jobs and search vectors are now in Postgres |
| Three processes used one Telegram sign-in | More memory, and more connections for Telegram to object to. There is one process now |
| A preview that failed once was never tried again | It stayed "queued" forever. It is now tried three times |
| A Gemini rate limit marked files as failed for good | Uploading many files at once lost their summaries. Fylo now waits and continues |
| Files stored while AI was off were never processed | Adding a key now catches up |
| A server started without a network never connected to Telegram | It now keeps trying. The first fix only helped when the attempt timed out, not when it failed at once |
| The landing page made claims that were not true | It now says what Fylo does, where files are and what the limits are |

### Fixed on 26 December 2026, after the reviews

| Problem | Effect |
|---|---|
| A lost connection while saving could leave a file half recorded | It could not be read afterwards. Now either everything is saved or nothing |
| Deleting a file while a copy of it was being stored | The copy lost its bytes |
| An upload to a deleted folder went to Saved Messages | It is now refused |
| A part of a large file could have any size | The file was recorded as complete, but damaged |
| Repeating a request after a lost answer | The file was stored twice. The same file is now returned |
| A file was removed from the list even when Telegram refused to delete it | Its messages could never be found again |
| A refused phone number was sent to Telegram again and again | Dozens of requests in seconds, which can get an account limited |
| Names such as `résumé.pdf` were garbled when uploaded in the browser | Names stored earlier stay as they are |
| Uploads that took longer than five minutes were cut off | They now have 12 hours |
| A share limit of 0 meant "no limit" | It is now refused, and links can be listed and turned off |
| Visitors to a share link could see internal error messages | They now see a general one |
| Many stalled downloads could use up the server's memory | Public downloads are limited to ten at a time |
| The server could be reached from the whole network | It now listens only on this computer unless `HOST` is set |

### Fixed on 27 December 2026, before repairing a real vault

| Problem | Effect |
|---|---|
| `doctor --fix` could unpack the only good `.gz` copy before repairing its damaged duplicates | The duplicates could no longer be repaired |
| An intact file whose size was recorded wrong could not be repaired | It counted as damaged and could not be opened |

### Fixed on 28 December 2026, after two independent reviews

| Problem | Effect |
|---|---|
| Files that were still waiting when the page was closed were forgotten | Nobody was told that they were never stored. They are now listed and can be chosen again together |
| "Lock this browser" locked only one tab | Other open tabs still showed the vault. All tabs now lock |
| "Try again" for a failed preview always failed | It now works |
| Enter in the search could open a result of an earlier text | It now opens the full results until the list is up to date |
| Closing the delete dialog did not stop the delete at once | It now stops after the files that are already being deleted |
| Cancelling a large upload could leave a part in Telegram | The part is now deleted |
| `doctor` stopped when a channel had been deleted in Telegram | It now reports the files in it as missing and goes on |
| The Android action reported success when a file could not be sent | The step now fails |
| A file chosen again could be stored under the name of another one with the same name, size and date | Fylo now says that it can't tell them apart, and asks to add the file again |
| The Docker container could not be reached from outside | It now listens on the published port, and CI checks that |

### Tested on a real Telegram account

On 26 December 2026, in a private test folder that was deleted afterwards: six files, including an image, an empty file and an 11 MB file in two parts. Upload, a second sync that uploads nothing, restore, and a full checksum comparison all worked. Deleting one of two identical images kept the message they share, and replacing or deleting a file removed only its own messages.

### Still open

**Can lose data or fail**
- Large amounts of data have not been tried on a real account. Start with a small folder.
- Existing vaults still hold damage from the old bugs until `fylo doctor --deep --fix` is run. Images that Telegram re-encoded can only be replaced from the originals.
- Files are limited to about 2 GB by the database column. Changing it needs a database migration.
- Parts of uploads that were never finished stay in Telegram until the upload is dropped.
- Files that an older version stored as one large message are still loaded into memory whole.

**Never tried for real**
- AI with a real Gemini key.
- The Android action with a real Telegram bot.
- Files over 100 MB on a real Telegram account.
- Finding the backup of the index in a real Telegram account. It is only tested with a fake Telegram.

**Missing in the web app**
- Chat across files. Questions can only be asked about one file.

**Project upkeep**
- `npm audit` lists 7 known vulnerabilities in the backend and 3 in the Android action, all rated high. None has a safe update yet. They need deeply nested HTML, which the server never reads and the action never lets through: it writes its own two tags and escapes everything else. The others are in the Prisma command-line tool, which only sees the project's own files and database. The web app and the CLI have none.
- CI runs every test on Linux, and the CLI on Windows and macOS too. It also builds the Docker image and starts it.

## The plan

### First version, and why it changed

The obvious plan was to finish the visible features first: the search page, the chat page and a new design. On reflection that is the wrong order:

1. **Trust comes before features.** Nobody forgives a storage product that loses a file.
2. **Restore matters more than chat.** People choose a vault for the day they need something back.
3. **Setup is the real barrier.** Fylo needed Postgres, RabbitMQ, Qdrant, Telegram keys, a Gemini key and three processes. Most people would give up there and never see the design.
4. **Host it yourself first.** A public hosted version would hold strangers' Telegram logins, which is a serious liability.

### Phase 1: safe to trust

Done:
- The fixes in the table above.
- `fylo doctor`, `download` and `restore`, all with checksum verification.
- Index export and import, a first database migration, CI and dependency updates.
- An automatic copy of the index in the account's Saved Messages, at most once an hour and only after changes. A new, empty server finds it and offers to restore it. It is encrypted if `BACKUP_PASSWORD` is set. That is not the default: whoever can read the copies can also read the files next to them, and a forgotten password would make every copy useless.

Left:
- Run it with 10 GB on a real Telegram account.
- Allow files over 2 GB, and separate stored content from file entries in the database. Both change the database.

**Done when:** a 10 GB folder can be synced, the database deleted, and everything restored byte for byte. This works today with 35 MB, a fake Telegram and a manual index export. Without deleting the database, it also works on real Telegram with 12 MB.

### Phase 2: easy to run

Done:
- One server process and Postgres. RabbitMQ and Qdrant are gone, and the server also serves the web app.
- AI is off until a key is added.
- `npm run setup` and `npm start`, or `docker compose up`. The database is prepared when the server starts.
- An accurate landing page and README.
- The Docker image works: it could not start before. CI starts it and opens it from outside the container.

Left:
- Extract text at upload, not from a Telegram download.
- Add local disk and S3-compatible storage for files next to Telegram.
- Add a setup screen for the storage and AI settings. Telegram sign-in is already in the web app.

**Done when:** a developer who has never seen Fylo gets from clone to first upload without help.

### Phase 3: good to use

Done:
- A test on a real Telegram account with files of up to 23 MB: sync, continuing an interrupted upload, restore, sharing, and upload and delete in the web app.
- A new web app with home, files, search, share links and settings, for desktop and phone, light and dark, and usable from the keyboard.
- Uploads in parts that show real progress, can be paused, and go on after the page was closed.
- Share links that can be limited, listed and turned off. Files can be renamed and moved.
- Search by name, project, version, commit and tag first, and then by meaning.
- A trash. Deleted files stay in Telegram for 30 days (`TRASH_DAYS`), so deleting asks nothing and can be undone. Files that `fylo sync` replaces or deletes go there too.
- `fylo ls`, `search`, `share` and `rm`, and a `sync` that does not delete anything when something went wrong.

Left:
- Project pages with the history of builds.
- Removing the parts of large uploads that were never finished. They stay in Telegram until the upload is cancelled.
- Downloads send nothing until a whole 10 MB part has arrived. They should pass on each piece as it comes.
- Downloads from a real Telegram account ran at 0.25 to 1.1 MB/s, most often at the low end, even when the internet connection was much faster. Telegram probably limits them. Find out whether that can be avoided.

**Done when:** every item in the navigation works, and every status shown is real.

### Phase 4: the reason to choose Fylo

- Search passages, not whole files, and show the matching text with a link to its place.
- Chat that cites its sources and remembers the conversation.
- An MCP server, so AI agents can store, find and fetch artifacts with limited permissions.
- A compare view between two versions of a build.
- The test of the GitHub Action in `action/`, which posts Android builds to Telegram and works without a Fylo server. Offer it to about 30 open-source Android projects that already post builds by hand. If at least 5 still use it after two weeks, build on it. If not, stop. It needs a first post on real Telegram before that.

**Done when:** an agent can answer "which build introduced this config change?" from the vault, with a link.

## Design

This was the plan for the new web app. The old one was a generic dashboard: large decorative cards pushed the files off the first screen, and much of the text was 10 to 11 pixels. Everything below is built except project pages, undo, highlighted passages, and access tokens in the settings.

| Area | Change |
|---|---|
| Home | Replace the three statistic cards with search, recent files and anything that needs attention, such as failed uploads |
| Files | A dense, sortable list with multi-select, and delete, rename, move and undo. Upload by dropping files anywhere on the page |
| Uploads | A tray with real progress for each file, plus pause, retry and clear reasons for failures |
| Projects | A page per project with a version timeline showing commit, branch, environment and files |
| File view | A full page with its own address, not a small window. Preview on the left; details, versions, sharing and questions on the right |
| Search | One box for names and meaning, with the matching passage highlighted. Open it anywhere with Ctrl+K |
| Sharing | Choose expiry and limits first, then create the link. A page lists every live link with a revoke button |
| Settings | Storage, Telegram connection, AI and what it sends, access tokens |
| Phone | File actions in a bottom sheet, and the upload area reduced to a button |
| Look | Body text at 14 pixels or more, readable contrast, full keyboard use, no decorative glows, one accent colour |

## The future

- **Next:** the vault a solo developer runs at home or on a small server, for builds, documents and AI output.
- **Later:** small teams, with several users, separate tokens for each machine or agent, and an activity log.
- **Possible income:** hosted Fylo using ordinary object storage. Telegram stays an option for people hosting it themselves, never part of the paid service.
- **Not planned:** "unlimited free storage" as the selling point, media streaming, or a public service that holds users' Telegram logins.
