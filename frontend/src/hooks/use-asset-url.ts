import { useQuery } from "@tanstack/react-query";
import { api } from "@/app/lib/axios";

const toDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/**
 * An <img> can't send the access token, so files served by the Fylo API are fetched here
 * and returned as a data URL. Links to external storage are returned unchanged.
 */
export function useAssetUrl(url: string) {
  const path = url.match(/\/api(\/files\/[^/]+\/(?:preview|download).*)$/)?.[1];

  const { data, isError } = useQuery({
    queryKey: ["asset", path],
    queryFn: async () => toDataUrl((await api.get<Blob>(path!, { responseType: "blob" })).data),
    enabled: !!path,
    staleTime: Infinity,
  });

  return { src: path ? data : url, isError };
}
