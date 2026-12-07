"use client";

import { useState } from "react";
import { Languages } from "lucide-react";
import { useTranslations } from "next-intl";
import { localeNames, locales, type Locale } from "@/i18n/routing";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { inputClassName } from "@/components/ui/input";
import type { BlogPost, BlogTranslationResponse, OpenBlogTranslation } from "@/types/blog";

export default function BlogTranslationDialog({ post, onOpenTranslation }: {
  post: BlogPost;
  onOpenTranslation: OpenBlogTranslation;
}) {
  const t = useTranslations("BlogPage");
  const options = locales.filter((locale) => locale !== post.language);
  const [language, setLanguage] = useState<Locale>(options[0]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch(`/api/blog-posts/${post.id}/translations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ language, autoTranslate: true }),
      });
      if (!response.ok) throw new Error();
      const { post: draft, translation }: BlogTranslationResponse = await response.json();
      setOpen(false);
      onOpenTranslation(draft, translation);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (!busy) {
        setOpen(next);
        if (next) setFailed(false);
      }
    }}>
      <DialogTrigger render={
        <Button type="button" variant="ghost" size="sm" icon={<Languages className="size-4" />}>
          {t("createTranslation")}
        </Button>
      } />
      <DialogContent>
        <DialogHeader text={t("createTranslation")} subheading={t("translationDraftDescription")} />
        <form onSubmit={handleCreate} className="space-y-4">
          <p className="text-sm text-muted-foreground">{t("automaticTranslationDescription")}</p>
          <a href="https://docs.cloud.google.com/translate/attribution#disclaimer" className="text-sm underline underline-offset-4">
            {t("automaticTranslationDisclaimer")}
          </a>
          <label className="block space-y-2">
            <span>{t("translationLanguage")}</span>
            <select className={inputClassName} value={language} onChange={(event) => setLanguage(event.target.value as Locale)} disabled={busy}>
              {options.map((option) => <option key={option} value={option} lang={option}>{localeNames[option]}</option>)}
            </select>
          </label>
          {failed && <p role="alert" className="text-destructive">{t("translationDraftFailed")}</p>}
          <DialogFooter>
            <Button type="submit" disabled={busy}>{t(busy ? "openingTranslation" : "openTranslationDraft")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
