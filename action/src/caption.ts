/** Telegram counts the characters that are left after the formatting is removed. */
const CAPTION_LIMIT = 1024;

type Env = Record<string, string | undefined>;

export interface Build {
    title: string;
    text: string;
    links: { label: string; url: string }[];
}

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function shorten(text: string, limit: number): string {
    if (text.length <= limit) return text;
    // Not in the middle of an emoji
    return text.slice(0, Math.max(0, limit - 1)).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

/** What was built, from what GitHub tells every workflow. */
export function describeBuild(env: Env, event: any, message: string): Build {
    const repository = env.GITHUB_REPOSITORY ?? "";
    const repositoryUrl = `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repository}`;
    // Started by another workflow: GITHUB_SHA is then the newest commit of the default branch, not the one that was built
    const built = event?.workflow_run;
    // For a pull request GITHUB_SHA is a temporary merge commit that nobody can look up
    const commit: string = event?.pull_request?.head?.sha ?? built?.head_sha ?? env.GITHUB_SHA ?? "";
    const ref = event?.pull_request ? `#${event.pull_request.number}` : built?.head_branch ?? env.GITHUB_REF_NAME ?? "";

    const links = [];
    if (commit) links.push({ label: commit.slice(0, 7), url: `${repositoryUrl}/commit/${commit}` });
    if (env.GITHUB_RUN_ID) links.push({ label: "Build log", url: `${repositoryUrl}/actions/runs/${env.GITHUB_RUN_ID}` });

    const fallback: string = event?.release?.name || event?.pull_request?.title || (event?.head_commit ?? built?.head_commit)?.message || "";
    return {
        title: `${repository.split("/").at(-1)} ${ref}`.trim(),
        text: message || fallback.split("\n")[0].trim(),
        links,
    };
}

/** The first file carries the description of the build, and every file its own checksum. */
export function makeCaption(build: Build | null, sha256: string): string {
    const checksum = `SHA-256: <code>${sha256}</code>`;
    if (!build) return checksum;

    const title = shorten(build.title, 200);
    const fixed = title.length + build.links.map(({ label }) => label).join(" · ").length + `SHA-256: ${sha256}`.length + 6;
    return [
        `<b>${escape(title)}</b>`,
        escape(shorten(build.text, CAPTION_LIMIT - fixed)),
        build.links.map(({ label, url }) => `<a href="${escape(url)}">${escape(label)}</a>`).join(" · "),
        checksum,
    ].filter(Boolean).join("\n\n");
}
