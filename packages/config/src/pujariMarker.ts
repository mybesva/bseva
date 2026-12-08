/**
 * The pujari's live-location marker on the tracking map (web and mobile): a pujari in saffron on a navy scooter
 * inside a cream badge with a navy and orange ring, and a navy "Pujari" tag. Replaces the plain "P" pin.
 *
 * Google Maps takes it as an image icon: icon: { url: PUJARI_MARKER_URL, scaledSize: Size(W, H), anchor: Point(AX, AY) }.
 * The anchor is the tip of the little pointer under the badge, which sits on the pujari's position.
 */
export const PUJARI_MARKER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-54 -54 108 146" width="108" height="146">
<circle r="50" fill="#1B2A49"/><circle r="45" fill="#FF7A00"/><circle r="39" fill="#FFF7E8"/>
<circle cx="-18" cy="20" r="9" fill="#1B2A49"/><circle cx="-18" cy="20" r="4" fill="#FFF7E8"/>
<circle cx="20" cy="20" r="9" fill="#1B2A49"/><circle cx="20" cy="20" r="4" fill="#FFF7E8"/>
<path d="M-28 14 C-26 6 -18 4 -8 6 L6 6 L14 -6 L22 -6 L30 12 C30 16 26 17 22 16 L-24 16 C-27 16 -28 15 -28 14Z" fill="#1B2A49"/>
<path d="M22 -6 L18 -18" stroke="#1B2A49" stroke-width="4" stroke-linecap="round"/>
<path d="M14 -20 L24 -20" stroke="#1B2A49" stroke-width="4" stroke-linecap="round"/>
<circle cx="28" cy="2" r="3" fill="#FAC775"/>
<path d="M-12 8 L-4 -16 L8 -16 L12 4 Z" fill="#FF7A00" stroke="#B85A08" stroke-width="1.5" stroke-linejoin="round"/>
<path d="M-12 8 L4 8 L12 14" stroke="#FFF7E8" stroke-width="5" stroke-linecap="round" fill="none"/>
<path d="M6 -13 L18 -19" stroke="#FF7A00" stroke-width="5" stroke-linecap="round"/>
<circle cx="2" cy="-25" r="9" fill="#C98B5E" stroke="#8A5A36" stroke-width="1.2"/>
<path d="M-1 -34 Q1 -42 5 -37" stroke="#1B2A49" stroke-width="2.4" fill="none" stroke-linecap="round"/>
<path d="M-3 -29 L7 -29" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"/>
<path d="M2 -28 L2 -23" stroke="#E24B4A" stroke-width="1.8" stroke-linecap="round"/>
<path d="M-8 49 L0 59 L8 49Z" fill="#1B2A49"/>
<rect x="-50" y="60" width="100" height="30" rx="15" fill="#1B2A49" stroke="#FF7A00" stroke-width="3"/>
<text x="0" y="81" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="19" font-weight="700" fill="#FFFFFF">Pujari</text>
</svg>`;

/** data: URL for the marker image. */
export const PUJARI_MARKER_URL = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(PUJARI_MARKER_SVG)}`;

/** Drawn size on the map (keeps the 108x146 shape) and the anchor (pointer tip) in those pixels. */
export const PUJARI_MARKER_SIZE = { width: 60, height: 81 } as const;
export const PUJARI_MARKER_ANCHOR = { x: 30, y: Math.round(((59 + 54) / 146) * 81) } as const;
