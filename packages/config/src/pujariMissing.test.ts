import { describe, expect, it } from "vitest";
import { isPujariFieldMissing, PUJARI_MISSING_LABEL_KEYS, pujariMissingLabelKeys } from "./pujariMissing";

describe("pujariMissingLabelKeys", () => {
  it("maps fields to translation keys in order and merges the two map coordinates", () => {
    expect(pujariMissingLabelKeys(["gotra", "latitude", "longitude", "pincode"])).toEqual([
      "pujari.gotra",
      "web.address.mapLocation",
      "address.pincode",
    ]);
  });
  it("ignores unknown fields and empty input", () => {
    expect(pujariMissingLabelKeys(["something_new"])).toEqual([]);
    expect(pujariMissingLabelKeys(undefined)).toEqual([]);
  });
  it("covers every field the backend can report", () => {
    const backend = [
      "first_name", "last_name", "mobile_number", "date_of_birth", "gotra", "pravara", "profile_photo_path",
      "address_line1", "city", "state", "pincode", "latitude", "longitude", "sampradaya",
      "qualification_year", "experience_years", "languages", "identity_document", "driving_licence_document",
    ];
    for (const field of backend) expect(PUJARI_MISSING_LABEL_KEYS[field]).toBeTruthy();
  });
  it("names the missing documents", () => {
    expect(pujariMissingLabelKeys(["identity_document", "driving_licence_document"])).toEqual([
      "pujari.missing.aadhaar",
      "pujari.missing.drivingLicence",
    ]);
  });
  it("tells whether a field is missing", () => {
    expect(isPujariFieldMissing(["gotra"], "gotra")).toBe(true);
    expect(isPujariFieldMissing(["gotra"], "pravara")).toBe(false);
    expect(isPujariFieldMissing(null, "gotra")).toBe(false);
  });
});
