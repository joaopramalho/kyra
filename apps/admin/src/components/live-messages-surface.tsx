"use client";

import { subscribeRealtimeQuery } from "@/lib/realtime-query";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Bot, ChevronLeft, Send, User } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { FilterTabs } from "@/components/filter-tabs";
import { EmptyState, LoadError } from "@/components/load-error";
import { PageHeader } from "@/components/page-header";
import { SearchField } from "@/components/search-field";
import { StatusPill } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { cn } from "@/lib/utils";
import { formatDayHeading } from "@/lib/duration";
import { formatDateTime } from "@/lib/locale";
import { useTelemetry } from "@/components/product-analytics";

type Business = { businessId: string; active: boolean };
type Message = { id: string; conversationId: string; contactName: string | null; contactPhone: string | null; visitorName: string | null; visitorEmail: string | null; channel: string | null; automationState: string | null; body: string; direction: string; status: string; createdAt: string };

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) throw new Error("Unable to load messages.");
  return await response.json() as T;
}

function conversationName(message: Message, t: (key: string) => string): string {
  return message.contactName ?? message.visitorName ?? message.contactPhone ?? message.visitorEmail ?? t("page.unknownCaller");
}

function conversationSubtitle(message: Message, t: (key: string) => string): string {
  if (message.channel === "web_chat") {
    return message.visitorEmail ?? message.contactName ?? message.visitorName ?? t("page.noChannel");
  }
  return message.contactPhone ?? message.contactName ?? t("page.noChannel");
}

export function LiveMessagesSurface() {
  const { i18n, t } = useTranslation("messages");
  const telemetry = useTelemetry();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [channelFilter, setChannelFilter] = useState<"all" | "web_chat" | "sms">("all");
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => getJson<{ businesses: Business[] }>("/api/businesses") });
  const business = businesses.data?.businesses.find((item) => item.active) ?? businesses.data?.businesses[0];
  const messages = useQuery({ queryKey: ["messages", business?.businessId], queryFn: () => getJson<{ messages: Message[] }>("/api/messages"), enabled: Boolean(business) });
  const send = useMutation({
    mutationFn: async () => {
      if (!business || !selected) return;
      const response = await fetch(`/api/messages?businessId=${encodeURIComponent(business.businessId)}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversationId: selectedId, body: draft.trim(), channel: selected.channel }) });
      if (!response.ok) throw new Error(t("page.sendFailed"));
    },
    onSuccess: async () => {
      if (business && selectedId && selected) telemetry.track("web.messages.reply_sent", { businessId: business.businessId, conversationId: selectedId, channel: selected.channel });
      setDraft("");
      await queryClient.invalidateQueries({ queryKey: ["messages", business?.businessId] });
    },
  });
  const toggleAutomation = useMutation({
    mutationFn: async (state: "ai_active" | "human_handoff") => {
      if (!business || !selectedId) return;
      const response = await fetch(`/api/messages?businessId=${encodeURIComponent(business.businessId)}`, { method: "PATCH", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversationId: selectedId, automationState: state }) });
      if (!response.ok) throw new Error(t("page.automationUpdateFailed"));
    },
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ["messages", business?.businessId] }); },
  });

  useEffect(() => {
    if (!business?.businessId) return;
    return subscribeRealtimeQuery(queryClient, business?.businessId, ["messages", business?.businessId], ["message.upserted", "message.deliveryUpdated", "conversation.updated"]);
  }, [business?.businessId, queryClient]);

  const conversations = useMemo(() => {
    const grouped = new Map<string, Message[]>();
    for (const message of messages.data?.messages ?? []) grouped.set(message.conversationId, [...(grouped.get(message.conversationId) ?? []), message]);
    return [...grouped.entries()].map(([id, items]) => {
      const sorted = items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const latest = sorted.at(-1) ?? sorted[0]!;
      return { id, messages: sorted, latest, displayName: conversationName(latest, t), channel: latest.channel === "web_chat" ? "web_chat" : "sms" };
    })
      .filter((conversation) => (channelFilter === "all" || conversation.channel === channelFilter) && [conversation.latest.contactName, conversation.latest.visitorName, conversation.latest.contactPhone, conversation.latest.visitorEmail, conversation.latest.body].filter(Boolean).join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  }, [messages.data, search, channelFilter, t]);
  const selected = conversations.find((conversation) => conversation.id === selectedId) ?? null;
  const selectedAutomation = selected?.latest.automationState === "human_handoff" ? "human_handoff" : "ai_active";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft.trim()) send.mutate();
  }

  const loading = messages.isLoading || businesses.isLoading;
  const failed = businesses.isError || (messages.isError && !messages.data);
  const filtered = Boolean(search.trim()) || channelFilter !== "all";
  const time = (value: string) => formatDateTime(value, i18n.language, { hour: "numeric", minute: "2-digit" });

  function open(conversation: { id: string; channel: string }) {
    if (business) telemetry.track("web.messages.thread_opened", { businessId: business.businessId, conversationId: conversation.id, channel: conversation.channel });
    setSelectedId(conversation.id);
  }

  return (
    <div className="flex flex-1 flex-col gap-6">
      <PageHeader className={cn(selected && "max-lg:hidden")} title={t("page.title")} />
      {failed ? <LoadError onRetry={() => void (businesses.isError ? businesses : messages).refetch()} retrying={businesses.isFetching || messages.isFetching} title={t("page.loadFailed")} /> : <>
        <div className={cn("flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", selected && "max-lg:hidden")}>
          <SearchField label={t("page.searchPlaceholder")} onChange={setSearch} value={search} />
          <FilterTabs
            label={t("page.filterLabel")} onChange={setChannelFilter} value={channelFilter}
            options={[{ value: "all", label: t("page.filterAll") }, { value: "web_chat", label: t("page.filterWeb") }, { value: "sms", label: t("page.filterSms") }]}
          />
        </div>
        {!loading && conversations.length === 0 && !selected ? <EmptyState title={t(filtered ? "page.noMatches" : "page.noConversations")} /> : (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.7fr)]">
            <Surface className={cn("min-w-0 divide-y", selected && "max-lg:hidden")}>
              {loading ? <div aria-label={t("page.loading")} role="status">{Array.from({ length: 5 }, (_, index) => <div className="flex flex-col gap-2 px-4 py-4" key={index}><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3.5 w-4/5" /></div>)}</div>
                : <ul className="divide-y lg:max-h-[70vh] lg:overflow-y-auto">{conversations.map((conversation) => (
                  <li key={conversation.id}>
                    <button
                      aria-pressed={selectedId === conversation.id}
                      className="flex w-full flex-col gap-1 px-4 py-3.5 text-start outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent"
                      onClick={() => open(conversation)} type="button"
                    >
                      <span className="flex w-full items-baseline justify-between gap-3">
                        <span className="ph-mask min-w-0 truncate text-[15px] font-medium">{conversation.displayName}</span>
                        <time className="shrink-0 text-sm text-muted-foreground" dateTime={conversation.latest.createdAt}>{formatDayHeading(conversation.latest.createdAt, i18n.language, undefined, "short")}</time>
                      </span>
                      <span className="ph-mask line-clamp-2 text-sm break-words text-muted-foreground">{conversation.latest.body || t("page.emptyPreview")}</span>
                      <StatusPill className="mt-1" tone="quiet">{t(conversation.channel === "web_chat" ? "page.filterWeb" : "page.filterSms")}</StatusPill>
                    </button>
                  </li>
                ))}</ul>}
            </Surface>
            {selected ? (
              <Surface className="flex min-h-[32rem] min-w-0 flex-col">
                <header className="flex flex-wrap items-center gap-3 border-b px-3 py-3 sm:px-5">
                  <Button aria-label={t("page.backToConversations")} className="lg:hidden" onClick={() => setSelectedId(null)} size="icon-lg" variant="ghost"><ChevronLeft className="rtl:rotate-180" /></Button>
                  <div className="min-w-0 flex-1 basis-40">
                    <h2 className="ph-mask truncate text-[15px] font-medium">{selected.displayName}</h2>
                    <p className="ph-mask text-sm break-all text-muted-foreground">{conversationSubtitle(selected.latest, t)}</p>
                  </div>
                  {selected.channel === "web_chat" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusPill tone="quiet">{selectedAutomation === "ai_active" ? <Bot aria-hidden="true" /> : <User aria-hidden="true" />}{t(selectedAutomation === "ai_active" ? "page.automationAiActive" : "page.automationHumanHandoff")}</StatusPill>
                      <Button className="max-sm:h-11" disabled={toggleAutomation.isPending} onClick={() => toggleAutomation.mutate(selectedAutomation === "ai_active" ? "human_handoff" : "ai_active")} variant="outline">{t(selectedAutomation === "ai_active" ? "page.takeOver" : "page.automationResumeAi")}</Button>
                    </div>
                  ) : null}
                  {toggleAutomation.isError ? <p className="w-full text-sm text-destructive" role="alert">{t("page.automationUpdateFailed")}</p> : null}
                </header>
                <ol className="flex max-h-[60vh] min-h-64 flex-1 flex-col gap-4 overflow-y-auto px-4 py-5 sm:px-6">
                  {selected.messages.map((message) => {
                    const own = message.direction === "outbound";
                    return (
                      <li className={cn("flex flex-col gap-1", own ? "items-end" : "items-start")} key={message.id}>
                        <p className={cn("ph-mask max-w-[min(85%,38rem)] rounded-xl px-4 py-2.5 text-[15px] leading-6 break-words whitespace-pre-wrap", own ? "bg-accent text-accent-foreground" : "bg-muted")}>{message.body}</p>
                        <time className="text-[13px] text-muted-foreground" dateTime={message.createdAt}>{time(message.createdAt)}</time>
                      </li>
                    );
                  })}
                </ol>
                <form className="border-t p-3 sm:p-5" onSubmit={submit}>
                  {send.isError ? <p className="mb-2 text-sm text-destructive" role="alert">{t("page.sendFailed")}</p> : null}
                  <div className="flex gap-2">
                    <Input aria-label={t(selected.channel === "web_chat" ? "page.composerPlaceholderWeb" : "page.composerPlaceholderSms")} className="h-11" onChange={(event) => setDraft(event.target.value)} placeholder={t(selected.channel === "web_chat" ? "page.composerPlaceholderWeb" : "page.composerPlaceholderSms")} value={draft} />
                    <Button aria-label={t("page.send")} className="size-11" disabled={!draft.trim()} loading={send.isPending} size="icon-lg" type="submit"><Send /></Button>
                  </div>
                </form>
              </Surface>
            ) : (
              <div className="flex min-h-96 flex-col items-center justify-center rounded-xl border border-dashed border-input p-8 text-center text-sm text-muted-foreground max-lg:hidden">{t("page.selectConversation")}</div>
            )}
          </div>
        )}
      </>}
    </div>
  );
}
