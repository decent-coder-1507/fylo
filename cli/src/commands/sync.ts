import { Command } from "commander";
import fs from "fs";
import path from "path";
import { api, packedOriginal, RemoteFile } from "../api/api-client.js";
import { findFolderByName } from "../api/folders.js";
import { PART_SIZE, storeFile } from "../api/store-file.js";
import { addArtifactOptions, describeArtifact } from "../utils/artifact.js";
import { matchesChecksum } from "../utils/checksum.js";
import { formatBytes } from "../utils/format.js";
import { logger } from "../utils/logger.js";
import { wholeNumber } from "../utils/options.js";
import { confirm } from "../utils/prompt.js";
import { LocalFile, Scan, scanFolder } from "../utils/scan.js";

const CHECK_BATCH = 100;
const LISTED_NAMES = 10;

interface Upload extends LocalFile {
    reason: string;
    /** The stored copy that this upload takes the place of. */
    replaces?: string;
}

interface Result {
    folderId: string | null;
    folderName: string;
    dryRun: boolean;
    /** Files that are already stored. */
    skipped: number;
    uploaded: { file: string; size: number; id?: string; reason: string }[];
    deleted: { file: string; id: string }[];
    /** Files that are only in the vault and were left there. */
    obsolete: { file: string; id: string }[];
    /** Local paths left out by the rules, and links, which are never followed. */
    excluded: string[];
    links: string[];
    failed: { file: string; action: "read" | "upload" | "delete"; error: string }[];
}

const listed = (names: string[]) =>
    `${names.slice(0, LISTED_NAMES).join(", ")}${names.length > LISTED_NAMES ? ` and ${names.length - LISTED_NAMES} more` : ""}`;

/** Runs a few tasks at a time. The workers take turns taking items from one iterator. */
async function inParallel<T>(items: T[], workers: number, task: (item: T) => Promise<void>): Promise<void> {
    const queue = items.values();
    await Promise.all(Array.from({ length: workers }, async () => {
        for (const item of queue) await task(item);
    }));
}

async function openFolder(options: { folder?: string; name?: string; dryRun?: boolean }, localDir: string) {
    if (options.folder) return api.getFolder(options.folder);
    const name = options.name ?? path.basename(localDir);
    const existing = await findFolderByName(name);
    if (existing) return api.getFolder(existing.id);
    if (options.dryRun) return { id: null, name, files: [] };
    const created = await api.createFolder(name);
    logger.info(`Created the folder "${created.name}"`);
    return api.getFolder(created.id);
}

/** All stored copies of each file, newest first. A copy that an older version stored as .gz counts as the file it holds. */
function groupVersions(files: RemoteFile[]): Map<string, RemoteFile[]> {
    const versions = new Map<string, RemoteFile[]>();
    for (const file of [...files].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
        const name = packedOriginal(file)?.name ?? file.name;
        versions.set(name, [...versions.get(name) ?? [], file]);
    }
    return versions;
}

/** Decides which local files to upload, by comparing sizes and checksums. */
async function compare(scan: Scan, versions: Map<string, RemoteFile[]>, verify: boolean) {
    const uploads: Upload[] = [];
    const unchanged = new Map<string, LocalFile>();
    const failed: Result["failed"] = [];

    for (const file of scan.files) {
        const newest = versions.get(file.name)?.[0];
        if (!newest) {
            uploads.push({ ...file, reason: "New" });
            continue;
        }
        const { size, checksum } = packedOriginal(newest) ?? newest;
        try {
            if (size !== file.size) {
                uploads.push({ ...file, reason: `Size changed from ${formatBytes(size)}`, replaces: newest.id });
            } else if (!checksum || !(await matchesChecksum(file.path, checksum))) {
                uploads.push({ ...file, reason: "Content changed", replaces: newest.id });
            } else {
                unchanged.set(newest.id, file);
            }
        } catch (error: any) {
            failed.push({ file: file.name, action: "read", error: error.message });
        }
    }

    if (verify) {
        logger.info(`Checking ${unchanged.size} stored file(s)...`);
        const ids = [...unchanged.keys()];
        for (let i = 0; i < ids.length; i += CHECK_BATCH) {
            for (const check of await api.checkFiles(ids.slice(i, i + CHECK_BATCH))) {
                if (check.status !== "damaged" && check.status !== "missing") continue;
                uploads.push({ ...unchanged.get(check.id)!, reason: `The stored copy is ${check.status}: ${check.detail}`, replaces: check.id });
                unchanged.delete(check.id);
            }
        }
    }
    return { uploads, unchanged: unchanged.size, failed };
}

/** Stored files that are gone locally. Files the scan knows nothing about are not among them. */
function findObsolete(scan: Scan, versions: Map<string, RemoteFile[]>, recursive: boolean): Result["obsolete"] {
    const local = new Set(scan.files.map((file) => file.name));
    const unseen = [...scan.skipped, ...scan.failed.map((failure) => failure.file)];
    return [...versions]
        .filter(([name]) => !local.has(name) && !scan.isExcluded(name) && (recursive || !name.includes("/")))
        .filter(([name]) => !unseen.some((path) => name === path || name.startsWith(`${path}/`)))
        .flatMap(([file, copies]) => copies.map(({ id }) => ({ file, id })));
}

/** Uploads a file and then removes the copy it replaces. Failures are recorded, so the other files still go on. */
async function replaceFile(upload: Upload, folderId: string, options: any, artifactMetadata: any, result: Result) {
    try {
        const { id } = await storeFile(upload.path, { name: upload.name, folderId, artifactMetadata });
        result.uploaded.push({ file: upload.name, size: upload.size, id, reason: upload.reason });
        logger.info(`✔ ${upload.name} (${formatBytes(upload.size)})`);
    } catch (error: any) {
        result.failed.push({ file: upload.name, action: "upload", error: error.message });
        return logger.error(upload.name, error);
    }
    if (upload.replaces && !options.keepVersions) {
        await api.deleteFile(upload.replaces)
            .catch((error) => logger.warn(`${upload.name}: the copy it replaces could not be removed: ${error.message}`));
    }
}

/** Why nothing may be deleted. If a file is missing from the vault, an obsolete one may be its only copy. */
function reasonNotToDelete({ failed, links }: Result): string | null {
    if (failed.length) return "some files could not be stored";
    if (links.length) return `links were left out. If that is what you want, exclude them, such as with --exclude "${links[0]}"`;
    return null;
}

/** Deletes files that are gone locally, if that was asked for and nothing speaks against it. */
async function deleteObsolete(obsolete: Result["obsolete"], options: any, result: Result) {
    if (!obsolete.length) return;
    result.obsolete = obsolete;
    const names = listed(obsolete.map(({ file }) => file));
    if (!options.delete) return logger.info(`${obsolete.length} file(s) are only in the vault. Add --delete to move them to the trash: ${names}`);

    const reason = reasonNotToDelete(result);
    if (reason) {
        process.exitCode = 1;
        return logger.error(`Nothing was deleted, because ${reason}`);
    }
    if (options.dryRun) {
        [result.deleted, result.obsolete] = [obsolete, []];
        return;
    }
    if (!options.yes && !(await confirm(`Move ${obsolete.length} file(s) that are gone locally to the trash? ${names}`))) {
        return logger.info("Nothing was deleted. Use --yes to delete without asking.");
    }

    result.obsolete = [];
    for (const { file, id } of obsolete) {
        try {
            await api.deleteFile(id);
            result.deleted.push({ file, id });
            logger.info(`✔ Moved ${file} to the trash`);
        } catch (error: any) {
            result.failed.push({ file, action: "delete", error: error.message });
            logger.error(`Could not delete ${file}`, error);
        }
    }
}

function printResult(result: Result) {
    const { uploaded, deleted, skipped, failed } = result;
    const done = `${uploaded.length} uploaded, ${deleted.length} deleted, ${skipped} unchanged`;
    if (result.dryRun) {
        for (const { file, reason } of uploaded) console.log(`Would upload ${file} (${reason})`);
        for (const { file } of deleted) console.log(`Would delete ${file}`);
        return console.log(`Dry run, so nothing was changed. This would be: ${done}.`);
    }
    if (!failed.length) return console.log(`✔ "${result.folderName}" is up to date: ${done}.`);
    console.log(`The sync is incomplete: ${done}, ${failed.length} failed:`);
    for (const { file, action, error } of failed) console.log(`  ${file} (${action}): ${error}`);
    console.log("Run the same command again to retry them.");
}

export function registerSyncCommands(program: Command): void {
    const sync = program
        .command("sync <localDir>")
        .description("Upload the new and changed files of a local folder")
        .option("-f, --folder <id>", "ID of the folder in the vault")
        .option("-n, --name <name>", "Name of the folder in the vault. It is created if needed. Defaults to the local folder's name")
        .option("-d, --delete", "Also move files to the trash that are gone locally. Needs --name or --folder")
        .option("--max-delete <count>", "Stop before changing anything if more files than this would be deleted", wholeNumber(0))
        .option("--yes", "Delete without asking")
        .option("--keep-versions", "Keep the earlier copy of every changed file")
        .option("-x, --exclude <pattern>", "Leave out matching files, as in .gitignore. Can be repeated", (pattern, all: string[]) => [...all, pattern], [])
        .option("--no-recursive", "Leave out subfolders")
        .option("--parallel <count>", "How many small files to send at once", wholeNumber(1, 16), 3)
        .option("--verify", "Also check that Telegram still holds the unchanged files, and upload damaged ones again")
        .option("--dry-run", "Show what would happen without changing anything");

    addArtifactOptions(sync).action(async (localDir: string, options: any) => {
        const root = path.resolve(localDir);
        if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`There is no folder ${root}`);
        if (options.delete && !options.name && !options.folder) {
            throw new Error("--delete needs --name or --folder, so it can't empty the folder of another project by mistake");
        }

        const scan = scanFolder(root, options);
        if (options.delete && !scan.files.length) {
            throw new Error(`There are no files to upload in ${root}, so --delete would empty the folder in the vault. Nothing was changed`);
        }

        const folder = await openFolder(options, root);
        logger.info(`Comparing ${scan.files.length} local file(s) with "${folder.name}"...`);
        if (scan.excluded.length) logger.info(`Left out by the rules: ${scan.excluded.length} (${listed(scan.excluded)})`);
        if (scan.skipped.length) logger.warn(`Links and special files are not uploaded: ${listed(scan.skipped)}`);

        const versions = groupVersions(folder.files);
        const storedAnyway = [...versions.keys()].filter(scan.isExcluded);
        if (storedAnyway.length) logger.warn(`The rules leave these out, but they are already in the vault. To remove them, use "fylo rm": ${listed(storedAnyway)}`);
        const { uploads, unchanged, failed } = await compare(scan, versions, options.verify);
        const obsolete = findObsolete(scan, versions, options.recursive);
        if (options.delete && obsolete.length > (options.maxDelete ?? Infinity)) {
            throw new Error(`${obsolete.length} file(s) would be deleted, more than --max-delete ${options.maxDelete}. Nothing was changed: ${listed(obsolete.map(({ file }) => file))}`);
        }

        const result: Result = {
            folderId: folder.id, folderName: folder.name, dryRun: Boolean(options.dryRun), skipped: unchanged,
            uploaded: [], deleted: [], obsolete: [], excluded: scan.excluded, links: scan.skipped,
            failed: [...scan.failed.map((failure) => ({ ...failure, action: "read" as const })), ...failed],
        };
        for (const { file, error } of result.failed) logger.error(`${file}: ${error}`);

        if (options.dryRun) {
            result.uploaded = uploads.map(({ name, size, reason }) => ({ file: name, size, reason }));
        } else {
            const artifactMetadata = describeArtifact(root, options);
            const store = (upload: Upload) => replaceFile(upload, folder.id!, options, artifactMetadata, result);
            await inParallel(uploads.filter(({ size }) => size <= PART_SIZE), options.parallel, store);
            for (const large of uploads.filter(({ size }) => size > PART_SIZE)) await store(large);
        }
        await deleteObsolete(obsolete, options, result);

        if (result.failed.length) process.exitCode = 1;
        logger.output(result, printResult);
    });
}
