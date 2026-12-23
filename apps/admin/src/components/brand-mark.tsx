import { AudioLines } from "lucide-react";

import { cn } from "@/lib/utils";

export function BrandMark({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("flex size-8 shrink-0 items-center justify-center rounded-xl bg-livery text-livery-foreground", className)}><AudioLines className="size-[18px]" /></span>;
}
