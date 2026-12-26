import { api, Folder } from "./api-client.js";

const missing = (folder: string) => new Error(`There is no folder "${folder}". Run "fylo folders" to list them`);

/** Finds a folder by name, or returns null. Refuses to guess when several share the name. */
export async function findFolderByName(name: string): Promise<Folder | null> {
    const matches = (await api.listFolders()).filter((folder) => folder.name.toLowerCase() === name.trim().toLowerCase());
    if (matches.length > 1) {
        throw new Error(`Several folders are named "${name}". Use the ID of one of them instead: ${matches.map((folder) => folder.id).join(", ")}`);
    }
    return matches[0] ?? null;
}

async function findFolderById(id: string): Promise<Folder | undefined> {
    return (await api.listFolders()).find((folder) => folder.id === id);
}

export async function findFolder(nameOrId: string): Promise<Folder> {
    const folder = await findFolderById(nameOrId) ?? await findFolderByName(nameOrId);
    if (!folder) throw missing(nameOrId);
    return folder;
}

/** Finds the folder chosen with --folder or --name. Without either there is none. */
export async function findChosenFolder(options: { folder?: string; name?: string }): Promise<Folder | undefined> {
    const chosen = options.folder ?? options.name;
    if (!chosen) return undefined;
    const folder = options.folder ? await findFolderById(options.folder) : await findFolderByName(chosen);
    if (!folder) throw missing(chosen);
    return folder;
}
