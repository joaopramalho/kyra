"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { downloadText, toCsv, type CsvCell } from "@/lib/csv";

/** Downloads the whole list, not just the page on screen, as a file any spreadsheet opens. */
export function ExportButton({ columns, fileName, loadPage }: {
  columns: string[]; fileName: string; loadPage: (offset: number) => Promise<{ rows: CsvCell[][]; hasNext: boolean }>;
}) {
  const { t } = useTranslation("common");
  const [exporting, setExporting] = useState(false);
  return (
    <Button className="max-sm:h-11" loading={exporting} loadingLabel={t("export.working")} onClick={async () => {
      setExporting(true);
      try {
        const rows: CsvCell[][] = [];
        // Pages of 100, the most the list returns at once.
        for (let offset = 0; ; offset += 100) {
          const page = await loadPage(offset);
          rows.push(...page.rows);
          if (!page.hasNext) break;
        }
        if (!rows.length) { toast.info(t("export.empty")); return; }
        const day = new Date();
        const stamp = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
        downloadText(`${fileName}-${stamp}.csv`, toCsv([columns, ...rows]), "text/csv;charset=utf-8");
      } catch {
        toast.error(t("export.failed"));
      } finally { setExporting(false); }
    }} variant="outline"><Download aria-hidden="true" />{t("export.action")}</Button>
  );
}
