import { Command } from "commander";
import path from "path";
import { api, Restored, Trash } from "../api/api-client.js";
import { formatBytes, formatTime, printTable } from "../utils/format.js";
import { logger } from "../utils/logger.js";
import { confirm } from "../utils/prompt.js";

function printTrash({ days, folders, files }: Trash) {
    if (!folders.length && !files.length) return console.log("The trash is empty.");
    printTable(["ID", "SIZE", "DELETED", "NAME"], [
        ...folders.map((folder) => [folder.id, formatBytes(folder.bytes), formatTime(folder.deletedAt), `${folder.name}/ (${folder.fileCount} files)`]),
        ...files.map((file) => [file.id, formatBytes(file.size), formatTime(file.deletedAt), path.posix.join(file.folder?.name ?? "", file.path)]),
    ]);
    console.log(`Each is deleted for good ${days} days after it went into the trash.`);
}

export function registerTrashCommands(program: Command): void {
    const trash = program
        .command("trash")
        .description("List what was deleted and can still be restored")
        .action(async () => logger.output(await api.listTrash(), printTrash));

    trash
        .command("restore <id...>")
        .description("Take files and folders out of the trash. \"fylo trash\" shows their IDs")
        .action(async (chosen: string[]) => {
            const ids = [...new Set(chosen)];
            const listed = await api.listTrash();
            const folders = ids.filter((id) => listed.folders.some((folder) => folder.id === id));
            const files = ids.filter((id) => listed.files.some((file) => file.id === id));
            const unknown = ids.filter((id) => !folders.includes(id) && !files.includes(id));
            if (unknown.length) throw new Error(`Nothing was restored. Not in the trash: ${unknown.join(", ")}`);

            const restored = await api.restoreFromTrash({ files, folders });
            const done = [...restored.folders, ...restored.files].map(({ id }) => id);
            const gone = ids.filter((id) => !done.includes(id));
            if (gone.length) process.exitCode = 1;
            logger.output({ ...restored, gone }, () => {
                const print = (kind: string, { name, oldName }: Restored) =>
                    console.log(`✔ Restored ${kind}${name}${oldName ? `, because there is another ${oldName} by now` : ""}`);
                for (const folder of restored.folders) print("the folder ", folder);
                for (const file of restored.files) print("", file);
                for (const id of gone) console.log(`Not restored, because it is no longer in the trash: ${id}`);
            });
        });

    trash
        .command("empty")
        .description("Delete everything in the trash for good")
        .option("--yes", "Delete without asking")
        .action(async (options: any) => {
            if (!options.yes) {
                const { folders, files } = await api.listTrash();
                if (!folders.length && !files.length) return logger.output({ deleted: 0, failed: 0 }, () => console.log("The trash is already empty."));
                if (!(await confirm(`Delete ${files.length} file(s) and ${folders.length} folder(s) for good? This can't be undone.`))) {
                    throw new Error("Nothing was deleted. Use --yes to delete without asking");
                }
            }
            logger.output(await api.emptyTrash(), ({ deleted, failed, reason }) => {
                console.log(`✔ Deleted ${deleted} for good`);
                if (failed) console.log(`${failed} could not be deleted and stay in the trash: ${reason}`);
            });
        });
}
