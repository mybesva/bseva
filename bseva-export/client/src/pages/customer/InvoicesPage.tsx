import { useEffect, useState } from "react";
import { CustomerPortal } from "@/components/RolePortals";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api, apiBase, downloadInvoicePdf, getToken, rupees } from "@/lib/api";
import { formatDisplayDateTime } from "@/lib/formatDate";
import { useI18n } from "@/i18n/I18nProvider";
import { toast } from "sonner";
import { displayTokenLabel } from "@bseva/config";

// Same names as the app's Invoices screen: a tax invoice, and the refund note issued when a booking is refunded.
const INVOICE_TYPE_LABELS: Record<string, string> = {
  customer: "invoice.typeCustomer",
  credit_note: "mobile.invoiceTypeCreditNote",
  settlement: "mobile.invoiceTypeSettlement",
};

export default function CustomerInvoicesPage() {
  const { t } = useI18n();
  const [rows, setRows] = useState<any[]>([]);

  function invoiceTypeLabel(type: unknown) {
    const key = INVOICE_TYPE_LABELS[String(type || "")];
    return key ? t(key) : displayTokenLabel(String(type || ""));
  }

  useEffect(() => {
    api<any[]>("/invoices")
      .then(setRows)
      .catch((e) => toast.error(e.message));
  }, []);

  async function openHtml(inv: any) {
    try {
      const token = getToken();
      const res = await fetch(`${apiBase()}/api/v1/invoices/${inv.id}/html`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(await res.text());
      const html = await res.text();
      const w = window.open("", "_blank");
      if (!w) {
        toast.error(t("invoice.popupBlocked"));
        return;
      }
      w.document.write(html);
      w.document.close();
    } catch (e: any) {
      toast.error(e.message || t("invoice.openFailed"));
    }
  }

  return (
    <CustomerPortal>
      <h1 className="text-h1 mb-4">{t("invoice.title")}</h1>
      <div className="space-y-3 max-w-2xl">
        {rows.length === 0 && <p className="text-sm text-muted-foreground">{t("invoice.empty")}</p>}
        {rows.map((inv) => (
          <Card key={inv.id}>
            <CardHeader className="py-3">
              <CardTitle className="text-base flex justify-between gap-2">
                <span>{inv.invoice_number}</span>
                <span>{rupees(inv.total_paise)}</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground space-y-2">
              <div>
                {t("invoice.type")}: {invoiceTypeLabel(inv.invoice_type)}
              </div>
              <div>
                {t("invoice.created")}: {formatDisplayDateTime(inv.created_at)}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => void openHtml(inv)}>
                  {t("invoice.viewPrint")}
                </Button>
                <Button
                  size="sm"
                  onClick={() => void downloadInvoicePdf(inv.id).catch((e) => toast.error(e.message))}
                >
                  {t("invoice.downloadPdf")}
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </CustomerPortal>
  );
}
