import { useEffect } from "react";

import { brand } from "@lobbystack/shared/brand";

/** Names the browser tab after the page. Never pass a customer's name: tab titles reach analytics and history. */
export function usePageTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (!title) return;
    document.title = `${title} · ${brand.name}`;
    return () => { document.title = brand.name; };
  }, [title]);
}
