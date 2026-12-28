-- DropForeignKey
ALTER TABLE "File" DROP CONSTRAINT "File_folderId_fkey";

-- DropIndex
DROP INDEX "ShareLink_token_idx";

-- CreateIndex
CREATE INDEX "File_createdAt_idx" ON "File"("createdAt");

-- CreateIndex
CREATE INDEX "File_folderId_createdAt_idx" ON "File"("folderId", "createdAt");

-- CreateIndex
CREATE INDEX "File_folderId_checksum_idx" ON "File"("folderId", "checksum");

-- CreateIndex
CREATE INDEX "File_folderId_telegramMessageId_idx" ON "File"("folderId", "telegramMessageId");

-- CreateIndex
CREATE INDEX "File_projectName_createdAt_idx" ON "File"("projectName", "createdAt");

-- CreateIndex
CREATE INDEX "ShareLink_fileId_idx" ON "ShareLink"("fileId");

-- CreateIndex
CREATE INDEX "FileChunk_telegramMessageId_idx" ON "FileChunk"("telegramMessageId");

-- AddForeignKey
ALTER TABLE "File" ADD CONSTRAINT "File_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

