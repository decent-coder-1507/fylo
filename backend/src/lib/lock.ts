const queues = new Map<string, Promise<unknown>>();

/** Runs work with the same key one at a time, in order. One server process owns a vault, so this can live in memory. */
export async function withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = queues.get(key) ?? Promise.resolve();
    const run = previous.then(work, work);
    queues.set(key, run);
    try {
        return await run;
    } finally {
        if (queues.get(key) === run) queues.delete(key);
    }
}

/** Held while deciding which messages in a folder are shared, and while adding or removing its files. */
export const withFolderLock = <T>(folderId: string | null, work: () => Promise<T>) => withLock(`folder:${folderId ?? "saved"}`, work);

/** Held while a folder takes a name that others may be looking for. */
export const withFolderNameLock = <T>(name: string, work: () => Promise<T>) => withLock(`folder-name:${name.toLowerCase()}`, work);
