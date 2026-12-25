"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Phone } from "lucide-react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { AuraVoiceDemo } from "@/components/web-voice/AuraVoiceDemo";
import { LIVE_WEB_CALL_ENDPOINT } from "@/components/web-voice/useWebVoiceCall";
import { announceTestCallEnded, registerTestCallStarter, setTestCallActive } from "@/lib/test-call-launcher";
import { useTelemetry } from "@/components/product-analytics";
import type { TelemetryEventName, TelemetryProperties } from "@lobbystack/telemetry";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

type TestCallWidgetProps = {
  businessId?: string;
  businessSlug?: string;
  className?: string;
  /** Off where other buttons on the page start the call. */
  showTrigger?: boolean;
};

type WebVoiceControls = {
  forceEndCall: () => Promise<void>;
  startCall: () => Promise<void>;
};

export function DashboardTestCallWidget({
  businessId,
  businessSlug,
  className,
  showTrigger = true,
}: TestCallWidgetProps) {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const voiceControlsRef = useRef<WebVoiceControls | null>(null);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      void voiceControlsRef.current?.forceEndCall();
      setTestCallActive(false);
    }
    setOpen(nextOpen);
  };

  // Every test button on the page lands here, so each one says what it costs.
  const handleTestCallClick = useCallback(() => setConfirming(true), []);

  const handleConfirmed = useCallback(() => {
    setOpen(true);
    setTestCallActive(true);
    void Promise.resolve(voiceControlsRef.current?.startCall()).catch(() => setTestCallActive(false));
  }, []);

  // The flag lives in a module, so it outlives this widget: leaving the
  // dashboard mid-call must not keep every other surface waiting on a call
  // that no longer exists.
  useEffect(() => () => setTestCallActive(false), []);

  useEffect(() => {
    if (!businessSlug) return;
    return registerTestCallStarter(handleTestCallClick);
  }, [businessSlug, handleTestCallClick]);

  if (!businessSlug) {
    return null;
  }

  return (
    <div className={cn("hidden items-center", showTrigger && "md:flex", className)}>
      {showTrigger ? <Button
        aria-label={t("testCall.trigger")}
        onClick={handleTestCallClick}
        size="sm"
        type="button"
        variant="outline"
      >
        <Phone />
        <span>{t("testCall.trigger")}</span>
      </Button> : null}

      <ConfirmActionDialog
        cancelLabel={t("testCall.confirm.cancel")}
        confirmLabel={t("testCall.confirm.start")}
        description={t("testCall.confirm.description")}
        onConfirm={handleConfirmed}
        onOpenChange={setConfirming}
        open={confirming}
        title={t("testCall.confirm.title")}
      />

      <Dialog onOpenChange={handleOpenChange} open={open}>
        <DialogContent
          className="border-0 bg-transparent p-0 shadow-none ring-0 sm:max-w-[34rem]"
          overlayClassName="bg-black/60 backdrop-blur-lg"
          showCloseButton={false}
        >
          <DialogHeader className="sr-only">
            <DialogTitle>{t("testCall.title")}</DialogTitle>
            <DialogDescription>{t("testCall.description")}</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>

      <TestCallAuraPortal open={open}>
        <TestCallAura
          businessId={businessId}
          businessSlug={businessSlug}
          onCallEnded={() => { setOpen(false); setTestCallActive(false); announceTestCallEnded(); }}
          onRegisterControls={(controls) => {
            voiceControlsRef.current = controls;
          }}
        />
      </TestCallAuraPortal>
    </div>
  );
}

function TestCallAuraPortal({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  if (typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      aria-hidden={!open}
      className={cn(
        "pointer-events-none fixed inset-0 z-[70] flex items-center justify-center transition-opacity duration-100",
        open ? "opacity-100" : "invisible opacity-0",
      )}
    >
      <div className="pointer-events-auto w-full max-w-[22rem] md:max-w-[30rem]">
        {children}
      </div>
    </div>,
    document.body,
  );
}

type TestCallAuraProps = {
  businessId?: string | undefined;
  businessSlug: string;
  onCallEnded: () => void;
  onRegisterControls: (controls: WebVoiceControls) => void;
};

function TestCallAura({
  businessId,
  businessSlug,
  onCallEnded,
  onRegisterControls,
}: TestCallAuraProps) {
  const telemetry = useTelemetry();
  const handleVoiceEvent = useCallback((eventName: TelemetryEventName, properties?: Record<string, unknown>) => {
    if (!businessId) return;
    telemetry.track(eventName, { businessId, ...properties } as TelemetryProperties);
  }, [businessId, telemetry]);

  return (
    <AuraVoiceDemo
      auraTone="dark"
      businessSlug={businessSlug}
      className="w-full"
      // The operator's login authorizes the call; the ID picks the workspace.
      endpoint={businessId ? `${LIVE_WEB_CALL_ENDPOINT}?businessId=${encodeURIComponent(businessId)}` : LIVE_WEB_CALL_ENDPOINT}
      onCallEnded={onCallEnded}
      onEvent={handleVoiceEvent}
      onRegisterControls={onRegisterControls}
      widgetId="lobbystack-dashboard-test-call"
    />
  );
}
