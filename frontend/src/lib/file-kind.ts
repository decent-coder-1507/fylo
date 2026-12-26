export type FileKind = "image" | "pdf" | "markdown" | "json" | "code" | "text" | "audio" | "video" | "app" | "archive" | "other";

const EXTENSIONS: Record<Exclude<FileKind, "other">, string> = {
  image: "png jpg jpeg gif webp avif svg bmp ico heic heif tif tiff",
  pdf: "pdf",
  markdown: "md markdown mdx",
  json: "json jsonc geojson webmanifest map",
  code: "js jsx mjs cjs ts tsx mts cts css scss less html htm xml vue svelte py rb php java kt go rs c h cpp hpp cs swift sh bash zsh ps1 bat sql graphql yml yaml toml ini env lua r dart scala pl gradle dockerfile makefile",
  text: "txt log csv tsv rtf doc docx odt xls xlsx ods ppt pptx",
  audio: "mp3 wav ogg oga m4a flac aac opus",
  video: "mp4 m4v mov webm mkv avi",
  app: "apk aab ipa exe msi msix dmg pkg deb rpm appimage",
  archive: "zip tar gz tgz bz2 xz 7z rar zst jar whl",
};

const KIND_BY_EXTENSION = new Map(
  Object.entries(EXTENSIONS).flatMap(([kind, list]) => list.split(" ").map((extension) => [extension, kind as FileKind])),
);

const LABELS: Record<FileKind, string> = {
  image: "Image",
  pdf: "PDF",
  markdown: "Markdown",
  json: "JSON",
  code: "Code",
  text: "Document",
  audio: "Audio",
  video: "Video",
  app: "App",
  archive: "Archive",
  other: "File",
};

export function fileKind(name: string): FileKind {
  // "Dockerfile" and ".env" have no extension of their own, so the whole name counts
  const extension = name.slice(name.lastIndexOf("/") + 1).split(".").pop()!.toLowerCase();
  return KIND_BY_EXTENSION.get(extension) ?? "other";
}

export const fileKindLabel = (name: string): string => LABELS[fileKind(name)];
