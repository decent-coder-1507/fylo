Fylo — An AI-native Developer Artifact & Knowledge Vault

**Tagline:**
Store, organize, preview, search and intelligently retrieve development artifacts using AI workflows.

**Project Fits into:**
- Developer Tools
- Productivity

---

## Architecture Overview

Fylo consists of two main parts:
1. **Backend Server**: Express/Node application that handles upload plans, strategy decisions (duplicate reuse, chunked, compression), metadata indexing (with Prisma & PostgreSQL), and Telegram media channel coordination.
2. **CLI client (`fylo`)**: Node-based command-line interface that allows developers to upload, query, sync, and catalog project builds from local directories or CI/CD pipelines.

---

## Installing the CLI

To compile and link the CLI client:
```bash
cd cli
npm install
npm run build
npm link
```

---

## Securing the Server

Every API request must carry an access token, except opening a share link. Set it in `backend/.env`:
```bash
FYLO_ACCESS_TOKEN=<at least 16 random characters>
```
Use the same value to unlock the web app and for `fylo login`. If it is not set, the server prints a temporary token each time it starts.

---

## Setting Up the Database

For a new, empty database, run this in `backend`:
```bash
npx prisma migrate deploy
```
If your database was created earlier with `prisma db push`, tell Prisma that the first migration is already in place:
```bash
npx prisma migrate resolve --applied 0_init
```

---

## CLI Usage Guide

### 1. Authentication
* **Standard Interactive Flow:**
  ```bash
  fylo login <token>
  ```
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
Compare local folders against remote vaults and upload only changed files. Can automatically clean up obsolete remote files:
```bash
fylo sync ./dist --name app-builds --delete --yes
```
If any file fails, `sync` lists it and exits with code 1. Add `--verify` to also check that Telegram still holds the unchanged files, and upload damaged ones again.

### 5. Restoring
Every file is checked against its checksum before it is put in place. Local files that differ are kept unless you add `--overwrite`.
```bash
fylo folders                              # List folders and their IDs
fylo restore ./restored --name app-builds # One folder
fylo restore ./restored --all             # The whole vault, one subdirectory per folder
fylo download <file-id>                   # A single file
```

### 6. Checking the Vault
```bash
fylo doctor          # Check that Telegram still holds every file, by message and size
fylo doctor --deep   # Download every file and compare checksums
fylo doctor --fix    # Repair damaged files from intact copies, and unpack old .gz copies
```
Run `fylo doctor --deep --fix` once after upgrading from a version before December 2026. Those versions could record duplicates wrongly, and let Telegram re-encode `.png` and `.jpg` files.

Images that were re-encoded cannot be recovered from Telegram. If you still have the originals, `fylo sync <dir> --name <folder> --verify` uploads them again.

### 7. Backing Up the Index
The database is the only record of which Telegram messages hold which files. Save a copy regularly, somewhere other than the server:
```bash
fylo index export fylo-index.json
fylo index import fylo-index.json   # Rebuild a lost database, then run: fylo doctor
```
The index lists every file name, so keep it private. It contains no file contents and no share links. It works only with the Telegram account that stored the files.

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