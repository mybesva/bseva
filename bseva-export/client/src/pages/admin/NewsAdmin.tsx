import {
  EMPTY_NEWS_TEXT,
  NEWS_LANGS,
  NEWS_LANG_LABELS,
  NEWS_LIMITS,
  NEWS_WELCOME_TEXT,
  newsFormError,
  newsLangsWritten,
  newsText,
  newsTextFor,
  type AdminNewsPage,
  type AdminNewsStory,
  type NewsLang,
  type NewsText,
} from "@bseva/config";
import { ArrowLeft, ImagePlus, Pin, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import AdminLayout from "@/components/AdminLayout";
import AdminPageHeader from "@/components/AdminPageHeader";
import { AdminPager, DEFAULT_PAGE_SIZE } from "@/components/AdminPager";
import NewsCard from "@/components/news/NewsCard";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAdminCan } from "@/hooks/useAdminPermissions";
import { api, apiErrorInfo, mediaSrc, uploadNewsImage } from "@/lib/api";
import { formatDisplayDateTime } from "@/lib/formatDate";
import { useNewsTime } from "@/lib/news";
import { cn } from "@/lib/utils";

type Draft = { story: AdminNewsStory | null; text: NewsText; first: boolean };

const headline = (s: NewsText) => newsTextFor(s, "en").title || NEWS_LANGS.map((l) => s[`title_${l}`]).find(Boolean) || "Untitled";

function LangTabs({ value, onChange, text, label }: { value: NewsLang; onChange: (l: NewsLang) => void; text: NewsText; label: string }) {
  const written = newsLangsWritten(text);
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v as NewsLang)}>
      <TabsList aria-label={label}>
        {NEWS_LANGS.map((l) => (
          <TabsTrigger key={l} value={l}>
            {NEWS_LANG_LABELS[l]}
            <span aria-hidden className={cn("h-2 w-2 rounded-full", written.includes(l) ? "bg-green-600" : "border border-current opacity-50")} />
            <span className="sr-only">{written.includes(l) ? "written" : "not written"}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

/** The story as a phone shows it, in the chosen language. */
function PhonePreview({ text, imageUrl, publishedAt }: { text: NewsText; imageUrl: string | null; publishedAt: string | null }) {
  const [lang, setLang] = useState<NewsLang>("en");
  const timeText = useNewsTime();
  const shown = newsTextFor(text, lang);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">Phone Preview</p>
        <LangTabs value={lang} onChange={setLang} text={text} label="Preview language" />
      </div>
      <div className="relative z-[6] mx-auto h-[40rem] w-full max-w-[21rem] overflow-hidden rounded-[2rem] border-[0.5rem] border-[#1A2B4A] bg-card shadow-lg dark:border-[#33476B]">
        <NewsCard
          wide={false}
          eager
          story={{ ...shown, title: shown.title || "Headline", body: shown.body || "The story shows here as you write.", image_url: imageUrl }}
          time={timeText(publishedAt)}
          position="1 of 1"
        />
      </div>
      {shown.lang !== lang ? (
        <p className="text-center text-xs text-muted-foreground">
          Nothing written in {NEWS_LANG_LABELS[lang]}, so these readers see the {NEWS_LANG_LABELS[shown.lang]} story.
        </p>
      ) : null}
    </div>
  );
}

function Editor({ initial, canManage, onClose, onDelete }: { initial: Draft; canManage: boolean; onClose: () => void; onDelete: (s: AdminNewsStory) => void }) {
  const [story, setStory] = useState(initial.story);
  const [text, setText] = useState(initial.text);
  const [first, setFirst] = useState(initial.first);
  const [lang, setLang] = useState<NewsLang>("en");
  const [file, setFile] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const live = story?.status === "published";

  const localUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => void (localUrl && URL.revokeObjectURL(localUrl)), [localUrl]);
  const imageUrl = localUrl ?? (removeImage ? null : (story?.image_url ?? null));

  async function save(publish: boolean) {
    const problem = newsFormError(text, publish || live);
    if (problem) return void toast.error(problem);
    setBusy(true);
    // Each step's answer is kept, so trying again after a failed upload does not create a second story.
    let current = story;
    const keep = (s: AdminNewsStory) => setStory((current = s));
    try {
      keep(await api<AdminNewsStory>(current ? `/admin/news/${current.id}` : "/admin/news", { method: current ? "PUT" : "POST", body: JSON.stringify(text) }));
      if (file) {
        keep(await uploadNewsImage(current!.id, file));
        setFile(null);
      } else if (removeImage && current!.image_url) {
        keep(await api<AdminNewsStory>(`/admin/news/${current!.id}/image`, { method: "DELETE" }));
      }
      setRemoveImage(false);
      if (publish) keep(await api<AdminNewsStory>(`/admin/news/${current!.id}/publish`, { method: "POST", body: JSON.stringify({ pin: first }) }));
      else if (live && first !== current!.pinned) keep(await api<AdminNewsStory>(`/admin/news/${current!.id}/${first ? "pin" : "unpin"}`, { method: "POST" }));
      toast.success(publish ? "Published" : live ? "Saved. Readers see the change within a minute or two" : "Saved as draft");
      if (publish) onClose();
    } catch (err) {
      toast.error(apiErrorInfo(err).message);
    } finally {
      setBusy(false);
    }
  }

  async function unpublish() {
    setBusy(true);
    try {
      setStory(await api<AdminNewsStory>(`/admin/news/${story!.id}/unpublish`, { method: "POST" }));
      setFirst(false);
      toast.success("Taken down. It is a draft now");
    } catch (err) {
      toast.error(apiErrorInfo(err).message);
    } finally {
      setBusy(false);
    }
  }

  const count = (part: "title" | "body") => {
    const n = text[`${part}_${lang}`].trim().length;
    return <span className={cn("text-xs", n > NEWS_LIMITS[part] ? "font-bold text-destructive" : "text-muted-foreground")}>{n}/{NEWS_LIMITS[part]}</span>;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          <ArrowLeft size="1rem" className="mr-1" /> All News
        </Button>
        {live ? <Badge>Published</Badge> : <Badge variant="secondary">{story ? "Draft" : "New"}</Badge>}
        {story?.pinned ? <Badge variant="outline">First Card</Badge> : null}
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <fieldset disabled={!canManage || busy} className="min-w-0 space-y-4 rounded-lg border p-4">
          <LangTabs value={lang} onChange={setLang} text={text} label="Story language" />
          <div className="space-y-1.5">
            <div className="flex items-end justify-between">
              <Label htmlFor="news-title">Headline ({NEWS_LANG_LABELS[lang]})</Label>
              {count("title")}
            </div>
            <Input id="news-title" lang={lang} value={text[`title_${lang}`]} onChange={(e) => setText({ ...text, [`title_${lang}`]: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-end justify-between">
              <Label htmlFor="news-body">Story ({NEWS_LANG_LABELS[lang]})</Label>
              {count("body")}
            </div>
            <Textarea id="news-body" lang={lang} rows={7} value={text[`body_${lang}`]} onChange={(e) => setText({ ...text, [`body_${lang}`]: e.target.value })} />
            <p className="text-xs text-muted-foreground">
              One short paragraph. One language is enough: other readers see English first, then Telugu, then Hindi.
            </p>
          </div>
          <div className="space-y-2">
            <Label>Photo</Label>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => picker.current?.click()}>
                <ImagePlus size="1rem" className="mr-1.5" /> {imageUrl ? "Change Photo" : "Add Photo"}
              </Button>
              {imageUrl ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => { setFile(null); setRemoveImage(true); }}>
                  Remove Photo
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">JPG, PNG or WebP up to 8 MB. It is made small automatically. With no photo, the B-Seva logo shows.</p>
            <input
              ref={picker}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              aria-label="Photo"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                if (f.size > 8 * 1024 * 1024) return void toast.error("The photo must be under 8 MB");
                setFile(f);
                setRemoveImage(false);
              }}
            />
          </div>
          <div className="flex items-center gap-3 rounded-lg bg-muted/40 p-3">
            <Switch id="news-first" checked={first} onCheckedChange={setFirst} />
            <Label htmlFor="news-first" className="leading-snug">
              Show as the first card, before all other news
            </Label>
          </div>
          {canManage ? (
            <div className="flex flex-wrap gap-2 border-t pt-4">
              {live ? (
                <>
                  <Button type="button" onClick={() => void save(false)}>{busy ? "Saving…" : "Save Changes"}</Button>
                  <Button type="button" variant="outline" onClick={() => void unpublish()}>Unpublish</Button>
                </>
              ) : (
                <>
                  <Button type="button" onClick={() => void save(true)}>{busy ? "Saving…" : "Publish"}</Button>
                  <Button type="button" variant="outline" onClick={() => void save(false)}>Save Draft</Button>
                </>
              )}
              {story ? (
                <Button type="button" variant="ghost" className="ml-auto text-destructive" onClick={() => onDelete(story)}>
                  <Trash2 size="1rem" className="mr-1.5" /> Delete
                </Button>
              ) : null}
            </div>
          ) : null}
        </fieldset>
        <PhonePreview text={text} imageUrl={imageUrl} publishedAt={story?.published_at ?? null} />
      </div>
    </div>
  );
}

export default function NewsAdmin() {
  const { can } = useAdminCan();
  const canManage = can("manage_news");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [status, setStatus] = useState("");
  const [data, setData] = useState<AdminNewsPage | null>(null);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<AdminNewsStory | null>(null);

  const load = useCallback(async () => {
    try {
      const out = await api<AdminNewsPage>(`/admin/news?page=${page}&limit=${pageSize}${status ? `&status=${status}` : ""}`);
      setData(out);
      if (page > out.pages) setPage(out.pages);
    } catch (err) {
      toast.error(apiErrorInfo(err).message);
    }
  }, [page, pageSize, status]);

  useEffect(() => void load(), [load]);

  async function act(s: AdminNewsStory, action: "publish" | "unpublish" | "pin" | "unpin", done: string) {
    try {
      await api(`/admin/news/${s.id}/${action}`, { method: "POST" });
      toast.success(done);
      await load();
    } catch (err) {
      toast.error(apiErrorInfo(err).message);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await api(`/admin/news/${deleting.id}`, { method: "DELETE" });
      toast.success("Story deleted");
      setEditing(null);
      await load();
    } catch (err) {
      toast.error(apiErrorInfo(err).message);
    } finally {
      setDeleting(null);
    }
  }

  return (
    <AdminLayout>
      {editing ? (
        <Editor
          key={editing.story?.id ?? "new"}
          initial={editing}
          canManage={canManage}
          onDelete={setDeleting}
          onClose={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : (
        <>
          <AdminPageHeader
            description="Short devotional news for the website and the apps. Readers see the newest first."
            actions={
              canManage ? (
                <Button onClick={() => setEditing({ story: null, text: EMPTY_NEWS_TEXT, first: false })}>
                  <Plus size="1rem" className="mr-1.5" /> Write News
                </Button>
              ) : null
            }
          />
          {data && data.pinned_id === null && canManage ? (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed p-4">
              <p className="text-sm">
                <strong>No first card yet.</strong> Readers can see a B-Seva card before the news. We wrote a starting text for you.
              </p>
              <Button variant="outline" onClick={() => setEditing({ story: null, text: NEWS_WELCOME_TEXT, first: true })}>
                Create First Card
              </Button>
            </div>
          ) : null}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <Tabs value={status || "all"} onValueChange={(v) => { setStatus(v === "all" ? "" : v); setPage(1); }}>
              <TabsList aria-label="Filter by status">
                <TabsTrigger value="all">All</TabsTrigger>
                <TabsTrigger value="published">Published</TabsTrigger>
                <TabsTrigger value="draft">Drafts</TabsTrigger>
              </TabsList>
            </Tabs>
            {data ? (
              <AdminPager page={page} pages={data.pages} total={data.total} pageSize={pageSize} onPage={setPage} sizeLabel="Stories / Page" onPageSize={(n) => { setPageSize(n); setPage(1); }} />
            ) : null}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Story</TableHead>
                <TableHead>Languages</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Published</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data?.items.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="max-w-[24rem]">
                    <button type="button" className="flex items-center gap-3 text-left" onClick={() => setEditing({ story: s, text: newsText(s), first: s.pinned })}>
                      <img src={mediaSrc(s.image_url) || "/bseva-mark.png"} alt="" loading="lazy" className={cn("h-12 w-16 shrink-0 rounded border", s.image_url ? "object-cover" : "bg-[#FFF8E7] object-contain p-1")} />
                      <span className="line-clamp-2 whitespace-normal font-semibold hover:text-primary">{headline(s)}</span>
                    </button>
                  </TableCell>
                  <TableCell>{newsLangsWritten(newsText(s)).map((l) => NEWS_LANG_LABELS[l]).join(", ") || "—"}</TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      {s.status === "published" ? <Badge>Published</Badge> : <Badge variant="secondary">Draft</Badge>}
                      {s.pinned ? <Badge variant="outline"><Pin size="0.75rem" className="mr-1" />First Card</Badge> : null}
                    </span>
                  </TableCell>
                  <TableCell>{s.published_at ? formatDisplayDateTime(s.published_at) : "—"}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => setEditing({ story: s, text: newsText(s), first: s.pinned })}>
                        {canManage ? "Edit" : "View"}
                      </Button>
                      {canManage ? (
                        <>
                          {s.status === "published" ? (
                            <>
                              <Button size="sm" variant="ghost" onClick={() => void act(s, s.pinned ? "unpin" : "pin", s.pinned ? "No longer the first card" : "This is the first card now")}>
                                {s.pinned ? "Unset First" : "Set First"}
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => void act(s, "unpublish", "Taken down. It is a draft now")}>Unpublish</Button>
                            </>
                          ) : (
                            <Button size="sm" onClick={() => void act(s, "publish", "Published")}>Publish</Button>
                          )}
                          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleting(s)} aria-label={`Delete ${headline(s)}`}>
                            <Trash2 size="1rem" />
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {data && !data.items.length ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">No stories here yet.</TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </>
      )}
      <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this story?</AlertDialogTitle>
            <AlertDialogDescription>“{deleting ? headline(deleting) : ""}” and its photo are removed for ever.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" onClick={() => void confirmDelete()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminLayout>
  );
}
