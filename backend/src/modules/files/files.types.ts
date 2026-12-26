export interface ListFilesQuery {
    page?: number;
    limit?: number;
    folderId?: string;
    /** Looks in the name, project, commit, branch and tags. */
    search?: string;
    projectName?: string;
    projectVersion?: string;
    commitHash?: string;
    branchName?: string;
    buildEnv?: string;
    /** Separated by commas. A file with any of them matches. */
    tags?: string;
    uploaderName?: string;
    uploaderEmail?: string;
    sortBy?: string;
    sortOrder?: string;
}
