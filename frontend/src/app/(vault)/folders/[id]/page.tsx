import FolderView from "@/components/files/folder-view";

export default async function FolderPage({ params }: { params: Promise<{ id: string }> }) {
  return <FolderView id={(await params).id} />;
}
