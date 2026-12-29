import { Command } from "commander";
import fs from "fs";
import path from "path";
import { api, ImportResult } from "../api/api-client.js";
import { formatBytes, formatTime, printTable } from "../utils/format.js";
import { logger } from "../utils/logger.js";
import { wholeNumber } from "../utils/options.js";
import { askSecret } from "../utils/prompt.js";

function printImported({ added, skipped, missing }: ImportResult) {
    console.log(`✔ Added ${added.files} file(s) and ${added.folders} folder(s). ${skipped.files} file(s) were already there.`);
    if (missing) console.log(`${missing} of the added file(s) are no longer in Telegram, so they can't be opened. "fylo doctor" lists them.`);
    if (missing === null) console.log('Run "fylo doctor" to check them against Telegram.');
}

export function registerIndexCommands(program: Command): void {
    const index = program
        .command("index")
        .description("Save or reload the index, the record of which Telegram messages hold which files");

    index
        .command("export <file>")
        .description("Save the index to a file, so the vault can be rebuilt if the database is lost")
        .action(async (file: string) => {
            const destination = path.resolve(file);
            const content = await api.exportIndex();
            const { files, folders } = JSON.parse(content);
            // Write beside it first, so a failure can't ruin the previous copy
            fs.writeFileSync(`${destination}.fylo-partial`, content, { mode: 0o600 });
            fs.renameSync(`${destination}.fylo-partial`, destination);
            logger.output({ path: destination, folders: folders.length, files: files.length }, (res) => {
                console.log(`✔ Saved the index of ${res.files} file(s) in ${res.folders} folder(s) to ${res.path}`);
                console.log("It lists every file name, so keep it private, and keep it somewhere other than the server.");
            });
        });

    index
        .command("import <file>")
        .description("Rebuild a lost database from a saved index. Existing entries are never changed")
        .action(async (file: string) => {
            logger.output(await api.importIndex(fs.readFileSync(path.resolve(file), "utf8")), printImported);
        });

    index
        .command("backup")
        .description("Save a copy of the index in Telegram now. The server also does this by itself after changes")
        .action(async () => {
            const { newest } = await api.backUpIndex();
            logger.output(newest, ({ files, folders, size, encrypted }) => {
                console.log(`✔ Saved the index of ${files} file(s) in ${folders} folder(s) in your Saved Messages (${formatBytes(size)}, ${encrypted ? "encrypted" : "not encrypted"})`);
            });
        });

    index
        .command("backups")
        .description("List the copies of the index that are in Telegram")
        .action(async () => {
            logger.output(await api.listIndexBackups(), (backups) => {
                if (!backups.length) return console.log("There are no backups in this Telegram account.");
                printTable(["ID", "SAVED", "FILES", "SIZE", "ENCRYPTED", "MADE BY"], backups.map((backup) => [
                    backup.id, formatTime(backup.createdAt), backup.files, formatBytes(backup.size),
                    backup.encrypted ? "yes" : "no", backup.fromThisDatabase ? "this database" : "an earlier database",
                ]));
            });
        });

    index
        .command("restore")
        .description("Rebuild a lost database from a copy in Telegram. Existing entries are never changed")
        .option("--id <id>", "Which copy to use. Without it, the newest one of an earlier database. \"fylo index backups\" lists them", wholeNumber(1))
        .action(async (options: any) => {
            const backups = await api.listIndexBackups();
            // A new database may already have made a copy of the little that is in it
            const best = backups.find((backup) => !backup.fromThisDatabase) ?? backups[0];
            const backup = options.id ? backups.find(({ id }) => id === options.id) : best;
            if (!backup) throw new Error(options.id ? `There is no backup ${options.id}` : "There are no backups in this Telegram account");
            logger.info(`Restoring the copy of ${formatTime(backup.createdAt)} with ${backup.files} file(s)...`);

            const restored = await api.restoreIndexBackup(backup.id).catch(async (error) => {
                // The server has no password, or another one
                if (!["PASSWORD_NEEDED", "WRONG_PASSWORD"].includes(error.code)) throw error;
                const password = process.env.FYLO_BACKUP_PASSWORD || await askSecret("Password of this backup: ");
                return api.restoreIndexBackup(backup.id, password);
            });
            logger.output(restored, printImported);
        });
}
