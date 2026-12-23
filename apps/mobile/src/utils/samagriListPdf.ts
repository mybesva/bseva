import { cacheAuthorizedPdf, downloadAuthorizedPdf, shareCachedPdf, type SavedPdf } from "@/utils/documentPdf";

export type SamagriPdf = { path: string; fileName: string };

function samagriPdf(path: string, name: string): SamagriPdf {
  return { path: `/api/v1${path}`, fileName: `BSeva-Samagri-${name.replace(/[^A-Za-z0-9.-]+/g, "-")}.pdf` };
}

/** Before booking: the puja's complete list. */
export function serviceSamagriPdf(service: { id: string; slug: string }): SamagriPdf {
  return samagriPdf(`/services/${service.id}/samagri-list/pdf`, service.slug);
}

export function bookingSamagriPdf(booking: { id: string; booking_number?: string | null }): SamagriPdf {
  return samagriPdf(`/bookings/${booking.id}/samagri-list/pdf`, booking.booking_number || booking.id);
}

/** Keep the list on the phone, the same way as invoices and receipts. */
export function downloadSamagriPdf(pdf: SamagriPdf): Promise<SavedPdf> {
  return downloadAuthorizedPdf(pdf.path, pdf.fileName);
}

export async function shareSamagriPdf(pdf: SamagriPdf): Promise<void> {
  await shareCachedPdf(await cacheAuthorizedPdf(pdf.path, pdf.fileName));
}
