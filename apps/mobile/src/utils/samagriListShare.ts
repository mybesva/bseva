import { cacheAuthorizedPdf, shareCachedPdf } from "@/utils/documentPdf";

/** The server's samagri PDF in the phone's share sheet, so it can be saved, printed or sent on. */
async function sharePdf(path: string, name: string): Promise<void> {
  const safe = name.replace(/[^A-Za-z0-9.-]+/g, "-");
  await shareCachedPdf(await cacheAuthorizedPdf(`/api/v1${path}`, `BSeva-Samagri-${safe}.pdf`));
}

/** Before booking: the puja's complete list. */
export function shareServiceSamagriList(service: { id: string; slug: string }): Promise<void> {
  return sharePdf(`/services/${service.id}/samagri-list/pdf`, service.slug);
}

export function shareBookingSamagriList(booking: { id: string; booking_number?: string | null }): Promise<void> {
  return sharePdf(`/bookings/${booking.id}/samagri-list/pdf`, booking.booking_number || booking.id);
}
