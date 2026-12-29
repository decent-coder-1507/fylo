"use client";

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Toaster } from "sonner";
import { useTheme } from "@/lib/theme";

export default function Providers({ children }: { children: React.ReactNode }) {
  const { isDark } = useTheme();
  // One per browser, never shared between visitors on the server
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // The server is often on this computer or network, which works without the internet
          mutations: { networkMode: "always" },
          queries: {
            networkMode: "always",
            refetchOnReconnect: true, // Otherwise "always" turns it off
            staleTime: 30_000,
            // Asking again only helps when the server or the connection had a problem
            retry: (failures, error) => failures < 1 && !(isAxiosError(error) && (error.response?.status ?? 500) < 500),
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <Toaster
        position="bottom-center"
        // Above the navigation at the bottom of a phone
        mobileOffset={{ bottom: "calc(4rem + env(safe-area-inset-bottom))" }}
        theme={isDark ? "dark" : "light"}
        gap={8}
        toastOptions={{
          classNames: {
            toast: "!bg-surface !text-ink !border-line !rounded-panel !shadow-float !text-body !font-sans",
            description: "!text-ink-2",
            actionButton: "!bg-accent !text-on-accent !rounded-control",
          },
        }}
      />
    </QueryClientProvider>
  );
}
