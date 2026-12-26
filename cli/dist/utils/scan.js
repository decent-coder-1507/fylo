import fs from "fs";
import ignore from "ignore";
import path from "path";
/** Secrets, and things that can be made again. A .fyloignore file can bring any of them back with "!", such as "!.env.example". */
const ALWAYS_EXCLUDED = [".git", "node_modules", ".env", ".env.*", "*.fylo-partial"];
const IGNORE_FILE = ".fyloignore";
/** Lists the files in a folder. A path that can't be read is reported and does not stop the rest. */
export function scanFolder(root, options) {
    const ignoreFile = path.join(root, IGNORE_FILE);
    const rules = ignore()
        .add(ALWAYS_EXCLUDED)
        .add(fs.existsSync(ignoreFile) ? fs.readFileSync(ignoreFile, "utf8") : "")
        .add(options.exclude);
    const scan = {
        files: [], excluded: [], skipped: [], failed: [],
        isExcluded: (name) => ignore.isPathValid(name) && rules.ignores(name),
    };
    function visit(filePath) {
        const name = path.relative(root, filePath).split(path.sep).join("/");
        try {
            // Not stat, which follows links: they can lead outside the folder, in circles or nowhere
            const stat = fs.lstatSync(filePath);
            if (scan.isExcluded(stat.isDirectory() ? `${name}/` : name))
                scan.excluded.push(stat.isDirectory() ? `${name}/` : name);
            else if (stat.isDirectory())
                options.recursive && visitFolder(filePath);
            else if (stat.isFile())
                scan.files.push({ name, path: filePath, size: stat.size });
            else
                scan.skipped.push(name);
        }
        catch (error) {
            scan.failed.push({ file: name, error: error.message });
        }
    }
    function visitFolder(dir) {
        for (const entry of fs.readdirSync(dir))
            visit(path.join(dir, entry));
    }
    visitFolder(root);
    return scan;
}
