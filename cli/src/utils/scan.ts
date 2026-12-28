import fs from "fs";
import ignore from "ignore";
import path from "path";

/** Secrets, and things that can be made again. A .fyloignore file can bring any of them back with "!", such as "!.env.example". */
const ALWAYS_EXCLUDED = [".git", "node_modules", ".env", ".env.*", "*.fylo-partial"];
const IGNORE_FILE = ".fyloignore";

export interface LocalFile {
    /** Its path inside the synced folder, with forward slashes. This is its name in the vault. */
    name: string;
    path: string;
    size: number;
}

export interface Scan {
    files: LocalFile[];
    /** Paths left out by the rules. A folder ends with a slash and counts once. */
    excluded: string[];
    /** Links, and things that are not files, such as sockets. */
    skipped: string[];
    failed: { file: string; error: string }[];
    /** Whether the rules leave out a file with this name. */
    isExcluded: (name: string) => boolean;
}

/** Lists the files in a folder. A path that can't be read is reported and does not stop the rest. */
export function scanFolder(root: string, options: { recursive: boolean; exclude: string[] }): Scan {
    const ignoreFile = path.join(root, IGNORE_FILE);
    const rules = ignore()
        .add(ALWAYS_EXCLUDED)
        .add(fs.existsSync(ignoreFile) ? fs.readFileSync(ignoreFile, "utf8") : "")
        .add(options.exclude);

    const scan: Scan = {
        files: [], excluded: [], skipped: [], failed: [],
        isExcluded: (name) => ignore.isPathValid(name) && rules.ignores(name),
    };

    function visit(filePath: string) {
        const name = path.relative(root, filePath).split(path.sep).join("/");
        try {
            // Not stat, which follows links: they can lead outside the folder, in circles or nowhere
            const stat = fs.lstatSync(filePath);
            if (scan.isExcluded(stat.isDirectory() ? `${name}/` : name)) scan.excluded.push(stat.isDirectory() ? `${name}/` : name);
            else if (stat.isDirectory()) options.recursive && visitFolder(filePath);
            else if (stat.isFile()) scan.files.push({ name, path: filePath, size: stat.size });
            else scan.skipped.push(name);
        } catch (error: any) {
            scan.failed.push({ file: name, error: error.message });
        }
    }
    function visitFolder(dir: string) {
        for (const entry of fs.readdirSync(dir)) visit(path.join(dir, entry));
    }

    visitFolder(root);
    return scan;
}
