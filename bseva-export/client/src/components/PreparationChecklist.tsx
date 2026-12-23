import { useMemo, useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { useI18n } from "@/i18n/I18nProvider";
import {
  normalizePreparationSections,
  PREPARATION_SECTION_KEYS,
  type BookingPreparation,
  type PreparationItem,
} from "@bseva/types";

export type PrepItem = PreparationItem;
export type PreparationView = BookingPreparation;

function itemLabel(it: PrepItem): string {
  if (it.label) return it.label;
  if (it.name && it.quantity != null) {
    return `${it.name} — ${it.quantity}${it.unit ? ` ${it.unit}` : ""}`;
  }
  return it.name || "Item";
}

export default function PreparationChecklist({
  preparation,
  title,
  interactive = false,
  compact = false,
  packageType,
}: {
  preparation?: PreparationView | null;
  title?: string;
  /** Customer booking recap is read-only by default (no checkboxes). */
  interactive?: boolean;
  compact?: boolean;
  /** Pujari view: the booked package, named in the line that says they bring the samagri. */
  packageType?: string | null;
}) {
  const { t } = useI18n();
  const resolvedTitle = title || t("web.preparation.title");
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const selections = preparation?.selections || preparation?.selected_addons || [];

  const forPujari = preparation?.audience === "pujari";

  const sections = useMemo(() => {
    if (!preparation?.verified) return [];
    const normalized = normalizePreparationSections(preparation);
    return PREPARATION_SECTION_KEYS.map((key) => ({
      key,
      title: t(
        forPujari && key === "included_bseva"
          ? "pujari.booking.bringWithYou"
          : `web.preparation.section.${key}`,
      ),
      items: normalized[key],
    })).filter((s) => s.items.length > 0);
  }, [preparation, forPujari, t]);

  if (!preparation) return null;

  const pujariBrings =
    selections.some((s) => s.selected && s.key === "samagri") && sections.some((s) => s.key === "included_bseva");
  const otherExtras = selections.filter((s) => s.selected && s.key !== "samagri");

  if (!preparation.verified) {
    return (
      <div className={compact ?"space-y-1" :"rounded-lg border p-4 space-y-2"}>
        <h3 className="font-semibold">{resolvedTitle}</h3>
        <p className="text-sm text-muted-foreground">
          {preparation.pending_message || t("web.preparation.pending")}
        </p>
        {preparation.disclaimer && (
          <p className="text-xs text-muted-foreground">{preparation.disclaimer}</p>
        )}
      </div>
    );
  }

  return (
    <div className={compact ?"space-y-3" :"rounded-lg border p-4 space-y-4"}>
      <div>
        <h3 className="font-semibold">{resolvedTitle}</h3>
        {preparation.display_name && (
          <p className="text-sm text-muted-foreground">{preparation.display_name}</p>
        )}
      </div>

      {(preparation.preparation_notes || preparation.special_instructions) && (
        <div className="text-sm space-y-1">
          {preparation.preparation_notes && <p>{preparation.preparation_notes}</p>}
          {preparation.special_instructions && (
            <p className="text-muted-foreground">{preparation.special_instructions}</p>
          )}
        </div>
      )}

      {forPujari ? (
        pujariBrings || otherExtras.length ? (
          <div className="rounded-md bg-secondary/30 px-3 py-2 text-sm font-medium space-y-1">
            {pujariBrings ? (
              <p>{t(packageType === "premium" ? "pujari.booking.premiumBring" : "pujari.booking.kitBring")}</p>
            ) : null}
            {otherExtras.length ? (
              <p>{t("pujari.booking.alsoIncluded", { items: otherExtras.map((s) => t(`booking.${s.key}`)).join(", ") })}</p>
            ) : null}
          </div>
        ) : null
      ) : selections.some((selection) => selection.selected) ? (
        <div className="rounded-md bg-secondary/30 px-3 py-2 text-sm">
          <span className="font-semibold">{t("web.preparation.selections")}: </span>
          {selections
            .filter((selection) => selection.selected)
            .map((selection) => selection.label || t(`booking.${selection.key || ""}`))
            .join(" · ")}
        </div>
      ) : null}

      {typeof preparation.kit_note === "string" && preparation.kit_note ? (
        <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm font-medium">
          {preparation.kit_note}
        </div>
      ) : null}

      {sections.map((sec) => (
        <div key={sec.key} className="space-y-2">
          <h4 className="text-sm font-semibold text-foreground">{sec.title}</h4>
          <ul className="space-y-2">
            {sec.items.map((it, i) => {
              const key = `${sec.key}-${i}-${it.name || itemLabel(it)}`;
              const label = itemLabel(it);
              return (
                <li key={key} className="flex gap-2 items-start text-sm">
                  {interactive ? (
                    <Checkbox
                      checked={!!checked[key]}
                      onCheckedChange={(v) =>
                        setChecked((prev) => ({ ...prev, [key]: !!v }))
                      }
                      className="mt-0.5"
                    />
                  ) : (
                    <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-muted-foreground/50 shrink-0" />
                  )}
                  <div>
                    <div>
                      {label}
                      {it.optional ? (
                        <span className="text-muted-foreground"> ({t("common.optional")})</span>
                      ) : null}
                    </div>
                    {it.notes && <div className="text-xs text-muted-foreground">{it.notes}</div>}
                  </div>
                </li>
              );
            })}
          </ul>
          {sec.key === "prasadam" && preparation.prasadam_notes && (
            <p className="text-xs text-muted-foreground">{preparation.prasadam_notes}</p>
          )}
          {sec.key === "home_venue" && preparation.venue_notes && (
            <p className="text-xs text-muted-foreground">{preparation.venue_notes}</p>
          )}
        </div>
      ))}

      {preparation.disclaimer && (
        <p className="text-xs text-muted-foreground border-t pt-2">{preparation.disclaimer}</p>
      )}
    </div>
  );
}
