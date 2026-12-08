/**
 * Missing pujari profile fields (the backend's `missing_fields`, same rules as the verification submit check)
 * mapped to translation keys, so web, app and admin show the same names in the user's language.
 */
export const PUJARI_MISSING_LABEL_KEYS: Record<string, string> = {
  first_name: "auth.firstName",
  last_name: "auth.lastName",
  mobile_number: "pujari.mobile",
  date_of_birth: "pujari.dob",
  gotra: "pujari.gotra",
  pravara: "pujari.pravara",
  profile_photo_path: "pujari.missing.photo",
  address_line1: "address.line1",
  city: "address.city",
  state: "address.state",
  pincode: "address.pincode",
  latitude: "web.address.mapLocation",
  longitude: "web.address.mapLocation",
  sampradaya: "pujari.sampradaya",
  qualification_year: "pujari.year",
  experience_years: "pujari.experience",
  languages: "pujari.public.languages",
  // Required documents (10% of the completion): Aadhaar always, the driving licence when they have one.
  identity_document: "pujari.missing.aadhaar",
  driving_licence_document: "pujari.missing.drivingLicence",
};

/** Translation keys for the missing fields, in order, without repeats (latitude + longitude = one map item). */
export function pujariMissingLabelKeys(missing: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const field of missing || []) {
    const key = PUJARI_MISSING_LABEL_KEYS[field];
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

/** Whether a form field should be marked red: it is one of the backend's missing fields. */
export function isPujariFieldMissing(missing: readonly string[] | null | undefined, field: string): boolean {
  return Boolean(missing?.includes(field));
}
