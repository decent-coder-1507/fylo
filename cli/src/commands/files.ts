import { Command } from "commander";
import path from "path";
import { api, RemoteFile } from "../api/api-client.js";
import { findChosenFolder, findFolder } from "../api/folders.js";
import { formatBytes, formatTime, printTable } from "../utils/format.js";
import { logger } from "../utils/logger.js";
import { wholeNumber } from "../utils/options.js";
import { confirm } from "../utils/prompt.js";

const label = (file: RemoteFile) => path.posix.join(file.folder?.name ?? "", file.name);

/** The details that help to choose a file. The server also sends summaries and storage details. */
const describe = ({ id, name, folder, folderId, size, checksum, createdAt, projectName, projectVersion, tags }: RemoteFile) =>
    ({ id, name, folder: folder?.name ?? null, folderId, size, checksum, createdAt, projectName, projectVersion, tags });

function printFiles(files: RemoteFile[]) {
    printTable(["ID", "SIZE", "UPLOADED", "FILE"], files.map((file) => [file.id, formatBytes(file.size), formatTime(file.createdAt), label(file)]));
}

export function registerFileCommands(program: Command): void {
    program
        .command("ls [folder]")
        .description("List files with their IDs, in the whole vault or in one folder (its name or ID)")
        .option("--project <name>", "Only files of this project")
        .option("--version <version>", "Only files of this version")
        .option("--tag <tag>", "Only files with this tag")
        .action(async (chosen: string | undefined, options: any) => {
            const folder = chosen ? await findFolder(chosen) : undefined;
            const files = await api.listFiles({ folderId: folder?.id, projectName: options.project, projectVersion: options.version, tags: options.tag });
            files.sort((a, b) => label(a).localeCompare(label(b)) || b.createdAt.localeCompare(a.createdAt));
            logger.output(files.map(describe), () => (files.length ? printFiles(files) : console.log("There are no files here.")));
        });

    program
        .command("search <query...>")
        .description("Find files by name, project, version or tag, and by meaning if AI is turned on")
        .option("-f, --folder <id>", "Search only in this folder")
        .option("-n, --name <name>", "Search only in the folder with this name")
        .option("--limit <count>", "How many files to show at most", wholeNumber(1, 100), 20)
        .action(async (query: string[], options: any) => {
            const folder = await findChosenFolder(options);
            const { files, mode } = await api.searchFiles(query.join(" "), options.limit, folder?.id);
            logger.output({ mode, files: files.map(describe) }, () => (files.length ? printFiles(files) : console.log("Nothing was found.")));
        });

    program
        .command("rm <fileId...>")
        .description("Move files to the trash. \"fylo ls\" shows their IDs")
        .option("--permanent", "Delete them for good instead, for example because they hold a secret")
        .option("--yes", "Delete without asking")
        .action(async (ids: string[], options: any) => {
            // Look up every file first, so a wrong ID stops this before anything is deleted
            const files: RemoteFile[] = [];
            for (const id of new Set(ids)) {
                files.push(await api.getFile(id).catch((error) => { throw new Error(`Nothing was deleted. ${id}: ${error.message}`); }));
            }
            if (!options.yes) {
                for (const file of files) logger.info(`  ${label(file)} (${formatBytes(file.size)}, ${formatTime(file.createdAt)})`);
                const question = options.permanent ? `Delete ${files.length} file(s) for good?` : `Move ${files.length} file(s) to the trash?`;
                if (!(await confirm(question))) throw new Error("Nothing was deleted. Use --yes to delete without asking");
            }

            const result = { deleted: [] as { id: string; file: string }[], failed: [] as { id: string; file: string; error: string }[] };
            for (const file of files) {
                try {
                    await api.deleteFile(file.id, { permanent: options.permanent });
                    result.deleted.push({ id: file.id, file: label(file) });
                } catch (error: any) {
                    result.failed.push({ id: file.id, file: label(file), error: error.message });
                    process.exitCode = 1;
                }
            }
            logger.output(result, ({ deleted, failed }) => {
                for (const { file } of deleted) console.log(options.permanent ? `✔ Deleted ${file} for good` : `✔ Moved ${file} to the trash`);
                for (const { file, error } of failed) console.log(`Could not delete ${file}: ${error}`);
            });
        });
}
