import { Command } from "commander";
import path from "path";
import { api, FileCheck } from "../api/api-client.js";
import { logger } from "../utils/logger.js";
import { findFolder } from "./restore.js";

const QUICK_BATCH = 100;

const label = (check: FileCheck) => path.posix.join(check.folder ?? "", check.name);

export function registerDoctorCommand(program: Command): void {
    program
        .command("doctor")
        .description("Check that Telegram still holds every file as recorded, and repair what can be repaired")
        .option("-f, --folder <id>", "Check only this folder")
        .option("-n, --name <name>", "Check only the folder with this name")
        .option("--deep", "Download every file and compare checksums. Slow, but finds all damage")
        .option("--fix", "Repair damaged files from intact copies, and unpack files older versions stored as .gz")
        .action(async (options: any) => {
            try {
                const folder = options.folder || options.name ? await findFolder(options) : null;
                const files = await api.listFiles(folder?.id);
                logger.info(`Checking ${files.length} file(s)${options.deep ? " by downloading each one" : ""}...`);

                const checks: FileCheck[] = [];
                // Files whose state is unknown because the check or the repair itself failed
                const errors: { file: string; error: string }[] = [];
                const fail = (name: string, error: any) => {
                    errors.push({ file: name, error: error.message });
                    logger.error(name, error);
                };
                const batchSize = options.deep ? 1 : QUICK_BATCH;
                for (let i = 0; i < files.length; i += batchSize) {
                    const batch = files.slice(i, i + batchSize);
                    try {
                        checks.push(...await api.checkFiles(batch.map((file) => file.id), Boolean(options.deep)));
                    } catch (error: any) {
                        for (const file of batch) fail(path.posix.join(file.folder?.name ?? "", file.name), error);
                    }
                    logger.info(`  ${Math.min(i + batchSize, files.length)}/${files.length}`);
                }

                const problems = checks.filter((check) => !["ok", "unverified"].includes(check.status));
                const repaired: FileCheck[] = [];
                const remaining: FileCheck[] = [];
                for (const problem of problems) {
                    if (!options.fix) {
                        remaining.push(problem);
                        continue;
                    }
                    logger.info(`Repairing ${label(problem)}...`);
                    try {
                        const result = await api.repairFile(problem.id);
                        (["ok", "unverified"].includes(result.status) ? repaired : remaining).push(result);
                    } catch (error: any) {
                        fail(label(problem), error);
                    }
                }

                const lost = remaining.filter((check) => check.status !== "compressed");
                const compressed = remaining.length - lost.length;
                if (lost.length > 0 || errors.length > 0) process.exitCode = 1;

                const result = {
                    checked: checks.length,
                    deep: Boolean(options.deep),
                    unverified: checks.filter((check) => check.status === "unverified").length,
                    repaired,
                    problems: remaining,
                    errors,
                };
                logger.output(result, (res) => {
                    for (const check of res.repaired) console.log(`✔ Repaired ${label(check)}`);
                    for (const check of res.problems) console.log(`${check.status.toUpperCase().padEnd(10)} ${label(check)}: ${check.detail}`);
                    console.log(`\nChecked ${res.checked} file(s): ${lost.length} damaged or missing, ${compressed} stored compressed, ${res.repaired.length} repaired.`);
                    if (res.errors.length) console.log(`${res.errors.length} file(s) could not be checked or repaired because of an error, so their state is unknown. Run this again.`);
                    if (res.unverified) console.log(`${res.unverified} file(s) have no checksum, so their content could not be verified.`);
                    if (!res.deep) console.log("This checked messages and sizes. Use --deep to compare the content of every file as well.");
                    if (res.problems.length && !options.fix) console.log("Run again with --fix to repair what can be repaired.");
                    if (lost.length && options.fix) {
                        console.log("No intact copy is left in the vault for these. If you still have them on disk, run:\n  fylo sync <dir> --name <folder> --verify");
                    }
                });
            } catch (err: any) {
                logger.fatal("Check failed", err);
            }
        });
}
