import { Command } from "commander";
import fs from "fs";
import path from "path";
import { api } from "../api/api-client.js";
import { logger } from "../utils/logger.js";

export function registerIndexCommands(program: Command): void {
    const index = program
        .command("index")
        .description("Save or reload the index, the record of which Telegram messages hold which files");

    index
        .command("export <file>")
        .description("Save the index to a file, so the vault can be rebuilt if the database is lost")
        .action(async (file: string) => {
            try {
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
            } catch (err: any) {
                logger.fatal("Index export failed", err);
            }
        });

    index
        .command("import <file>")
        .description("Rebuild a lost database from a saved index. Existing entries are never changed")
        .action(async (file: string) => {
            try {
                const result = await api.importIndex(fs.readFileSync(path.resolve(file), "utf8"));
                logger.output(result, (res) => {
                    console.log(`✔ Added ${res.added.files} file(s) and ${res.added.folders} folder(s). ${res.skipped.files} file(s) were already there.`);
                    console.log('Run "fylo doctor" to check them against Telegram.');
                });
            } catch (err: any) {
                logger.fatal("Index import failed", err);
            }
        });
}
