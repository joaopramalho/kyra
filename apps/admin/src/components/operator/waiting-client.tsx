"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";

import type { BoardClient } from "@/lib/client-board";
import { StepDot, useStepLabel } from "./client-status";
import { LocalTime } from "./local-time";

export function WaitingClient({ client, href }: { client: BoardClient; href: string }) {
  const stepLabel = useStepLabel();
  const text = <><StepDot client={client} /><span className="min-w-0 flex-1"><span className="type-item-title block truncate">{client.name}</span><span className="block text-sm leading-6 text-muted-foreground">{stepLabel(client)}{client.waitingSince ? <>{" · "}<LocalTime format="relative" value={client.waitingSince} /></> : null}</span></span></>;
  return <li>{client.managed
    ? <Link className="flex items-start gap-3 px-5 py-3.5 transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" href={href}>{text}<ChevronRight aria-hidden="true" className="mt-1 size-4 shrink-0 text-muted-foreground" /></Link>
    : <span className="flex items-start gap-3 px-5 py-3.5">{text}</span>}</li>;
}
