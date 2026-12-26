import type { Metadata } from "next";
import SharedFile from "@/components/share/shared-file";

export const metadata: Metadata = {
  title: "Shared file",
  // The address is the secret, so search engines must not list it
  robots: { index: false, follow: false },
};

export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  return <SharedFile token={(await params).token} />;
}
