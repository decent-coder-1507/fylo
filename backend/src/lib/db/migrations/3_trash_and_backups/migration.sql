-- AlterTable
ALTER TABLE "Folder" ADD COLUMN     "deletedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "File" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedWithFolder" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "IndexBackup" (
    "id" TEXT NOT NULL,
    "telegramMessageId" INTEGER NOT NULL,
    "fileName" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "files" INTEGER NOT NULL,
    "folders" INTEGER NOT NULL,
    "encrypted" BOOLEAN NOT NULL,
    "revision" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IndexBackup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "File_deletedAt_idx" ON "File"("deletedAt");

-- CreateIndex
CREATE INDEX "IndexBackup_createdAt_idx" ON "IndexBackup"("createdAt");
