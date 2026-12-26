"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export type ContactDetails = { name: string; email: string; notes: string };

/** The receptionist writes down what it hears, so the team needs a way to correct it. */
export function ContactDetailsDialog({ contact, onSave }: { contact: { name: string | null; phone: string | null; email: string | null; notes: string | null }; onSave: (details: ContactDetails) => Promise<unknown> }) {
  const { t } = useTranslation("contacts");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t("edit.title")}</DialogTitle>
        <DialogDescription>{t("edit.description")}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={async (event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const value = (key: string) => String(form.get(key) ?? "").trim();
        setSaving(true); setFailed(false);
        try { await onSave({ name: value("name"), email: value("email"), notes: value("notes") }); }
        catch { setFailed(true); }
        finally { setSaving(false); }
      }}>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          {t("edit.name")}
          <Input autoComplete="off" className="ph-mask font-normal" defaultValue={contact.name ?? ""} maxLength={160} name="name" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          {t("edit.email")}
          <Input autoComplete="off" className="ph-mask font-normal" defaultValue={contact.email ?? ""} maxLength={254} name="email" required={!contact.phone} type="email" />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          {t("edit.notes")}
          <Textarea className="ph-mask font-normal" defaultValue={contact.notes ?? ""} maxLength={4000} name="notes" placeholder={t("edit.notesPlaceholder")} rows={5} />
        </label>
        {failed ? <p className="text-sm text-destructive" role="alert">{t("edit.failed")}</p> : null}
        <Button className="self-end" loading={saving} loadingLabel={t("edit.saving")} type="submit">{t("edit.save")}</Button>
      </form>
    </DialogContent>
  );
}
