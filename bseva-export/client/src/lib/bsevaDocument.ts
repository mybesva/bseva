/** BSeva details printed on browser-made pages. PDFs come from the server (backend/app/document_brand.py). */
export const BSEVA_BRAND = "BSeva";
export const BSEVA_FOOTER_LOCKUP = "BSeva — Book, Believe, Bless";
export const BSEVA_EMAIL = "support@b-seva.com";
export const BSEVA_WEBSITE = "www.b-seva.com";

export type BSevaDocumentCompany = {
  legalName?: string;
  brandName?: string;
  address?: string;
  state?: string;
  pincode?: string;
  email?: string;
  phone?: string;
  website?: string;
  gstin?: string;
  logoSrc?: string;
};

export function contactLine(company?: BSevaDocumentCompany) {
  const parts = [
    company?.legalName || BSEVA_BRAND,
    company?.email || BSEVA_EMAIL,
    company?.phone,
    company?.website || BSEVA_WEBSITE,
  ].filter(Boolean);
  return parts.join("  ·  ");
}
