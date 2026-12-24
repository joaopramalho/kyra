"use client";

import { useTranslation } from "react-i18next";

import { NestedPageSurfaceProvider } from "@/components/page-surface";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";

export function AgentShell({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation("agent");
  return (
    <section className="flex flex-1 flex-col gap-6">
      <PageHeader description={t("page.description")} title={t("page.title")} />
      <SectionTabs area="receptionist" label={t("page.title")} />
      <div className="w-full max-w-4xl"><NestedPageSurfaceProvider>{children}</NestedPageSurfaceProvider></div>
    </section>
  );
}
