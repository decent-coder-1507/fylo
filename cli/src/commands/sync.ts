import { Command } from "commander";
import { api, packedOriginal } from "../api/api-client.js";
import fs from "fs";
import path from "path";
import readline from "readline";
import { generateBlake3 } from "../utils/checksum.js";
import { logger } from "../utils/logger.js";
import { findFolderByName } from "./restore.js";
import {
    formatBytes,
    getGitCommit,
    getGitBranch,
    getGitUser,
    getPackageMetadata,
    runUploadForFile
} from "./upload.js";

// Helper to recursively walk a directory
function walkDir(dir: string, recursive: boolean): string[] {
    let files: string[] = [];
    const list = fs.readdirSync(dir);
    for (const item of list) {
        const fullPath = path.join(dir, item);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
            if (recursive) {
                files = files.concat(walkDir(fullPath, recursive));
            }
        } else {
            files.push(fullPath);
        }
    }
    return files;
}

// Simple prompt helper for confirmation
async function confirmAction(query: string): Promise<boolean> {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });
    return new Promise((resolve) => {
        // Without a terminal there is no answer, so treat a closed input as "no"
        rl.on("close", () => resolve(false));
        rl.question(query, (answer) => {
            const normalized = answer.trim().toLowerCase();
            resolve(normalized === "y" || normalized === "yes");
            rl.close();
        });
    });
}

export function registerSyncCommands(program: Command): void {
    program
        .command("sync <localDir>")
        .description("Synchronize a local directory with a remote Folder in TeleStore")
        .option("-f, --folder <id>", "Database Folder ID to sync with")
        .option("-n, --name <name>", "Folder name to sync with. Will find or create folder")
        .option("-d, --delete", "Delete remote files that do not exist locally")
        .option("--no-recursive", "Do not recurse into subdirectories")
        .option("--dry-run", "Show what files would be synced, skipped, or deleted without executing")
        .option("--verify", "Also check that Telegram still holds unchanged files, and upload damaged ones again")
        .option("--yes", "Automatically confirm remote file deletions")
        // Developer Artifact Options for Uploads
        .option("--project <name>", "Developer project name")
        .option("--version <semver>", "Release or build version")
        .option("--commit <hash>", "Git commit SHA hash reference")
        .option("--branch <name>", "Git branch name")
        .option("--env <environment>", "Build environment (e.g. production, staging, local)")
        .option("--tags <tags>", "Comma-separated list of build tags")
        .option("--uploader-name <name>", "Uploader name")
        .option("--uploader-email <email>", "Uploader email contact")
        .action(async (localDir: string, options: any) => {
            const resolvedLocalDir = path.resolve(localDir);
            if (!fs.existsSync(resolvedLocalDir) || !fs.statSync(resolvedLocalDir).isDirectory()) {
                logger.fatal(`Local path is not a valid directory: ${localDir}`);
            }

            try {
                // 1. Resolve remote Folder
                let folder: any = null;
                let folderId: string;

                if (options.folder) {
                    logger.info(`Fetching folder by ID: ${options.folder}...`);
                    folder = await api.getFolder(options.folder);
                    folderId = folder.id;
                } else {
                    // Try to resolve folder name
                    const folderName = options.name || path.basename(resolvedLocalDir);
                    logger.info(`Resolving folder name: "${folderName}"...`);
                    const existingFolder = await findFolderByName(folderName);

                    if (existingFolder) {
                        logger.info(`Found existing folder: "${existingFolder.name}" (ID: ${existingFolder.id})`);
                        folder = await api.getFolder(existingFolder.id);
                        folderId = folder.id;
                    } else {
                        if (options.dryRun) {
                            logger.info(`[Dry-Run] Would create new folder named: "${folderName}"`);
                            folder = { name: folderName, files: [] };
                            folderId = "dry-run-folder-id";
                        } else {
                            logger.info(`Creating new folder: "${folderName}"...`);
                            const newFolder = await api.createFolder(folderName);
                            logger.info(`✔ Created folder: "${newFolder.name}" (ID: ${newFolder.id})`);
                            folder = await api.getFolder(newFolder.id);
                            folderId = folder.id;
                        }
                    }
                }

                logger.info(`\nSynchronizing local directory: ${resolvedLocalDir}`);
                logger.info(`Target Remote Folder:        "${folder.name}" (${folderId})\n`);

                // 2. Scan local files
                const isRecursive = options.recursive !== false;
                const localFilePaths = walkDir(resolvedLocalDir, isRecursive);
                logger.info(`Scanned ${localFilePaths.length} local file(s).`);

                // 3. Build remote files index grouping by name
                const newestRemoteFilesMap = new Map<string, any>();
                const allRemoteFilesGrouped = new Map<string, any[]>();
                
                for (const f of folder.files || []) {
                    if (!allRemoteFilesGrouped.has(f.name)) {
                        allRemoteFilesGrouped.set(f.name, []);
                    }
                    allRemoteFilesGrouped.get(f.name)!.push(f);

                    if (!newestRemoteFilesMap.has(f.name)) {
                        newestRemoteFilesMap.set(f.name, f);
                    } else {
                        const existing = newestRemoteFilesMap.get(f.name);
                        if (new Date(f.createdAt) > new Date(existing.createdAt)) {
                            newestRemoteFilesMap.set(f.name, f);
                        }
                    }
                }

                // 4. Populate developer metadata (for new/changed file uploads)
                const firstFilePath = localFilePaths[0] || resolvedLocalDir;
                const pkgInfo = getPackageMetadata(firstFilePath);
                const gitUser = getGitUser();
                const autoCommit = getGitCommit();
                const autoBranch = getGitBranch();
                let autoEnv = "local";
                if (process.env.GITHUB_ACTIONS) autoEnv = "github-ci";
                else if (process.env.CI) autoEnv = "ci";
                else if (process.env.NODE_ENV) autoEnv = process.env.NODE_ENV;

                const artifactMetadata = {
                    projectName: options.project || process.env.FYLO_PROJECT || pkgInfo.name || undefined,
                    projectVersion: options.version || process.env.FYLO_VERSION || pkgInfo.version || undefined,
                    commitHash: options.commit || process.env.FYLO_COMMIT || autoCommit || undefined,
                    branchName: options.branch || process.env.FYLO_BRANCH || autoBranch || undefined,
                    buildEnv: options.env || process.env.FYLO_ENV || autoEnv,
                    tags: (options.tags || process.env.FYLO_TAGS || "").split(",").map((t: string) => t.trim()).filter(Boolean),
                    uploaderName: options.uploaderName || process.env.FYLO_UPLOADER_NAME || gitUser.name || undefined,
                    uploaderEmail: options.uploaderEmail || process.env.FYLO_UPLOADER_EMAIL || gitUser.email || undefined,
                };

                // 5. Differential comparison
                const uploadsQueue: { filePath: string; relativePath: string; reason: string; size: number; oldFileIds: string[] }[] = [];
                const matchedRemoteNames = new Set<string>();
                const unchanged = new Map<string, (typeof uploadsQueue)[number]>();

                logger.info("Comparing file checksums and sizes...");
                for (const filePath of localFilePaths) {
                    const relativePath = path.relative(resolvedLocalDir, filePath).replace(/\\/g, "/");
                    const localSize = fs.statSync(filePath).size;

                    let remoteFile = newestRemoteFilesMap.get(relativePath);
                    let remoteNameMatch = relativePath;
                    
                    if (!remoteFile) {
                        // Older versions stored text files as .gz. Any other .gz is a file of its own.
                        const packed = newestRemoteFilesMap.get(relativePath + ".gz");
                        if (packed && packedOriginal(packed)?.name === relativePath) {
                            remoteFile = packed;
                            remoteNameMatch = packed.name;
                        }
                    }

                    if (!remoteFile) {
                        uploadsQueue.push({
                            filePath,
                            relativePath,
                            reason: "File does not exist remotely",
                            size: localSize,
                            oldFileIds: []
                        });
                    } else {
                        matchedRemoteNames.add(remoteNameMatch);

                        const oldFileIds = (allRemoteFilesGrouped.get(remoteNameMatch) || []).map((r: any) => r.id);
                        const localChecksum = await generateBlake3(filePath);
                        const remoteChecksum = remoteFile.uploadSession?.plan?.originalMetadata?.checksum || remoteFile.checksum;

                        const sizeMatches = remoteFile.uploadSession?.plan?.originalMetadata?.size === localSize || remoteFile.size === localSize;
                        const checksumMatches = remoteChecksum === localChecksum;

                        if (!sizeMatches || !checksumMatches) {
                            let reason = "File changed";
                            if (!sizeMatches && !checksumMatches) {
                                reason = `Size and checksum changed (Local: ${formatBytes(localSize)} / Hash: ${localChecksum.slice(0, 8)}, Remote: ${formatBytes(remoteFile.size)} / Hash: ${remoteChecksum ? remoteChecksum.slice(0, 8) : "none"})`;
                            } else if (!sizeMatches) {
                                reason = `Size changed (Local: ${formatBytes(localSize)}, Remote: ${formatBytes(remoteFile.size)})`;
                            } else {
                                reason = `Checksum changed (Local: ${localChecksum.slice(0, 8)}, Remote: ${remoteChecksum ? remoteChecksum.slice(0, 8) : "none"})`;
                            }
                            
                            uploadsQueue.push({
                                filePath,
                                relativePath,
                                reason,
                                size: localSize,
                                oldFileIds
                            });
                        } else {
                            unchanged.set(remoteFile.id, {
                                filePath, relativePath, reason: "The stored copy is damaged", size: localSize, oldFileIds
                            });
                        }
                    }
                }

                if (options.verify) {
                    logger.info(`Verifying ${unchanged.size} stored file(s)...`);
                    const ids = [...unchanged.keys()];
                    for (let i = 0; i < ids.length; i += 100) {
                        for (const check of await api.checkFiles(ids.slice(i, i + 100))) {
                            if (check.status !== "damaged" && check.status !== "missing") continue;
                            uploadsQueue.push({ ...unchanged.get(check.id)!, reason: `The stored copy is ${check.status}: ${check.detail}` });
                            unchanged.delete(check.id);
                        }
                    }
                }
                const skipCount = unchanged.size;

                // 6. Detect deleted artifacts
                const deleteQueue: { fileId: string; remoteName: string }[] = [];
                for (const [remoteName, remoteFiles] of allRemoteFilesGrouped.entries()) {
                    // Without recursion, subfolders were not looked at, so nothing is known about their files
                    if (!isRecursive && remoteName.includes("/")) continue;
                    if (!matchedRemoteNames.has(remoteName)) {
                        for (const rFile of remoteFiles) {
                            deleteQueue.push({
                                fileId: rFile.id,
                                remoteName
                            });
                        }
                    }
                }

                // 7. Report Status
                logger.info("\nSynchronization Status Report:");
                logger.info(`- Skips (unchanged files): ${skipCount}`);
                logger.info(`- Uploads pending:         ${uploadsQueue.length}`);
                logger.info(`- Deletions pending:       ${deleteQueue.length}\n`);

                const result = {
                    folderId,
                    folderName: folder.name,
                    dryRun: !!options.dryRun,
                    skipped: skipCount,
                    uploaded: [] as { file: string; size: number; id?: string; reason: string }[],
                    deleted: [] as { file: string; id: string }[],
                    // Files that are only in the vault and were left there
                    obsolete: [] as { file: string; id: string }[],
                    failed: [] as { file: string; action: "upload" | "delete"; error: string }[],
                };

                if (uploadsQueue.length === 0 && deleteQueue.length === 0) {
                    logger.output(result, (res) => {
                        console.log("✔ Directory is already fully synchronized. No changes required.");
                    });
                    return;
                }

                if (options.dryRun) {
                    if (uploadsQueue.length > 0) {
                        logger.info("Pending Uploads (Dry-Run):");
                        for (const u of uploadsQueue) {
                            logger.info(`  [+] ${u.relativePath} (${formatBytes(u.size)}) - Reason: ${u.reason}`);
                            result.uploaded.push({ file: u.relativePath, size: u.size, reason: u.reason });
                        }
                        logger.info("");
                    }
                    if (deleteQueue.length > 0) {
                        logger.info("Pending Deletions (Dry-Run):");
                        for (const d of deleteQueue) {
                            logger.info(`  [-] ${d.remoteName} (ID: ${d.fileId})`);
                            result.deleted.push({ file: d.remoteName, id: d.fileId });
                        }
                        logger.info("");
                    }
                    logger.output(result, (res) => {
                        console.log("[Dry-Run] Synchronization completed. No files were modified.");
                    });
                    return;
                }

                // Execute uploads
                if (uploadsQueue.length > 0) {
                    logger.info("Executing uploads...");
                    for (const u of uploadsQueue) {
                        logger.info(`\nSyncing: ${u.relativePath} (${formatBytes(u.size)})`);
                        try {
                            const res = await runUploadForFile(u.filePath, folderId, artifactMetadata, {
                                customFileName: u.relativePath
                            });
                            logger.info(`✔ Synced successfully. File ID: ${res.id}`);
                            result.uploaded.push({ file: u.relativePath, size: u.size, id: res.id, reason: u.reason });

                            // Cleanup older versions
                            if (u.oldFileIds.length > 0) {
                                logger.info(`    Cleaning up ${u.oldFileIds.length} older version(s) of this file...`);
                                for (const oldId of u.oldFileIds) {
                                    try {
                                        await api.deleteFile(oldId);
                                    } catch (cleanupErr: any) {
                                        logger.warn(`    ⚠️ Failed to cleanup old file ID ${oldId}: ${cleanupErr.message}`);
                                    }
                                }
                            }
                        } catch (uploadErr: any) {
                            result.failed.push({ file: u.relativePath, action: "upload", error: uploadErr.message });
                            logger.error(`Failed to sync file "${u.relativePath}"`, uploadErr);
                        }
                    }
                }

                // Execute deletions if appropriate
                if (deleteQueue.length > 0) {
                    if (!options.delete) {
                        logger.info(`\n⚠️ Note: ${deleteQueue.length} obsolete remote file(s) detected, but --delete flag was not specified. Skipping deletions.`);
                        result.obsolete = deleteQueue.map((d) => ({ file: d.remoteName, id: d.fileId }));
                    } else {
                        let proceedDelete = options.yes;
                        if (!proceedDelete) {
                            const promptMsg = `\n❓ Are you sure you want to delete ${deleteQueue.length} file(s) from the remote folder? (y/n): `;
                            proceedDelete = await confirmAction(promptMsg);
                        }

                        if (!proceedDelete) {
                            logger.info("Deletions were not confirmed, so nothing was deleted. Use --yes to delete without asking.");
                            result.obsolete = deleteQueue.map((d) => ({ file: d.remoteName, id: d.fileId }));
                        } else {
                            logger.info("Executing deletions...");
                            for (const d of deleteQueue) {
                                logger.info(`  [-] Deleting remote: ${d.remoteName} (ID: ${d.fileId})...`);
                                try {
                                    await api.deleteFile(d.fileId);
                                    logger.info(`  ✔ Deleted.`);
                                    result.deleted.push({ file: d.remoteName, id: d.fileId });
                                } catch (delErr: any) {
                                    result.failed.push({ file: d.remoteName, action: "delete", error: delErr.message });
                                    logger.error(`Failed to delete remote file "${d.remoteName}"`, delErr);
                                }
                            }
                        }
                    }
                }

                if (result.failed.length > 0) process.exitCode = 1;
                logger.output(result, (res) => {
                    if (res.failed.length === 0) {
                        console.log("\n✔ Synchronization completed successfully.");
                        return;
                    }
                    console.log(`\nSynchronization is incomplete. ${res.failed.length} file(s) failed:`);
                    for (const failure of res.failed) {
                        console.log(`  ${failure.file} (${failure.action}): ${failure.error}`);
                    }
                    console.log("Run the same command again to retry them.");
                });
            } catch (err: any) {
                logger.fatal("Synchronization failed", err);
            }
        });
}
