"use client";

import { useSyncExternalStore, type ReactNode } from "react";

const noSubscription = () => () => undefined;
const isApple = () => /mac|iphone|ipad/i.test(navigator.platform);

/** The shortcut as this computer's keyboard names it. */
export function SearchShortcutKey() {
  const apple = useSyncExternalStore(noSubscription, isApple, () => true);
  return <Key>{apple ? "⌘K" : "Ctrl K"}</Key>;
}

export function Key({ children }: { children: ReactNode }) {
  return <kbd aria-hidden="true" className="flex h-6 min-w-6 items-center justify-center rounded-md border bg-muted px-1.5 font-sans text-xs text-muted-foreground [&_svg]:size-3">{children}</kbd>;
}
