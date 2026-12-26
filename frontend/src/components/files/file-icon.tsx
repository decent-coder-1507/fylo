import { AppWindow, File, FileArchive, FileAudio, FileCode, FileImage, FileJson, FileText, FileVideo } from "lucide-react";
import { fileKind, type FileKind } from "@/lib/file-kind";

const ICONS: Record<FileKind, typeof File> = {
  image: FileImage,
  pdf: FileText,
  markdown: FileText,
  json: FileJson,
  code: FileCode,
  text: FileText,
  audio: FileAudio,
  video: FileVideo,
  app: AppWindow,
  archive: FileArchive,
  other: File,
};

export function FileIcon({ name }: { name: string }) {
  const Icon = ICONS[fileKind(name)];
  return <Icon aria-hidden className="size-4.5 shrink-0 text-ink-3" />;
}
