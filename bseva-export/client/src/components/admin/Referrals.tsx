import { useState } from "react";
import { useLocation } from "wouter";
import { Users } from "lucide-react";
import { displayTokenLabel } from "@bseva/config";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

export type ReferralPerson = { id: string; public_id?: string | null; name?: string | null };
export type ReferredPerson = ReferralPerson & {
  referral_status?: string | null;
  verification_status?: string | null;
};
export type ReferralDetails = { referred_by: ReferralPerson | null; referred: ReferredPerson[] };

type Kind = "pujari" | "customer";
const noun = (kind: Kind, n: number) => `${n} ${kind === "pujari" ? "pujari" : "customer"}${n === 1 ? "" : "s"}`;

/** Status shown next to a referred person: pujari verification, otherwise the referral's own status. */
function referredStatus(p: ReferredPerson) {
  return displayTokenLabel(p.verification_status || p.referral_status, "");
}

function PersonName({ person, profilePath }: { person: ReferralPerson; profilePath?: (id: string) => string }) {
  const [, setLocation] = useLocation();
  const label = person.name || "Unnamed";
  if (!profilePath) return <span>{label}</span>;
  return (
    <button type="button" className="text-left text-primary hover:underline" onClick={() => setLocation(profilePath(person.id))}>
      {label}
    </button>
  );
}

const CHIP_CLASS =
  "mt-1 inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 font-sans text-[11px] font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200";

/**
 * "N referred" chip under an ID. Hover says who referred them. Click opens `detailHref` (the person's detail
 * page, scrolled to its referrals section) when there is one, otherwise a popover listing names and IDs.
 */
export function ReferralCountChip({
  userId,
  count,
  ownerName,
  kind,
  profilePath,
  detailHref,
}: {
  userId: string;
  count: number;
  ownerName?: string | null;
  kind: Kind;
  profilePath?: (id: string) => string;
  detailHref?: string;
}) {
  const [, setLocation] = useLocation();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ReferralDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!count) {
    return (
      <span className="mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-sans text-[11px] text-muted-foreground">
        0 referred
      </span>
    );
  }

  async function onOpenChange(next: boolean) {
    setOpen(next);
    if (next && !data) {
      setError(null);
      try {
        setData(await api<ReferralDetails>(`/admin/users/${userId}/referrals`));
      } catch (e: any) {
        setError(e?.message || "Couldn't load referrals");
      }
    }
  }

  const who = ownerName?.trim() || "them";
  if (detailHref) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={CHIP_CLASS}
            aria-label={`${noun(kind, count)} referred by ${who}`}
            onClick={() => setLocation(detailHref)}
          >
            <Users className="h-3 w-3" aria-hidden="true" />
            {count} referred
          </button>
        </TooltipTrigger>
        <TooltipContent>{`${noun(kind, count)} referred by ${who} · click to view`}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={CHIP_CLASS}
              aria-label={`${noun(kind, count)} referred by ${who}`}
            >
              <Users className="h-3 w-3" aria-hidden="true" />
              {count} referred
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        {!open && <TooltipContent>{`${noun(kind, count)} referred by ${who} · click to view`}</TooltipContent>}
      </Tooltip>
      <PopoverContent align="start" className="w-72 p-3 font-sans">
        <p className="mb-2 text-sm font-medium">{`${kind === "pujari" ? "Pujaris" : "Customers"} referred by ${who}`}</p>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        {!data && !error ? <p className="text-xs text-muted-foreground">Loading…</p> : null}
        {data ? <ReferredList people={data.referred} profilePath={profilePath} compact /> : null}
      </PopoverContent>
    </Popover>
  );
}

/** "Referred by" cell: referrer's name with their ID underneath, or a dash. */
export function ReferredByCell({ person, profilePath }: { person?: ReferralPerson | null; profilePath?: (id: string) => string }) {
  if (!person) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="min-w-[8rem] text-sm">
      <PersonName person={person} profilePath={profilePath} />
      <div className="font-mono text-xs text-muted-foreground">{person.public_id || "—"}</div>
    </div>
  );
}

function ReferredList({
  people,
  profilePath,
  compact = false,
}: {
  people: ReferredPerson[];
  profilePath?: (id: string) => string;
  compact?: boolean;
}) {
  if (!people.length) return <p className="text-xs text-muted-foreground">No referrals yet.</p>;
  return (
    <ul className={cn("divide-y text-sm", compact && "max-h-64 overflow-auto")}>
      {people.map((p) => (
        <li key={p.id} className="flex items-center justify-between gap-3 py-1.5">
          <div className="min-w-0">
            <PersonName person={p} profilePath={profilePath} />
            <div className="font-mono text-xs text-muted-foreground">{p.public_id || "—"}</div>
          </div>
          <span className="shrink-0 text-xs text-muted-foreground">{referredStatus(p)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Detail page section: who referred this person, and everyone they referred. */
export function ReferralsPanel({
  data,
  kind,
  profilePath,
  id,
  highlight = false,
}: {
  data: ReferralDetails | null | undefined;
  kind: Kind;
  profilePath?: (id: string) => string;
  id?: string;
  highlight?: boolean;
}) {
  const referred = data?.referred ?? [];
  return (
    <section
      id={id}
      className={cn(
        "scroll-mt-24 rounded-xl border bg-card p-4 transition-shadow duration-500",
        highlight && "ring-2 ring-primary ring-offset-2 ring-offset-background",
      )}
    >
      <h2 className="mb-3 text-base font-medium">Referrals</h2>
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="rounded-lg border p-4">
          <p className="text-xs text-muted-foreground">Referred by</p>
          <div className="mt-1">
            <ReferredByCell person={data?.referred_by} profilePath={profilePath} />
          </div>
        </div>
        <div className="rounded-lg border p-4">
          <p className="mb-1 text-xs text-muted-foreground">{`${kind === "pujari" ? "Pujaris" : "Customers"} referred (${referred.length})`}</p>
          <ReferredList people={referred} profilePath={profilePath} />
        </div>
      </div>
    </section>
  );
}
