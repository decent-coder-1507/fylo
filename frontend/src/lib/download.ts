import { getDownloadUrl } from "@/lib/api";

/** Lets the browser fetch the file itself, so it goes straight to disk and shows up in the list of downloads. */
export function startDownload(url: string) {
  const link = document.createElement("a");
  link.href = url;
  // The server names the file. This keeps the page open even if the server answers with an error.
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}

export const downloadFile = async (fileId: string) => startDownload(await getDownloadUrl(fileId));
