import { sectionsDraft, toggleSectionAdmin, type SectionsDraft, type SectionsOverview } from "@bseva/config";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import AdminLayout from "@/components/AdminLayout";
import AdminPageHeader from "@/components/AdminPageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, apiErrorInfo } from "@/lib/api";

const WHO = {
  news: "Customers and pujaris in the app, and everyone on the website",
  food: "Customers in the app",
};

function SectionsPage() {
  const [data, setData] = useState<SectionsOverview | null>(null);
  const [draft, setDraft] = useState<SectionsDraft | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const keep = (o: SectionsOverview) => {
    setData(o);
    setDraft(sectionsDraft(o));
  };
  useEffect(() => {
    api<SectionsOverview>("/admin/sections").then(keep).catch((e) => void toast.error(apiErrorInfo(e).message));
  }, []);
  if (!data || !draft) return null;
  const changed = JSON.stringify(draft) !== JSON.stringify(sectionsDraft(data));

  async function save() {
    setBusy(true);
    try {
      keep(await api<SectionsOverview>("/admin/sections", { method: "PUT", body: JSON.stringify({ ...draft, code }) }));
      toast.success("Saved");
    } catch (e) {
      toast.error(apiErrorInfo(e).message);
    } finally {
      setCode("");
      setBusy(false);
    }
  }

  return (
    <div className="max-w-4xl space-y-4">
      <AdminPageHeader description="Show or hide News and Food, and choose which Super Admins can open them. Only you can see this page." />
      <div className="grid gap-4 sm:grid-cols-2">
        {data.sections.map(({ key, label }) => (
          <section key={key} className="space-y-2 rounded-lg border p-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-bold">{label}</h2>
              <Badge variant={draft[key].live ? "default" : "secondary"}>{draft[key].live ? "Live" : "Hidden"}</Badge>
            </div>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor={`live-${key}`}>Live for users</Label>
              <Switch
                id={`live-${key}`}
                checked={draft[key].live}
                onCheckedChange={(live) => setDraft({ ...draft, [key]: { ...draft[key], live } })}
              />
            </div>
            <p className="text-sm text-muted-foreground">Who sees it when live: {WHO[key]}.</p>
            {key === "food" && draft.food.live && !data.food_commission_set ? (
              <p className="text-sm font-semibold text-destructive">Set the commission on the Food page too. Until then customers cannot order.</p>
            ) : null}
          </section>
        ))}
      </div>

      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="text-lg font-bold">Super Admins with access</h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Super Admin</TableHead>
              {data.sections.map((s) => <TableHead key={s.key} className="w-24 text-center">{s.label}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.admins.map((a) => (
              <TableRow key={a.id}>
                <TableCell>
                  <p className="font-semibold">{a.name} {a.is_owner ? <Badge variant="outline">You</Badge> : null}</p>
                  <p className="text-xs text-muted-foreground">{a.email}</p>
                </TableCell>
                {data.sections.map((s) => (
                  <TableCell key={s.key} className="text-center">
                    <Checkbox
                      aria-label={`${s.label} for ${a.name}`}
                      disabled={a.is_owner}
                      checked={a.is_owner || draft[s.key].admins.includes(a.id)}
                      onCheckedChange={() => setDraft(toggleSectionAdmin(draft, s.key, a.id))}
                    />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="text-xs text-muted-foreground">Other Super Admins do not see News or Food at all until you tick them here.</p>
      </section>

      <section className="space-y-2 rounded-lg border p-4">
        {data.authenticator_ready ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Label htmlFor="section-code">6-digit code from your authenticator app</Label>
            <div className="flex gap-2">
              <Input
                id="section-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                className="w-36"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              />
              <Button type="submit" disabled={busy || !changed || code.length !== 6}>{busy ? "Saving…" : "Save Changes"}</Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {changed ? "You have changes that are not saved yet." : "Change something above, then enter the code to save it."} Each code works once.
            </p>
          </form>
        ) : (
          <p className="text-sm font-semibold">Set up your authenticator app first: sign out, then sign in again. Nothing can be changed here without it.</p>
        )}
      </section>
    </div>
  );
}

export default function SectionsAdmin() {
  return (
    <AdminLayout>
      <SectionsPage />
    </AdminLayout>
  );
}
