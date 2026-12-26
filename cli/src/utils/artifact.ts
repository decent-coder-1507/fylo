import { execFileSync } from "child_process";
import { Command } from "commander";
import fs from "fs";
import path from "path";

/** Where an upload came from: the project, the version and the commit it was built from. */
export interface ArtifactMetadata {
    projectName?: string;
    projectVersion?: string;
    commitHash?: string;
    branchName?: string;
    buildEnv: string;
    tags: string[];
    uploaderName?: string;
    uploaderEmail?: string;
}

/** Asks Git about the repository that holds a folder. Without one there is no answer. */
function git(dir: string, ...args: string[]): string | undefined {
    try {
        return execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" }).trim() || undefined;
    } catch {
        return undefined;
    }
}

/** CI often checks out a commit without a branch. Git then answers "HEAD", but GitHub Actions knows the name. */
function currentBranch(dir: string): string | undefined {
    const branch = git(dir, "rev-parse", "--abbrev-ref", "HEAD");
    return branch === "HEAD" ? process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME : branch;
}

/** Name and version from the nearest package.json, looking a few folders up. */
function readPackage(dir: string): { name?: string; version?: string } {
    for (let level = 0, current = dir; level < 5; level++, current = path.dirname(current)) {
        try {
            const { name, version } = JSON.parse(fs.readFileSync(path.join(current, "package.json"), "utf8"));
            return { name, version };
        } catch { /* Not here, or not readable */ }
    }
    return { name: path.basename(process.cwd()) };
}

function detectEnvironment(): string {
    if (process.env.GITHUB_ACTIONS) return "github-ci";
    if (process.env.CI) return "ci";
    return process.env.NODE_ENV || "local";
}

export const addArtifactOptions = (command: Command) =>
    command
        .option("--project <name>", "Project name. Defaults to the one in package.json")
        .option("--version <version>", "Version of the build. Defaults to the one in package.json")
        .option("--commit <hash>", "Git commit. Detected if there is a repository")
        .option("--branch <name>", "Git branch. Detected if there is a repository")
        .option("--env <environment>", "Build environment, such as production or staging")
        .option("--tags <tags>", "Tags, separated by commas")
        .option("--uploader-name <name>", "Your name. Defaults to the one in Git")
        .option("--uploader-email <email>", "Your email address. Defaults to the one in Git");

/** Combines the options, the FYLO_ variables and what can be detected from the folder, in that order. */
export function describeArtifact(dir: string, options: Record<string, string | undefined>): ArtifactMetadata {
    const { env } = process;
    const detected = readPackage(dir);
    return {
        projectName: options.project || env.FYLO_PROJECT || detected.name,
        projectVersion: options.version || env.FYLO_VERSION || detected.version,
        commitHash: options.commit || env.FYLO_COMMIT || git(dir, "rev-parse", "HEAD"),
        branchName: options.branch || env.FYLO_BRANCH || currentBranch(dir),
        buildEnv: options.env || env.FYLO_ENV || detectEnvironment(),
        tags: (options.tags || env.FYLO_TAGS || "").split(",").map((tag) => tag.trim()).filter(Boolean),
        uploaderName: options.uploaderName || env.FYLO_UPLOADER_NAME || git(dir, "config", "user.name"),
        uploaderEmail: options.uploaderEmail || env.FYLO_UPLOADER_EMAIL || git(dir, "config", "user.email"),
    };
}
