import { api } from "@/app/lib/axios";
import { FileItem } from "@/types/file.types";

// The API returns one page at a time (20 by default), so collect every page.
export const getFiles = async (folderId?: string) => {
    const files: FileItem[] = [];
    let page = 1;
    let totalPages = 1;
    do {
        const { data } = await api.get("/files", { params: { folderId, page, limit: 200 } });
        files.push(...data.files);
        totalPages = data.pagination.totalPages;
    } while (page++ < totalPages);
    return files;
};

export const uploadFile = async (
    file: File,
    folderId: string
) => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("folderId", folderId);
    const res = await api.post(
        "/files/upload",
        formData,
        {
            headers: {
                "Content-Type": "multipart/form-data",
            },
        }
    );
    return res.data;
};

export const downloadFile = async (fileId: string) => {
    const res = await api.get(`/files/${fileId}/download`, {
        responseType: "blob",
    });
    return res.data;
};

export const createShareLink = async (
    fileId: string,
    expiresInHours?: number,
    maxUses?: number
) => {
    const res = await api.post("/share", {
        fileId,
        expiresInHours,
        maxUses,
    });
    return res.data;
};

export const searchFiles = async (
    query: string,
    mode: "semantic" | "keyword" | "hybrid" = "semantic",
    folderId?: string,
    limit?: number,
    minScore?: number
) => {
    const res = await api.get("/files/search", {
        params: {
            query,
            mode,
            folderId,
            limit,
            minScore,
        },
    });
    return res.data;
};

