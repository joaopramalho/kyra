import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

/**
 * Text kept in the address as `?name=`, so back, reload and links from the search bring it back.
 * `onLink` runs when a link, rather than this page, changed it.
 */
export function useUrlState(name: string, onLink?: (value: string) => void): [string, (value: string) => void] {
  const linked = useSearchParams()?.get(name) ?? "";
  const [value, setValue] = useState(linked);
  const written = useRef(linked);
  const listener = useRef(onLink);
  useEffect(() => { listener.current = onLink; });
  useEffect(() => {
    // While someone types, the router can still be catching up with an earlier letter.
    if (linked === written.current || linked !== (new URLSearchParams(window.location.search).get(name) ?? "")) return;
    written.current = linked;
    setValue(linked);
    listener.current?.(linked);
  }, [linked, name]);
  const set = useCallback((next: string) => {
    written.current = next;
    setValue(next);
    const params = new URLSearchParams(window.location.search);
    if (next) params.set(name, next); else params.delete(name);
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
  }, [name]);
  return [value, set];
}
