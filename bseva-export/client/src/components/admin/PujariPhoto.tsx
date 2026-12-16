import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { staffPujariPhotoUrl } from "@/lib/api";

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "P";
}

/** The pujari's profile photo for Admin and Head Pujari. Click it to see it large on the same page.
 *  Without an uploaded photo it shows the pujari's initials. */
export default function PujariPhoto({
  pujariId,
  name,
  hasPhoto,
  base = "/admin/pujaris",
}: {
  pujariId: string;
  name: string;
  hasPhoto: boolean;
  base?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    let current: string | null = null;
    setUrl(null);
    if (hasPhoto) {
      staffPujariPhotoUrl(pujariId, base)
        .then((u) => {
          current = u;
          if (alive) setUrl(u);
          else if (u) URL.revokeObjectURL(u);
        })
        .catch(() => alive && setUrl(null));
    }
    return () => {
      alive = false;
      if (current) URL.revokeObjectURL(current);
    };
  }, [pujariId, base, hasPhoto]);

  if (!url) {
    return (
      <div
        className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full border-2 border-border bg-muted text-2xl font-semibold text-muted-foreground"
        title="No profile photo uploaded"
        aria-label={`${name}: no profile photo uploaded`}
        data-testid="pujari-photo-initials"
      >
        {initials(name)}
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="h-20 w-20 shrink-0 cursor-zoom-in overflow-hidden rounded-full border-2 border-primary/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        title="View photo"
        aria-label={`View ${name}'s profile photo`}
        data-testid="pujari-photo"
      >
        <img src={url} alt={`${name} profile photo`} className="h-full w-full object-cover" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl p-4">
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription className="sr-only">Profile photo</DialogDescription>
          <img
            src={url}
            alt={`${name} profile photo`}
            className="max-h-[75vh] w-full rounded-lg object-contain"
            data-testid="pujari-photo-large"
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
