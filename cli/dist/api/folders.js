import { api } from "./api-client.js";
const missing = (folder) => new Error(`There is no folder "${folder}". Run "fylo folders" to list them`);
/** Finds a folder by name, or returns null. Refuses to guess when several share the name. */
export async function findFolderByName(name) {
    const matches = (await api.listFolders()).filter((folder) => folder.name.toLowerCase() === name.trim().toLowerCase());
    if (matches.length > 1) {
        throw new Error(`Several folders are named "${name}". Use the ID of one of them instead: ${matches.map((folder) => folder.id).join(", ")}`);
    }
    return matches[0] ?? null;
}
async function findFolderById(id) {
    return (await api.listFolders()).find((folder) => folder.id === id);
}
export async function findFolder(nameOrId) {
    const folder = await findFolderById(nameOrId) ?? await findFolderByName(nameOrId);
    if (!folder)
        throw missing(nameOrId);
    return folder;
}
/** Finds the folder chosen with --folder or --name. Without either there is none. */
export async function findChosenFolder(options) {
    const chosen = options.folder ?? options.name;
    if (!chosen)
        return undefined;
    const folder = options.folder ? await findFolderById(options.folder) : await findFolderByName(chosen);
    if (!folder)
        throw missing(chosen);
    return folder;
}
