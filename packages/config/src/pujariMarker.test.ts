import { describe, expect, it } from "vitest";
import { PUJARI_MARKER_ANCHOR, PUJARI_MARKER_SIZE, PUJARI_MARKER_SVG, PUJARI_MARKER_URL } from "./pujariMarker";

describe("pujari map marker", () => {
  it("is a self-contained SVG data URL with the generic Pujari label (never a real name)", () => {
    expect(PUJARI_MARKER_URL.startsWith("data:image/svg+xml;charset=UTF-8,")).toBe(true);
    expect(decodeURIComponent(PUJARI_MARKER_URL.split(",")[1])).toBe(PUJARI_MARKER_SVG);
    expect(PUJARI_MARKER_SVG).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(PUJARI_MARKER_SVG).toContain(">Pujari</text>");
    expect(PUJARI_MARKER_SVG).toContain('fill="#FFFFFF">Pujari');
  });

  it("keeps the image's shape and anchors on the pointer tip, inside the image", () => {
    expect(PUJARI_MARKER_SIZE.width / PUJARI_MARKER_SIZE.height).toBeCloseTo(108 / 146, 2);
    expect(PUJARI_MARKER_ANCHOR.x).toBe(PUJARI_MARKER_SIZE.width / 2);
    expect(PUJARI_MARKER_ANCHOR.y).toBeGreaterThan(PUJARI_MARKER_SIZE.height / 2);
    expect(PUJARI_MARKER_ANCHOR.y).toBeLessThan(PUJARI_MARKER_SIZE.height);
  });
});
