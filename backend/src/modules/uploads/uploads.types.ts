export interface ArtifactMetadata {
    projectName?: string;
    projectVersion?: string;
    commitHash?: string;
    branchName?: string;
    buildEnv?: string;
    tags?: string[];
    uploaderName?: string;
    uploaderEmail?: string;
}

/** One stored part of a large file. Clients send the parts whose status is "pending". */
export interface PlannedChunk {
    index: number;
    offset: number;
    size: number;
    status: "pending" | "completed";
    telegramMessageId?: number;
    /** SHA-256 of the part, as the client sent it. */
    checksum?: string;
}

/** Saved with an upload session, so an interrupted upload can go on where it stopped. */
export interface UploadPlan {
    chunks: PlannedChunk[];
    /** Set when the server itself read the file. Only then can its checksum be trusted for finding duplicates. */
    metadata?: { checksum: string };
}
