import { Command } from "commander";
import { api } from "../api/api-client.js";
import { formatTime, printTable } from "../utils/format.js";
import { logger } from "../utils/logger.js";
import { wholeNumber } from "../utils/options.js";

export function registerShareCommands(program: Command): void {
    const share = program.command("share").description("Let anyone with a link download a file");

    share
        .command("create <fileId>")
        .description("Create a link. It works without the access token")
        .option("--hours <count>", "How long the link works. Defaults to 168, which is 7 days", wholeNumber(1))
        .option("--max-uses <count>", "How many downloads it allows. Defaults to no limit", wholeNumber(1))
        .action(async (fileId: string, options: any) => {
            const link = await api.createShareLink({ fileId, expiresInHours: options.hours, maxUses: options.maxUses });
            logger.output(link, ({ id, shareUrl, expiresAt, maxUses }) => {
                console.log(shareUrl);
                console.log(`Works until ${expiresAt ? formatTime(expiresAt) : "you turn it off"}${maxUses ? `, for ${maxUses} download(s)` : ""}. To turn it off: fylo share off ${id}`);
            });
        });

    share
        .command("list")
        .description("List the links, also those that no longer work")
        .option("--file <id>", "Only links to this file")
        .action(async (options: any) => {
            logger.output(await api.listShareLinks(options.file), (links) => {
                if (!links.length) return console.log("There are no links.");
                printTable(["ID", "FILE", "DOWNLOADS", "WORKS UNTIL", "LINK"], links.map((link) =>
                    [link.id, link.file?.name, link.maxUses ? `${link.useCount} of ${link.maxUses}` : link.useCount, link.expiresAt && formatTime(link.expiresAt), link.shareUrl]));
            });
        });

    share
        .command("off <linkId>")
        .description("Turn a link off. The file stays in the vault")
        .action(async (linkId: string) => {
            await api.deleteShareLink(linkId);
            logger.output({ id: linkId, off: true }, () => console.log("✔ The link no longer works."));
        });
}
