import AccessGate from "@/components/access-gate";
import AppShell from "@/components/shell/app-shell";

export default function VaultLayout({ children }: { children: React.ReactNode }) {
  return (
    <AccessGate>
      <AppShell>{children}</AppShell>
    </AccessGate>
  );
}
