# Fylo

A self-hosted vault for builds and project files. Fylo keeps the files in your own Telegram account, and gives you a command line, a web app, and restores that are checked byte for byte.

- **Upload** a folder with one command, from your machine or CI. Only new and changed files are sent.
- **Find** files by folder, name, project or version. Preview images, PDFs, code and Markdown.
- **Restore** one file or everything, with every checksum verified.
- **Optional AI** (Google Gemini): summaries, search by meaning, and questions about a document.

It runs as one server with one PostgreSQL database.

## Before you rely on it

- Telegram makes no promise to keep your files, and can restrict accounts that upload too fast. Keep another copy of anything you can't afford to lose.
- Files are not end-to-end encrypted. Encrypt secrets before you store them.
- The database is the only record of which Telegram message holds which file. Fylo saves a copy of that index in your Telegram account by itself. [More about the backup](#8-backing-up-the-index).
- Files can be up to 2 GB.

Fylo uses the Telegram API. It is not made or endorsed by Telegram.

---

## Getting Started

You need an API ID and hash for your Telegram account: sign in at [my.telegram.org](https://my.telegram.org) and open "API development tools".

### With Docker

```bash
cp backend/.env.example backend/.env
```
Set `FYLO_ACCESS_TOKEN` (16 or more random characters), `API_ID` and `API_HASH` in `backend/.env`, then:
```bash
docker compose up -d --build
```

### Without Docker

You need Node.js 22.13 or newer (not 23) and an empty PostgreSQL database.
```bash
npm run setup
```
This installs and builds everything, and creates `backend/.env` with a new access token. Add `API_ID`, `API_HASH` and `DATABASE_URL` there, then:
```bash
npm start
```

### First use

Open http://localhost:5000, enter your access token, and sign in to Telegram. Then create a folder and upload a file.

### Opening it from other devices

At first, only the computer that runs Fylo can open it, and the same goes for share links. To change that, point a domain at that computer and put a reverse proxy with HTTPS in front of Fylo. With [Caddy](https://caddyserver.com), this is the whole `Caddyfile`:
```
files.example.com {
    reverse_proxy localhost:5000
}
```
Then open Fylo at that address, so new share links use it too. Whoever has the access token can read and delete every file, so never use plain `http://` over the internet.

### Turning on AI

Set `GEMINI_API_KEY` in `backend/.env` and restart. Files you already stored are processed in the background. From then on, the text of your documents and your questions are sent to Google.

### Upgrading

Back up the index first, then get the new version and run the same command as for installing. The database is updated when the server starts.

If your database was made with `prisma db push`, before migrations existed, run this once in `backend` first:
```bash
npx prisma migrate resolve --applied 0_init
```
RabbitMQ and Qdrant are no longer used. Search vectors are made again from the stored text, which uses your Gemini quota once.

Only run one Fylo server per Telegram sign-in. Two at the same time can sign each other out.

### Development

```bash
cd backend && npm run dev     # API on port 5000
cd frontend && npm run dev    # Web app on port 3000
```
`npm test` in `backend` and `cli` runs the tests. They need no database, network or Telegram account.

---

## Installing the CLI

```bash
cd cli
npm install
npm run build
npm link
```

---

## CLI Usage Guide

### 1. Authentication
* **Standard Interactive Flow:**
  ```bash
  fylo login
  ```
  It asks for the token, checks it with the server and then saves it.
* **CI/CD Non-Interactive Flow:** Set the `FYLO_API_KEY` (or `FYLO_TOKEN`) environment variable. The client automatically picks it up to authenticate all operations.

### 2. Configuration Settings
Show, set, or read configurations:
```bash
fylo config show
fylo config set apiUrl http://localhost:5000/api
fylo config get apiUrl
```

### 3. Uploading Artifacts
Upload files as tracked developer artifacts:
```bash
fylo upload release.zip --project my-app --version 1.0.0 --env production --tags release,stable
```

### 4. Directory Synchronization
Upload the new and changed files of a folder. With `--delete`, files that are gone locally go to the trash of the vault:
```bash
fylo sync ./dist --name app-builds --delete --yes
```
* `--dry-run` shows what would happen without changing anything.
* `--delete` needs `--name` or `--folder`. It deletes nothing if the local folder is empty or a file could not be uploaded. `--max-delete 20` also stops when more files than that would go.
* `--keep-versions` keeps the earlier copy of every changed file. Without it, the new copy replaces the old one, which goes to the trash.
* `.git`, `node_modules`, `.env` and `.env.*` are never uploaded. Add your own rules with `--exclude` or in a `.fyloignore` file, written like a `.gitignore`. A rule such as `!.env.example` brings a file back.
* Links are not followed.

If any file fails, `sync` lists it and exits with code 1. Run it again to continue; large files go on where they stopped. Add `--verify` to also check that Telegram still holds the unchanged files, and upload damaged ones again.

### 5. Finding, Sharing and Deleting
```bash
fylo ls app-builds              # Files of a folder, with their IDs
fylo search invoice march       # By name, project, version or tag, and by meaning if AI is on
fylo share create <file-id> --hours 24 --max-uses 3
fylo share list
fylo share off <link-id>        # The link stops working
fylo rm <file-id>               # Moves the file to the trash
fylo trash                      # What is in the trash
fylo trash restore <id>         # Takes a file or a folder back out
fylo trash empty                # Deletes all of it from Telegram for good
```
What you delete stays in the trash for 30 days, and is then deleted from Telegram for good. Set `TRASH_DAYS` in `backend/.env` for another number of days. `fylo rm --permanent` skips the trash, for example for a file with a secret in it. Share links stop working while a file is in the trash.

### 6. Restoring
Every file is checked against its checksum before it is put in place. Local files that differ are kept unless you add `--overwrite`.
```bash
fylo folders                              # List folders and their IDs
fylo restore ./restored --name app-builds # One folder
fylo restore ./restored --all             # The whole vault, one subdirectory per folder
fylo download <file-id>                   # A single file
```

### 7. Checking the Vault
```bash
fylo doctor          # Check that Telegram still holds every file, by message and size
fylo doctor --deep   # Download every file and compare checksums
fylo doctor --fix    # Repair damaged files from intact copies, and unpack old .gz copies
```
Run `fylo doctor --deep --fix` once after upgrading from a version before December 2026. Those versions could record duplicates wrongly, and let Telegram re-encode `.png` and `.jpg` files.

Images that were re-encoded cannot be recovered from Telegram. If you still have the originals, `fylo sync <dir> --name <folder> --verify` uploads them again.

### 8. Backing Up the Index
The database is the only record of which Telegram messages hold which files. After changes, at most once an hour, the server saves a copy of this index in the Saved Messages of your Telegram account. It keeps the newest copy of each of the last 7 days that had one.

If you lose the database, set up a new server, sign in with the same Telegram account, and choose **Restore** on the home page. Or use the command line:
```bash
fylo index backups                  # The copies in Telegram
fylo index restore                  # Rebuild a lost database from its newest copy, then run: fylo doctor
fylo index backup                   # Save a copy now
fylo index export fylo-index.json   # Save a copy as a file, to keep somewhere else too
fylo index import fylo-index.json
```
The index lists every file name, but contains no file contents and no share links. It works only with the Telegram account that stored the files.

The copies in Telegram are readable for anyone who can open your Telegram account, like the files themselves. To encrypt them, set `BACKUP_PASSWORD` in `backend/.env`. Keep that password somewhere other than the server: without it, nobody can use the copies.

---

## Production & Automation Workflows

### Environment Variables
Configure the client dynamically in stateless pipeline runners:
* `FYLO_API_URL`: Endpoint path (e.g. `http://localhost:5000/api`).
* `FYLO_API_KEY` / `FYLO_TOKEN`: Secure connection authentication token.
* `FYLO_JSON`: Force standard outputs to return structured JSON.
* `NO_COLOR`: Disables all colored decorations and spinners.
* `FYLO_PROJECT` / `FYLO_VERSION` / `FYLO_COMMIT` / `FYLO_BRANCH` / `FYLO_ENV` / `FYLO_TAGS`: Automated build metadata attributes.

### JSON Output Mode
Pass `--json` or set `FYLO_JSON=true` to pipe structured JSON to `stdout` for downstream processing:
```bash
FILE_ID=$(fylo upload app.zip --json | jq -r '.id')
```

### GitHub Actions
Store your server address and access token as repository secrets, then add this after your build step. The step fails if any file could not be stored.
```yaml
- run: node path/to/fylo/cli/dist/bin/fylo.js sync ./dist --name app-builds
  env:
    FYLO_API_URL: ${{ secrets.FYLO_API_URL }}
    FYLO_API_KEY: ${{ secrets.FYLO_API_KEY }}
```
## License

[MIT](LICENSE)
