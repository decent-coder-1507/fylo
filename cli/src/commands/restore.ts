import { Command } from "commander";
import fs from "fs";
import path from "path";
import { pipeline } from "stream/promises";
import zlib from "zlib";
import { api, packedOriginal, RemoteFile } from "../api/api-client.js";
import { findChosenFolder } from "../api/folders.js";
import { matchesChecksum } from "../utils/checksum.js";
import { formatBytes, printTable } from "../utils/format.js";
import { logger } from "../utils/logger.js";

const NO_FOLDER = "No folder";

/** What a file should be on disk. It differs from the record if an older version stored it as .gz. */
interface Target {
    name: string;
    size: number | null;
    checksum?: string | null;
    packed: boolean;
}

async function targetOf(file: RemoteFile): Promise<Target> {
    if (file.name.endsWith(".gz")) {
        const original = packedOriginal(await api.getFile(file.id));
        if (original) return { name: original.name, size: original.size, checksum: original.checksum, packed: true };
    }
    return { name: file.name, size: file.size, checksum: file.checksum, packed: false };
}

/** Whether a file on disk is the wanted one. Falls back to the size if there is no checksum. */
async function isIntact(filePath: string, expected: { size: number | null; checksum?: string | null }): Promise<boolean> {
    if (expected.size !== null && fs.statSync(filePath).size !== expected.size) return false;
    return !expected.checksum || matchesChecksum(filePath, expected.checksum);
}

/** Names come from the server, so make sure they can't lead outside the chosen folder. */
export function resolveInside(root: string, name: string): string {
    const target = path.resolve(root, name);
    const relative = path.relative(root, target);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error("The name leads outside the target folder");
    }
    if (process.platform === "win32" && /[<>:"|?*\\]/.test(name)) {
        throw new Error("Windows does not allow this file name");
    }
    return target;
}

/** Downloads next to the destination and moves the file into place only once it is verified. */
async function save(file: RemoteFile, target: Target, destination: string): Promise<void> {
    const partial = `${destination}.fylo-partial`;
    const unpacked = `${destination}.unpacked.fylo-partial`;
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    try {
        await api.downloadFile(file.id, partial);
        if (!(await isIntact(partial, file))) {
            throw new Error(`The stored copy is damaged. Run "fylo doctor --deep" to check it`);
        }
        if (target.packed) {
            await pipeline(fs.createReadStream(partial), zlib.createGunzip(), fs.createWriteStream(unpacked));
            if (!(await isIntact(unpacked, target))) throw new Error("The unpacked file does not match the original");
        }
        fs.renameSync(target.packed ? unpacked : partial, destination);
    } finally {
        fs.rmSync(partial, { force: true });
        fs.rmSync(unpacked, { force: true });
    }
}

/**
 * Pairs every folder in the vault with a directory name that is valid and unique on any system.
 * Folders are taken in a fixed order, so two with the same name keep their directories in the next restore.
 */
function directoryNames(files: RemoteFile[]): Map<string | null, string> {
    const names = new Map<string | null, string>();
    const used = new Set<string>();
    const byFolder = [...files].sort((a, b) => (a.folderId ?? "").localeCompare(b.folderId ?? ""));
    for (const file of byFolder) {
        if (names.has(file.folderId)) continue;
        const clean = (file.folder?.name ?? NO_FOLDER).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "") || "_";
        const name = used.has(clean.toLowerCase()) ? `${clean} (${file.folderId ?? "none"})` : clean;
        used.add(name.toLowerCase());
        names.set(file.folderId, name);
    }
    return names;
}

interface Plan {
    file: RemoteFile;
    target: Target;
    destination: string;
    label: string;
}

const createdAt = (file: RemoteFile) => new Date(file.createdAt).getTime();
// These systems treat names that differ only in case as the same file
const ignoresCase = process.platform === "win32" || process.platform === "darwin";

/** Decides which file goes where before anything is written, so no file can replace another of this run. */
async function planRestore(root: string, files: RemoteFile[], directories: Map<string | null, string> | null) {
    const failed: { file: string; error: string }[] = [];
    const byDestination = new Map<string, Plan>();
    let older = 0;

    for (const file of files) {
        const directory = directories?.get(file.folderId) ?? "";
        try {
            const target = await targetOf(file);
            const destination = resolveInside(path.join(root, directory), target.name);
            const plan = { file, target, destination, label: path.posix.join(directory, target.name) };

            // Two stored names can lead to one path, such as notes.txt and an old notes.txt.gz. The newest wins.
            const current = byDestination.get(destination);
            if (current) older++;
            if (!current || createdAt(file) > createdAt(current.file)) byDestination.set(destination, plan);
        } catch (error: any) {
            failed.push({ file: path.posix.join(directory, file.name), error: error.message });
        }
    }

    const plans: Plan[] = [];
    const taken = new Set<string>();
    for (const plan of byDestination.values()) {
        const key = ignoresCase ? plan.destination.toLowerCase() : plan.destination;
        if (taken.has(key)) {
            failed.push({ file: plan.label, error: "Another file has the same name apart from upper and lower case, and this system can't keep both" });
        } else {
            taken.add(key);
            plans.push(plan);
        }
    }
    return { plans, failed, older };
}

export function registerRestoreCommands(program: Command): void {
    program
        .command("folders")
        .description("List the folders in your vault")
        .action(async () => {
            logger.output(await api.listFolders(), (folders) => {
                if (!folders.length) return console.log("There are no folders yet.");
                printTable(["ID", "FILES", "FOLDER"], folders.map((folder) => [folder.id, folder._count?.files ?? 0, folder.name]));
            });
        });

    program
        .command("download <fileId>")
        .description("Download one file and verify it. \"fylo ls\" shows the IDs")
        .option("-o, --output <path>", "Where to save it: a file, or an existing folder. Defaults to its name in the current directory")
        .option("--overwrite", "Replace a local file that is different")
        .action(async (fileId: string, options: any) => {
            const file = await api.getFile(fileId);
            const target = await targetOf(file);
            const output = path.resolve(options.output ?? ".");
            const isFolder = fs.statSync(output, { throwIfNoEntry: false })?.isDirectory();
            const destination = isFolder ? resolveInside(output, path.posix.basename(target.name)) : output;
            if (fs.existsSync(destination) && !options.overwrite) {
                throw new Error(`${destination} already exists. Use --overwrite to replace it`);
            }
            logger.info(`Downloading ${target.name} (${formatBytes(file.size)})...`);
            await save(file, target, destination);
            logger.output({ id: file.id, path: destination, verified: Boolean(file.checksum) }, (saved) => {
                console.log(`✔ Saved ${saved.path}${saved.verified ? " and verified its checksum" : " (it has no checksum to verify)"}`);
            });
        });

    program
        .command("restore <localDir>")
        .description("Restore a folder, or the whole vault, to a local directory and verify every file")
        .option("-f, --folder <id>", "ID of the folder to restore")
        .option("-n, --name <name>", "Name of the folder to restore")
        .option("--all", "Restore every folder, each into its own subdirectory")
        .option("--overwrite", "Replace local files that are different")
        .option("--dry-run", "Show what would be restored without downloading")
        .action(async (localDir: string, options: any) => {
            const root = path.resolve(localDir);
            if ([options.folder, options.name, options.all].filter(Boolean).length !== 1) {
                throw new Error("Choose what to restore with one of --folder <id>, --name <name> or --all");
            }

            const folder = await findChosenFolder(options);
            const files = await api.listFiles({ folderId: folder?.id });
            const { plans, failed, older } = await planRestore(root, files, folder ? null : directoryNames(files));

            const result = {
                directory: root,
                dryRun: Boolean(options.dryRun),
                restored: [] as string[],
                unchanged: 0,
                kept: [] as string[],
                unverified: [] as string[],
                failed,
                olderVersionsSkipped: older,
            };

            for (const { file, error } of failed) logger.error(`${file}: ${error}`);
            logger.info(`Restoring ${plans.length} file(s) to ${root}`);
            for (const { file, target, destination, label } of plans) {
                try {
                    if (fs.existsSync(destination)) {
                        if (fs.statSync(destination).isDirectory()) throw new Error("A folder with this name is in the way");
                        if (await isIntact(destination, target)) {
                            result.unchanged++;
                            continue;
                        }
                        if (!options.overwrite) {
                            result.kept.push(label);
                            continue;
                        }
                    }

                    if (!options.dryRun) await save(file, target, destination);
                    if (!file.checksum) result.unverified.push(label);
                    result.restored.push(label);
                    logger.info(`  ${options.dryRun ? "Would restore" : "✔"} ${label} (${formatBytes(target.size)})`);
                } catch (error: any) {
                    result.failed.push({ file: label, error: error.message });
                    logger.error(label, error);
                }
            }

            const incomplete = result.failed.length > 0 || result.kept.length > 0;
            if (incomplete) process.exitCode = 1;
            logger.output(result, (res) => {
                console.log(`\n${res.dryRun ? "Would restore" : "Restored"}: ${res.restored.length}, already up to date: ${res.unchanged}, failed: ${res.failed.length}`);
                if (res.kept.length) console.log(`Kept ${res.kept.length} local file(s) that differ from the vault. Use --overwrite to replace them:\n  ${res.kept.join("\n  ")}`);
                if (res.unverified.length) console.log(`${res.unverified.length} file(s) have no checksum, so only their size was checked.`);
                if (res.olderVersionsSkipped) console.log(`${res.olderVersionsSkipped} older version(s) with the same name were left out.`);
                if (!incomplete && !res.dryRun) console.log("✔ Restore complete.");
            });
        });
}
