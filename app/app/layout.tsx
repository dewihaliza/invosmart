import type { ReactNode } from "react";

import ClientRoot from "@/components/ClientRoot";
import AppShell from "@/components/layout/AppShell";
import { ChatAssistant } from "./dashboard/ChatAssistant";

type AppLayoutProps = {
  children: ReactNode;
};

export default function AppLayout({ children }: AppLayoutProps) {
  return (
    <ClientRoot>
      <AppShell>{children}</AppShell>
      <ChatAssistant />
    </ClientRoot>
  );
}
