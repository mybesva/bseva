import { downloadAuthorizedPdf, fetchPdfBlob } from "@/lib/api";

/** A puja name in another script has nothing usable in a file name, so the plain name is kept. */
const fileName = (name: string) =>
  ["BSeva-Samagri", name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")].filter(Boolean).join("-") + ".pdf";
const bookingPath = (bookingId: string) => `/bookings/${encodeURIComponent(bookingId)}/samagri-list/pdf`;

export async function downloadSamagriListForBooking(bookingId: string, bookingNumber?: string | null) {
  await downloadAuthorizedPdf(bookingPath(bookingId), fileName(bookingNumber || bookingId));
}

/** Before booking: the puja's complete list, for a customer who arranges the samagri themselves. */
export async function downloadSamagriListForService(serviceId: string, pujaName: string) {
  await downloadAuthorizedPdf(`/services/${encodeURIComponent(serviceId)}/samagri-list/pdf`, fileName(pujaName));
}

/** Opens the PDF in a new tab, where the browser's own viewer prints it. */
export async function printSamagriListForBooking(bookingId: string, popupBlocked: string) {
  // Opened before the download: browsers block a tab that is opened later than the click.
  const tab = window.open("", "_blank");
  if (!tab) throw new Error(popupBlocked);
  try {
    tab.location.href = URL.createObjectURL(await fetchPdfBlob(bookingPath(bookingId)));
  } catch (e) {
    tab.close();
    throw e;
  }
}
