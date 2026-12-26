import { Command } from "commander";
import fs from "fs";
import path from "path";
import { api, Folder } from "../api/api-client.js";
import { findFolderByName } from "../api/folders.js";
import { storeFile } from "../api/store-file.js";
import { addArtifactOptions, describeArtifact } from "../utils/artifact.js";
import { formatBytes, formatTime, printTable } from "../utils/format.js";
import { logger } from "../utils/logger.js";

async function chooseFolder(options: { folder?: string; name?: string }): Promise<Folder | undefined> {
    if (options.folder) return api.getFolder(options.folder);
    if (options.name) return await findFolderByName(options.name) ?? api.createFolder(options.name);
    return undefined;
}

export function registerUploadCommands(program: Command): void {
    const upload = program
        .command("upload <file>")
        .description("Upload one file, with the project, version and commit it belongs to")
        .option("-f, --folder <id>", "ID of the folder in the vault")
        .option("-n, --name <name>", "Name of the folder in the vault. It is created if needed. Without a folder, files go to Saved Messages")
        .option("-s, --session <id>", "Continue this upload. Interrupted uploads of large files are also found without it");
    // Accepted because older scripts use it. Every upload needs a session now, so that it can be repeated safely.
    upload.addOption(upload.createOption("--no-session").hideHelp());

    addArtifactOptions(upload).action(async (file: string, options: any) => {
        const filePath = path.resolve(file);
        const stat = fs.statSync(filePath, { throwIfNoEntry: false });
        if (!stat) throw new Error(`There is no file ${filePath}`);
        if (stat.isDirectory()) throw new Error(`${filePath} is a folder. To upload a folder, use: fylo sync "${file}"`);

        const artifactMetadata = describeArtifact(path.dirname(filePath), options);
        const { projectName, projectVersion, branchName, commitHash, buildEnv } = artifactMetadata;
        logger.info(`Uploading ${path.basename(filePath)} (${formatBytes(stat.size)})`);
        logger.info(`Project ${projectName ?? "-"}, version ${projectVersion ?? "-"}, branch ${branchName ?? "-"}, commit ${commitHash?.slice(0, 7) ?? "-"}, ${buildEnv}`);

        const folder = await chooseFolder(options);
        const sessionId = typeof options.session === "string" ? options.session : undefined;
        const stored = await storeFile(filePath, { folderId: folder?.id, sessionId, artifactMetadata });
        logger.output(stored, ({ id, name, size, checksum, deduplicated }) => {
            console.log(`✔ Stored ${name} (${formatBytes(size)})${deduplicated ? ". The vault already had the same content" : ""}`);
            console.log(`File ID:   ${id}`);
            console.log(`Checksum:  ${checksum}`);
        });
    });

    program
        .command("sessions")
        .description("List recent uploads, also those that were interrupted")
        .action(async () => {
            logger.output(await api.listSessions(), (sessions) => {
                if (!sessions.length) return console.log("There are no uploads yet.");
                printTable(["ID", "FILE", "SIZE", "STATUS", "STARTED"], sessions.map((session) =>
                    [session.id, session.fileName, formatBytes(session.size), session.status, formatTime(session.createdAt)]));
            });
        });

    program
        .command("session <id>")
        .description("Show the details of one upload")
        .action(async (id: string) => {
            logger.output(await api.getSession(id), (session) => console.log(JSON.stringify(session, null, 2)));
        });

    program
        .command("projects")
        .description("List your projects with their newest build")
        .action(async () => {
            logger.output(await api.getProjects(), (projects) => {
                if (!projects.length) return console.log("There are no projects yet.");
                printTable(["PROJECT", "BUILDS", "FILES", "NEWEST VERSION", "BRANCH", "ENVIRONMENT", "UPDATED"], projects.map((project) =>
                    [project.projectName, project.buildsCount, project.filesCount, project.latestVersion, project.latestBranch, project.latestEnv, formatTime(project.updatedAt)]));
            });
        });

    program
        .command("versions <projectName>")
        .description("List the files of every version of a project")
        .action(async (projectName: string) => {
            logger.output(await api.getProjectVersions(projectName), (files) => {
                if (!files.length) return console.log(`There are no files for the project "${projectName}".`);
                printTable(["ID", "VERSION", "BRANCH", "COMMIT", "ENVIRONMENT", "SIZE", "UPLOADED", "FILE"], files.map((file) =>
                    [file.id, file.projectVersion, file.branchName, file.commitHash?.slice(0, 7), file.buildEnv, formatBytes(file.size), formatTime(file.createdAt), file.name]));
            });
        });

    program
        .command("tags")
        .description("List all tags and how many files have them")
        .action(async () => {
            logger.output(await api.getArtifactTags(), (tags) => {
                if (!tags.length) return console.log("There are no tags yet.");
                printTable(["TAG", "FILES"], tags.map(({ name, count }) => [name, count]));
            });
        });
}
