"use client";

import { useObjectUrlCleanup } from "@/lib/hooks/useObjectUrlCleanup";
import { useContentSavedToast } from "@/lib/hooks/useContentSavedToast";
import ContentPublishingContext from "@/components/ContentPublishingContext";
import ContentFormActions from "@/components/ContentFormActions";
import AttachmentPicker from "@/components/AttachmentPicker";
import type { ComposerFormState, PostingChannel } from "@/types/content-composer";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Lock, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import ContentVisibilityControl from "@/components/ContentVisibilityControl";
import { Switch } from "@/components/ui/switch";
import { isApiErrorCode } from "@/lib/api-error";
import { ERROR_BLOG_EDIT_CONFLICT, ERROR_TOO_MANY_REQUESTS } from "@/lib/error-messages";
import { buildTimelinePostBody, parseDateTimeLocalValue, toDateTimeLocalValue, isBlogDraftDirty, type BlogDraftSnapshot } from "@/lib/blog";
import { getRichTextImageUrls, hasRichTextContent } from "@/lib/rich-text";
import { getImageDimensions } from "@/lib/client-media";
import { usePendingMediaUploads } from "@/lib/hooks/usePendingMediaUploads";
import { useIdentity } from "@/components/IdentityProvider";
import CategoryPicker from "@/components/CategoryPicker";
import { BLOG_UPLOAD_FOLDER, MAX_MEDIA_ITEMS_PER_POST, BLOG_TITLE_MAX_LENGTH, BLOG_SLUG_MAX_LENGTH, BLOG_EXCERPT_MAX_LENGTH, MAX_IMAGE_SIZE_BYTES, maxUploadSizeForContentType, getImageAcceptString, deriveBlogSlug } from "@/lib/validation";
import { localeNames, type Locale } from "@/i18n/routing";
import { supportsBrowserTranslation, translateBlogDraft } from "@/lib/browser-translation";
import { BYTES_PER_MB } from "@/lib/format";
import type { BlogPost } from "@/types/blog";

// Tiptap touches `document` at module load: client-only, code-split out of
// the initial bundle.
const BlogEditor = dynamic(() => import("@/components/BlogEditor"), { ssr: false });

export interface BlogFormProps extends ComposerFormState {
  mode: "create" | "edit";
  postId?: string;
  initialTitle?: string;
  initialSlug?: string | null;
  initialExcerpt?: string | null;
  initialContent?: string | null;
  initialUpdatedAt?: string;
  initialCoverUrl?: string | null;
  initialIsPublic?: boolean;
  initialPublishedAt?: string | null;
  initialCategories?: string[];
  initialLanguage?: string;
  translationSourceLanguage?: string;
  // `exit` tells the caller whether the author is done (Save & leave / Save):
  // edit callers keep the modal open on stay and close on leave.
  onSuccess: (post: BlogPost, exit: boolean) => void;
  onCancel?: () => void;
  // Reports unsaved-changes state for host leave-guards (edit modal confirm).
  postingChannel?: PostingChannel;
}

export default function BlogForm({
  mode,
  postId,
  initialTitle = "",
  initialSlug = "",
  initialExcerpt = "",
  initialContent = "",
  initialUpdatedAt,
  initialCoverUrl = "",
  initialIsPublic = true,
  initialPublishedAt = "",
  initialCategories = [],
  initialLanguage,
  translationSourceLanguage,
  onSuccess,
  onCancel,
  onDirtyChange,
  onSubmittingChange,
  postingChannel,
}: BlogFormProps) {
  const { data: session } = useSession();
  const pendingUploads = usePendingMediaUploads();
  const showSaved = useContentSavedToast("article");
  const [createId, setCreateId] = useState(() => crypto.randomUUID());
  const { activeChannelId } = useIdentity();
  const locale = useLocale();
  const language = initialLanguage ?? locale;
  const t = useTranslations("BlogPage");
  const common = useTranslations("Common");

  const [title, setTitle] = useState(initialTitle);
  // URL slug: auto-derived from the title until the author customizes it.
  // Locked (disabled) by default; the appended button toggles editing.
  const [slug, setSlug] = useState(initialSlug ?? "");
  const [slugCustomized, setSlugCustomized] = useState(!!(initialSlug && initialSlug.trim()));
  const [slugEnabled, setSlugEnabled] = useState(false);
  const [excerpt, setExcerpt] = useState(initialExcerpt ?? "");
  const [content, setContent] = useState(initialContent ?? "");
  const [contentHtml, setContentHtml] = useState<string | undefined>(undefined);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(initialUpdatedAt);
  const [draftImages, setDraftImages] = useState(() => new Map<string, File>());
  // The editor initializes once per mount: bump the key to clear it after
  // publishing (a reset content prop alone would be ignored).
  const [editorKey, setEditorKey] = useState(0);
  const [coverUrl, setCoverUrl] = useState(initialCoverUrl ?? "");
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  useObjectUrlCleanup([coverPreview, ...draftImages.keys()]);
  const [categories, setCategories] = useState<string[]>(initialCategories);
  const [isPublic, setIsPublic] = useState(initialIsPublic);
  const [publishedAt, setPublishedAt] = useState(
    initialPublishedAt ? toDateTimeLocalValue(initialPublishedAt) : toDateTimeLocalValue(new Date()),
  );
  const [translating, setTranslating] = useState(false);
  const [translationComplete, setTranslationComplete] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [error, setError] = useState("");
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && !submitting && !uploading) {
      errorRef.current?.scrollIntoView({ behavior: "auto", block: "nearest" });
    }
  }, [error, submitting, uploading]);
  const coverInputRef = useRef<HTMLInputElement>(null);
  // Posts-timeline promo: in edit mode the switch reflects whether timeline
  // posts already promote this article (fetched below).
  const [publishInTimeline, setPublishInTimeline] = useState(false);
  const [timelineIds, setTimelineIds] = useState<string[]>([]);
  const [timelineLoaded, setTimelineLoaded] = useState(mode === "create");
  // Private draft continuation: after the first private save in create mode
  // the server id is kept so further saves PATCH the same article instead of
  // creating duplicates. The form stays filled so writing can continue.
  const [draftId, setDraftId] = useState<string | null>(null);
  // Unsaved-changes detection: the last saved (initially the initial props)
  // field values. The initializer reads the state above so the snapshot
  // matches exactly (no second `new Date()` that could straddle a minute).
  const [savedSnapshot, setSavedSnapshot] = useState<BlogDraftSnapshot>(() => ({
    title,
    slug,
    excerpt,
    content,
    coverUrl,
    hasCoverFile: false,
    categories,
    isPublic,
    publishedAt,
    publishInTimeline,
  }));
  const currentSnapshot: BlogDraftSnapshot = {
    title,
    slug,
    excerpt,
    content,
    coverUrl,
    hasCoverFile: coverFile !== null,
    categories,
    isPublic,
    publishedAt,
    publishInTimeline,
  };
  const isDirty = isBlogDraftDirty(currentSnapshot, savedSnapshot);
  const canOfferTranslation = !!translationSourceLanguage && !translationComplete &&
    title === initialTitle && excerpt === (initialExcerpt ?? "") && content === (initialContent ?? "");

  useEffect(() => {
    if (mode !== "edit" || !postId || !session) return;
    // Initial state is already unloaded in edit mode; only async
    // continuations below touch state (no synchronous setState in effect).
    let cancelled = false;
    fetch(`/api/posts?blogPostId=${postId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled) return;
        const ids = d ? (d.posts ?? []).map((p: { id: string }) => p.id) : [];
        setTimelineIds(ids);
        setPublishInTimeline(ids.length > 0);
        setSavedSnapshot(previous => ({ ...previous, publishInTimeline: ids.length > 0 }));
        setTimelineLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setTimelineLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, postId, session]);

  const busy = submitting || uploading || uploadingImages || translating;
  useEffect(() => { onSubmittingChange?.(busy); }, [busy, onSubmittingChange]);

  // Report dirtiness for host leave-guards (the edit modal confirm); fires
  // on mount too so reopened forms reset the host flag.
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // Guard tab close / reload / navigation while edits are unsaved. In-app
  // dismissal (edit modal) is guarded by the host with ConfirmDialog instead.
  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  const isVerified = !!session?.user?.emailVerifiedAt;
  const hasContent = hasRichTextContent(content);
  const canSubmit = title.trim().length > 0 && (hasContent || excerpt.trim().length > 0);
  // A scheduled (future-dated, public) article yields a scheduled timeline
  // promo with the same date: both go live together, so the promo never
  // appears as an empty public card ahead of the article.
  const resolvedPublishedAt = parseDateTimeLocalValue(publishedAt);
  const isScheduled = isPublic && !!resolvedPublishedAt && resolvedPublishedAt > new Date();
  const effectiveCover = coverFile ? coverPreview : (coverUrl || null);

  function handleTitleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const next = e.target.value;
    setTitle(next);
    // Keep the locked slug in step with the title; a customized slug stays
    // untouched so title edits never clobber it.
    if (!slugCustomized) {
      setSlug(deriveBlogSlug(next) ?? "");
    }
  }

  function handleSlugChange(e: React.ChangeEvent<HTMLInputElement>) {
    setSlug(e.target.value);
    setSlugCustomized(true);
  }

  // Normalize free-typed input to URL-safe form when the author leaves the
  // field ("My Custom Slug!" → "my-custom-slug"). Nothing slug-able left
  // (cleared or punctuation-only) resumes auto-derivation from the title.
  function handleSlugBlur() {
    const formatted = deriveBlogSlug(slug);
    if (formatted) {
      if (formatted !== slug) setSlug(formatted);
    } else {
      setSlug(deriveBlogSlug(title) ?? "");
      setSlugCustomized(false);
    }
  }

  function handleCoverFiles(files: File[]) {
    const file = files[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error(t("invalidCoverType"));
      return;
    }
    if (file.size > maxUploadSizeForContentType(file.type)) {
      toast.error(t("coverTooLarge", { max: MAX_IMAGE_SIZE_BYTES / BYTES_PER_MB }));
      return;
    }
    if (coverPreview) URL.revokeObjectURL(coverPreview);
    setCoverFile(file);
    setCoverPreview(URL.createObjectURL(file));
  }

  function selectArticleImages(files: File[]) {
    const allowedTypes = getImageAcceptString().split(",");
    if (files.some((file) => file.size === 0 || !allowedTypes.includes(file.type))) {
      toast.error(t("invalidArticleImageType"));
      return [];
    }
    if (files.some((file) => file.size > maxUploadSizeForContentType(file.type))) {
      toast.error(t("articleImageTooLarge", { max: MAX_IMAGE_SIZE_BYTES / BYTES_PER_MB }));
      return [];
    }
    if (files.length > MAX_MEDIA_ITEMS_PER_POST) {
      toast.error(t("tooManyArticleImages", { max: MAX_MEDIA_ITEMS_PER_POST }));
      return [];
    }

    const previews = files.map((file) => ({ file, url: URL.createObjectURL(file) }));
    setDraftImages((previous) => new Map([...previous, ...previews.map(({ url, file }) => [url, file] as const)]));
    return previews;
  }

  function clearDraftImages() {
    draftImages.forEach((_file, url) => URL.revokeObjectURL(url));
    setDraftImages(new Map());
  }

  function removeCover() {
    if (coverPreview) URL.revokeObjectURL(coverPreview);
    setCoverFile(null);
    setCoverPreview(null);
    setCoverUrl("");
  }

  /**
   * Reconcile the article's posts-timeline promo with the switch: create one
   * when switched on with none linked, delete linked ones when switched off,
   * and keep visibility/language/publish date in sync otherwise. The promo
   * carries the article's publish date, so a scheduled article and its promo
   * go live together. Throws timeline_failed — the caller reports it without
   * failing the already-saved article.
   */
  async function syncTimelinePromo(blog: BlogPost, publish: boolean, existingIds: string[]): Promise<void> {
    const json = { "Content-Type": "application/json" };
    if (publish && existingIds.length === 0) {
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: json,
        body: JSON.stringify(buildTimelinePostBody(blog)),
      });
      if (!res.ok) throw new Error("timeline_failed");
    } else if (!publish && existingIds.length > 0) {
      for (const pid of existingIds) {
        const res = await fetch(`/api/posts/${pid}`, { method: "DELETE" });
        if (!res.ok) throw new Error("timeline_failed");
      }
    } else if (publish && existingIds.length > 0) {
      // Keep the promo in step with the article: visibility, language, and
      // publish date (a rescheduled article moves its promo with it; an
      // unscheduled one clears the promo date back to immediate).
      for (const pid of existingIds) {
        const res = await fetch(`/api/posts/${pid}`, {
          method: "PATCH",
          headers: json,
          body: JSON.stringify({ isPublic: blog.isPublic, language: blog.language, publishedAt: blog.publishedAt }),
        });
        if (!res.ok) throw new Error("timeline_failed");
      }
    }
  }

  function resetCreateForm() {
    setCreateId(crypto.randomUUID());
    setExpectedUpdatedAt(undefined);
    clearDraftImages();
    setTitle("");
    setSlug("");
    setSlugCustomized(false);
    setSlugEnabled(false);
    setExcerpt("");
    setContent("");
    setContentHtml(undefined);
    setCategories([]);
    setCoverUrl("");
    if (coverPreview) URL.revokeObjectURL(coverPreview);
    setCoverFile(null);
    setCoverPreview(null);
    setIsPublic(true);
    const nextPublishedAt = toDateTimeLocalValue(new Date());
    setPublishedAt(nextPublishedAt);
    setPublishInTimeline(false);
    setTimelineIds([]);
    setDraftId(null);
    setEditorKey((k) => k + 1);
    // A cleared composer has nothing unsaved.
    setSavedSnapshot({
      title: "",
      slug: "",
      excerpt: "",
      content: "",
      coverUrl: "",
      hasCoverFile: false,
      categories: [],
      isPublic: true,
      publishedAt: nextPublishedAt,
      publishInTimeline: false,
    });
  }

  async function persistArticle(exit: boolean) {
    if (!canSubmit || busy || !isVerified) return;
    setSubmitting(true);
    // Keep the previous error visible during retries so the form does not jump.
    // A saved private draft is continued in place: further saves PATCH the
    // same article so the form can stay filled while writing.
    const isContinuation = mode === "create" && draftId !== null;
    const isEditLike = mode === "edit" || isContinuation;
    const targetId = mode === "edit" ? postId! : (draftId ?? undefined);
    const uploadScopeId = targetId ?? createId;
    const uploadChannel = isEditLike ? undefined : (postingChannel?.id ?? activeChannelId ?? undefined);
    let localImageUploadError = false;
    try {
      // Upload a newly picked cover first (browser→R2 direct, same flow as
      // post media). The server proves ownership via the PendingUpload claim.
      let resolvedCoverUrl = coverUrl.trim() || undefined;
      if (coverFile) {
        setUploading(true);
        try {
          const dims = await getImageDimensions(coverFile);
          const { media: uploaded, error: uploadError } = await pendingUploads.upload(
            uploadScopeId,
            [{ file: coverFile, width: dims?.width, height: dims?.height }],
            uploadChannel,
            BLOG_UPLOAD_FOLDER,
          );
          if (uploadError || uploaded.length === 0) {
            throw new Error(uploadError ?? "upload_failed");
          }
          resolvedCoverUrl = uploaded[0].url;
        } finally {
          setUploading(false);
        }
      }
      const parsedPublishedAt = parseDateTimeLocalValue(publishedAt);
      // Omitted content keeps the stored body on edit; the HTML twin always
      // travels with the JSON source so the two stay in sync.
      let resolvedContent = hasContent || (isEditLike && contentHtml !== undefined) ? content : undefined;
      let resolvedHtml = resolvedContent ? contentHtml : undefined;
      const localUrls = getRichTextImageUrls(resolvedContent).filter((url) => draftImages.has(url));
      if (resolvedContent && localUrls.length) {
        setUploadingImages(true);
        try {
          const uploaded = new Map<string, { url: string; width?: number; height?: number }>();
          for (let offset = 0; offset < localUrls.length; offset += MAX_MEDIA_ITEMS_PER_POST) {
            const batch = localUrls.slice(offset, offset + MAX_MEDIA_ITEMS_PER_POST);
            const items = batch.map((url) => ({ file: draftImages.get(url)! }));
            const { media, error } = await pendingUploads.upload(uploadScopeId, items, uploadChannel, BLOG_UPLOAD_FOLDER);
            if (error) throw new Error(error);
            await Promise.all(batch.map(async (url, index) => {
              const image = media[index];
              const dimensions = image.width && image.height ? null : await getImageDimensions(items[index].file);
              uploaded.set(url, { ...image, ...dimensions });
            }));
          }
          const { resolveArticleImages } = await import("@/lib/resolve-article-images");
          ({ content: resolvedContent, contentHtml: resolvedHtml } = resolveArticleImages(resolvedContent, uploaded));
        } catch (error) {
          localImageUploadError = true;
          throw error;
        } finally {
          setUploadingImages(false);
        }
      }
      const body: Record<string, unknown> = {
        ...(!isEditLike ? { id: createId } : { expectedUpdatedAt }),
        title: title.trim(),
        // An empty slug omits the field so the server derives it from the
        // title; a filled one is normalized server-side (deriveBlogSlug).
        ...(slug.trim() ? { slug: slug.trim() } : {}),
        excerpt: excerpt.trim() || (isEditLike ? null : undefined),
        content: resolvedContent,
        contentHtml: resolvedHtml,
        // Explicit null clears the cover on edit; create omits it instead
        // (the create schema doesn't accept null).
        coverUrl: resolvedCoverUrl ?? (isEditLike ? null : undefined),
        // Edit always sends the set (possibly empty = cleared); create omits
        // it when untouched so the schema default applies.
        categories: isEditLike ? categories : (categories.length > 0 ? categories : undefined),
        isPublic,
        channelId: isEditLike ? undefined : (postingChannel?.id ?? activeChannelId ?? undefined),
        language,
        ...(parsedPublishedAt ? { publishedAt: parsedPublishedAt.toISOString() } : {}),
      };
      const url = isEditLike ? `/api/blog-posts/${targetId}` : "/api/blog-posts";
      const res = await fetch(url, {
        method: isEditLike ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (isApiErrorCode(data, ERROR_TOO_MANY_REQUESTS)) {
          setError(common("tooManyRequests"));
        } else if (isApiErrorCode(data, ERROR_BLOG_EDIT_CONFLICT)) {
          setError(t("editConflict"));
        } else if (mode === "edit") {
          setError(t("updateFailed"));
        } else {
          setError(isPublic ? t("createFailed") : t("saveFailed"));
        }
        return;
      }
      const post = (await res.json()) as BlogPost;
      setError("");
      setExpectedUpdatedAt(post.updatedAt);
      if (localUrls.length && resolvedContent && (mode === "edit" || (!isPublic && !exit))) {
        setContent(resolvedContent);
        setContentHtml(resolvedHtml);
        setEditorKey((key) => key + 1);
        clearDraftImages();
      }
      pendingUploads.commit([...getRichTextImageUrls(resolvedContent), ...(resolvedCoverUrl ? [resolvedCoverUrl] : [])]);
      showSaved(post, mode);
      if (mode === "create" && !isPublic) {
        if (exit) {
          // Save & leave: draft appears in private posts, composer clears.
          resetCreateForm();
        } else {
          // Save & stay: keep the form filled so writing can continue. Point
          // the local cover at the uploaded URL so the next save patches
          // instead of re-uploading, and remember the draft for PATCH updates.
          // The saved state becomes the new clean baseline.
          if (resolvedCoverUrl) {
            setCoverUrl(resolvedCoverUrl);
            if (coverPreview) URL.revokeObjectURL(coverPreview);
            setCoverFile(null);
            setCoverPreview(null);
          }
          setDraftId(post.id);
          setSavedSnapshot({
            title,
            slug,
            excerpt,
            content: resolvedContent ?? content,
            coverUrl: resolvedCoverUrl ?? coverUrl,
            hasCoverFile: false,
            categories,
            isPublic,
            publishedAt,
            publishInTimeline,
          });
        }
      } else if (mode === "create" && isPublic) {
        // Publishing (fresh or a finished draft) clears the composer.
        resetCreateForm();
      } else {
        // Edit: snapshot the form as-is (a picked cover file stays selected
        // for the next save, so mirror it instead of marking it pending).
        setSavedSnapshot({ ...currentSnapshot, content: resolvedContent ?? content });
      }
      try {
        await syncTimelinePromo(post, publishInTimeline, timelineIds);
        // After creating the first promo for a draft, refresh the linked ids
        // so the next save updates instead of creating a duplicate promo.
        if (mode === "create" && publishInTimeline && timelineIds.length === 0) {
          const timelineRes = await fetch(`/api/posts?blogPostId=${post.id}`);
          if (timelineRes.ok) {
            const data = await timelineRes.json().catch(() => null);
            const ids = data ? (data.posts ?? []).map((p: { id: string }) => p.id) : [];
            setTimelineIds(ids);
          }
        }
      } catch {
        setError(t("timelineSyncFailed"));
        toast.error(t("timelineSyncFailed"));
      }
      onSuccess(post, exit);
    } catch (err) {
      if (err instanceof Error && err.message === "rate_limited") {
        setError(common("tooManyRequests"));
      } else if (err instanceof Error && err.message === "upload_failed") {
        setError(localImageUploadError ? t("articleImageUploadFailed") : t("uploadFailed"));
      } else if (mode === "edit") {
        setError(t("updateFailed"));
      } else {
        setError(isPublic ? t("createFailed") : t("saveFailed"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Enter key / primary button: private forms stay so writing can continue;
    // public publishes clear as before; a public edit leaves (closes).
    void persistArticle(mode === "edit" && isPublic);
  }

  async function handleTranslate() {
    if (!translationSourceLanguage || !canOfferTranslation) return;
    setTranslating(true);
    try {
      const translated = await translateBlogDraft(translationSourceLanguage, language, { title, excerpt, content });
      setTitle(translated.title);
      if (!slugCustomized) setSlug(deriveBlogSlug(translated.title) ?? "");
      setExcerpt(translated.excerpt);
      setContent(translated.content);
      setContentHtml(translated.contentHtml);
      setEditorKey((key) => key + 1);
      setTranslationComplete(true);
    } catch {
      toast.error(t("browserTranslationFailed"));
    } finally {
      setTranslating(false);
    }
  }

  function handleSaveAndLeave() {
    void persistArticle(true);
  }

  if (!session) {
    return null;
  }

  const submitDisabled = !canSubmit || busy || !isVerified;
  // Private articles (create and edit alike) offer Save & stay / Save & leave;
  // public ones keep the single Save (Publish on create) + Cancel.
  const isPrivate = !isPublic;

  return (
    <form onSubmit={handleSubmit}>
      <fieldset disabled={busy || !isVerified} className="min-w-0 space-y-3">
      {mode === "create" && <ContentPublishingContext channel={postingChannel} />}
      {(translationSourceLanguage || language !== locale) && (
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>{t("translationDraftLanguage", { language: localeNames[language as Locale] ?? language })}</p>
          {canOfferTranslation && supportsBrowserTranslation() && (
            <Button type="button" variant="outline" onClick={handleTranslate}>
              {t(translating ? "browserTranslating" : "browserTranslate")}
            </Button>
          )}
          {translationComplete && <p role="status">{t("browserTranslationReview")}</p>}
        </div>
      )}
      {mode === "edit" && !isVerified ? (
        <p className="text-sm text-muted-foreground">{t("verifyToPost")}</p>
      ) : null}
      <Input
        name="title"
        value={title}
        onChange={handleTitleChange}
        placeholder={t("titlePlaceholder")}
        maxLength={BLOG_TITLE_MAX_LENGTH}
        autoComplete="off"
      />
      <BlogEditor
        editable={!busy && isVerified}
        uploadingImages={uploadingImages}
        onSelectImages={selectArticleImages}
        key={editorKey}
        initialContent={content}
        placeholder={t("contentPlaceholder")}
        onChange={({ contentJson, contentHtml }) => {
          setContent(contentJson);
          setContentHtml(contentHtml);
        }}
      />
      <div className="flex items-start">
        <div className="min-w-0 flex-1 [&_input]:rounded-r-none [&_input]:border-r-0">
          <Input
            name="slug"
            value={slug}
            onChange={handleSlugChange}
            onBlur={handleSlugBlur}
            placeholder={t("slugPlaceholder")}
            aria-label={t("slugPlaceholder")}
            maxLength={BLOG_SLUG_MAX_LENGTH}
            autoComplete="off"
            disabled={!slugEnabled}
          />
        </div>
        <Button
          type="button"
          variant="outline"
          aria-pressed={slugEnabled}
          aria-label={slugEnabled ? t("slugLock") : t("slugEdit")}
          title={slugEnabled ? t("slugLock") : t("slugEdit")}
          onClick={() => setSlugEnabled((v) => !v)}
          className="h-10 shrink-0 rounded-l-none"
          icon={slugEnabled ? <Lock /> : <Pencil />}
        >
          {slugEnabled ? t("slugLock") : t("slugEdit")}
        </Button>
      </div>
      <Textarea
        name="excerpt"
        value={excerpt}
        onChange={(e) => setExcerpt(e.target.value)}
        placeholder={t("excerptPlaceholder")}
        maxLength={BLOG_EXCERPT_MAX_LENGTH}
        rows={2}
      />

      <div>
        <label htmlFor="blog-categories" className="mb-1 block text-sm font-medium text-muted-foreground">
          {t("categoriesLabel")}
        </label>
        <CategoryPicker id="blog-categories" language={language} value={categories} onChange={setCategories} />
      </div>
      <div>
        {effectiveCover ? (
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={effectiveCover}
              alt={title.trim() || t("titlePlaceholder")}
              className="h-40 w-full rounded-md object-cover"
            />
            <div className="mt-2 flex items-center gap-2">
              <AttachmentPicker label={t("changeCover")} inputRef={coverInputRef} accept={getImageAcceptString()} disabled={submitting || uploading} onFiles={handleCoverFiles} />
              <Button type="button" variant="outline" size="sm" onClick={removeCover}>
                {t("removeCover")}
              </Button>
            </div>
          </div>
        ) : (
          <AttachmentPicker label={t("uploadCover")} inputRef={coverInputRef} accept={getImageAcceptString()} disabled={submitting || uploading} onFiles={handleCoverFiles} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <ContentVisibilityControl isPublic={isPublic} onChange={setIsPublic} />
        <label className="flex items-center gap-2 text-sm text-deep/80">
          <span>{t("publishDate")}</span>
          <Input
            type="datetime-local"
            name="publishedAt"
            value={publishedAt}
            onChange={(e) => setPublishedAt(e.target.value)}
            className="w-auto"
          />
        </label>
      </div>
      <div>
        <label className="flex items-center gap-2 text-sm text-deep/80">
          <Switch
            checked={publishInTimeline}
            onCheckedChange={setPublishInTimeline}
            aria-label={t("publishInTimeline")}
            disabled={!timelineLoaded}
          />
          {t("publishInTimeline")}
        </label>
        {isScheduled && (
          <p className="mt-1 text-xs text-muted-foreground">{t("timelineScheduledHint")}</p>
        )}
      </div>
      {error ? <Alert ref={errorRef} variant="destructive">{error}</Alert> : null}
      <ContentFormActions mode={mode} isPublic={isPublic} scheduled={isScheduled} busy={busy}
        disabled={submitDisabled} onCancel={onCancel} primaryLabel={isPrivate ? t("saveAndStay") : undefined}
        secondary={isPrivate ? <Button type="button" variant="outline" disabled={submitDisabled} onClick={handleSaveAndLeave}>{t("saveAndLeave")}</Button> : undefined} />

      </fieldset>
    </form>
  );
}
