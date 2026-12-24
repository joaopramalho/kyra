import { useEffect } from "react";

import { brand } from "@lobbystack/shared/brand";

const shown: Array<{ title: string }> = [];
let observer: MutationObserver | undefined;

function apply(): void {
  const title = shown.at(-1)?.title ?? brand.name;
  if (document.title !== title) document.title = title;
}

/** Names the browser tab after the page. Never pass a customer's name: tab titles reach analytics and history. */
export function usePageTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (!title) return;
    const entry = { title: `${title} · ${brand.name}` };
    shown.push(entry);
    apply();
    // The framework writes the app's own title after the page mounts, so put the page's back.
    if (!observer) {
      observer = new MutationObserver(apply);
      observer.observe(document.head, { childList: true, characterData: true, subtree: true });
    }
    return () => {
      shown.splice(shown.indexOf(entry), 1);
      if (!shown.length) { observer?.disconnect(); observer = undefined; }
      apply();
    };
  }, [title]);
}
