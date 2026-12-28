import FileView from "@/components/file/file-view";

export default async function FilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // A preview, a question or an open menu belongs to one file
  return <FileView key={id} id={id} />;
}
