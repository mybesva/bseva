import { displayTokenLabel, formatIndianPhone, pujariMissingLabelKeys } from "@bseva/config";
import { translate } from "@bseva/locales";
import { useEffect, useState, type ReactNode } from "react";
import { Image, Modal, Pressable, StyleSheet, View } from "react-native";
import { AppText, Card, StatusBadge } from "@/components/ui";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

// Same detail sections as the web pujari page (PujariDetail.tsx), for Admin and Head Pujari.
// The Admin app keeps an identical copy at apps/admin-mobile/src/components/PujariProfileDetails.tsx.

type Profile = Record<string, any>;
type ImageSource = { uri: string; headers?: Record<string, string> };

const blank = (v: unknown) => v == null || v === "" || (Array.isArray(v) && v.length === 0);
const listText = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v);
const phone = (v: unknown) => (blank(v) ? null : formatIndianPhone(String(v)) || String(v));

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "P";
}

/** The pujari's profile photo. Tap it to see it full screen; the initials show when none is uploaded. */
export function PujariPhoto({
  photoPath,
  name,
  hasPhoto,
  size = 88,
}: {
  photoPath: string;
  name: string;
  hasPhoto: boolean;
  size?: number;
}) {
  const { colors } = useAppTheme();
  const [source, setSource] = useState<ImageSource | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    setSource(null);
    setFailed(false);
    if (hasPhoto) {
      void apiClient.mediaImageSource(photoPath).then((s) => {
        if (alive) setSource(s as ImageSource);
      });
    }
    return () => {
      alive = false;
    };
  }, [photoPath, hasPhoto]);

  const circle = { width: size, height: size, borderRadius: size / 2 };
  if (!source || failed) {
    return (
      <View
        accessibilityLabel={`${name}: no profile photo uploaded`}
        testID="pujari-photo-initials"
        style={[circle, { alignItems: "center", justifyContent: "center", backgroundColor: colors.secondary, borderWidth: 2, borderColor: colors.border }]}
      >
        <AppText style={{ fontSize: size / 3, lineHeight: Math.round(size / 3 * 1.25), fontWeight: "700", color: colors.mutedForeground }}>{initials(name)}</AppText>
      </View>
    );
  }
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="imagebutton" accessibilityLabel={`View ${name}'s profile photo`} testID="pujari-photo">
        <Image source={source} onError={() => setFailed(true)} style={[circle, { borderWidth: 2, borderColor: colors.primary }]} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.viewer} onPress={() => setOpen(false)} accessibilityLabel="Close photo">
          <AppText style={{ color: "#FFFFFF", fontWeight: "700", fontSize: 18, marginBottom: 12 }}>{name}</AppText>
          <Image source={source} resizeMode="contain" style={{ width: "100%", height: "70%" }} testID="pujari-photo-large" />
          <View style={styles.close}>
            <AppText style={{ color: "#FFFFFF", fontWeight: "600" }}>Tap anywhere to close</AppText>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

/** One labelled value. Empty values show "—" so missing details are easy to spot. */
export function InfoRow({ label, value }: { label: string; value: unknown }) {
  const { colors } = useAppTheme();
  const text = blank(value) ? "—" : String(listText(value));
  return (
    <View style={[styles.row, { borderTopColor: colors.border }]}>
      <AppText variant="small" color={colors.mutedForeground} style={{ flex: 2 }}>
        {label}
      </AppText>
      <AppText style={{ flex: 3, textAlign: "right", fontWeight: "600", opacity: blank(value) ? 0.5 : 1 }}>
        {text}
      </AppText>
    </View>
  );
}

export function InfoSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card style={{ paddingVertical: 12 }}>
      <AppText variant="h3" style={{ marginBottom: 4 }}>
        {title}
      </AppText>
      {children}
    </Card>
  );
}

/** Photo, name, ID, status and profile completion, as at the top of the web page. */
export function PujariSummaryCard({
  p,
  publicId,
  photoPath,
  note,
}: {
  p: Profile;
  publicId?: string | null;
  photoPath: string;
  note?: string;
}) {
  const { colors } = useAppTheme();
  const name = String(p.full_name || p.name || "Pujari");
  const pct = Math.max(0, Math.min(100, Number(p.profile_completion_percentage ?? 0)));
  const missing = pujariMissingLabelKeys(p.missing_fields).map((key) => translate("en", key).replace(/\s*\*$/, ""));
  const isHead = Boolean(p.is_head_pujari) || p.role === "head_pujari";
  return (
    <Card>
      <View style={{ flexDirection: "row", gap: 14, alignItems: "center" }}>
        <PujariPhoto photoPath={photoPath} name={name} hasPhoto={Boolean(p.profile_photo_path)} />
        <View style={{ flex: 1, gap: 4 }}>
          <AppText variant="h3">{name}</AppText>
          {publicId ? (
            <AppText variant="small" color={colors.mutedForeground} style={{ fontFamily: "monospace" }}>
              {publicId}
            </AppText>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <StatusBadge status={String(p.verification_status || "pending")} />
            <Tag text={p.blocked ? "Blocked" : "Active"} tone={p.blocked ? colors.destructive : colors.success} />
            {isHead ? <Tag text="Head Pujari" tone={colors.primary} /> : null}
          </View>
        </View>
      </View>
      <View style={{ marginTop: 12, gap: 4 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <AppText variant="small" color={colors.mutedForeground}>
            Profile completion
          </AppText>
          <AppText variant="small" style={{ fontWeight: "700" }}>
            {pct}%
          </AppText>
        </View>
        <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.secondary, overflow: "hidden" }}>
          <View style={{ width: `${pct}%`, height: 6, backgroundColor: pct >= 100 ? colors.success : colors.primary }} />
        </View>
      </View>
      {missing.length ? (
        <View style={[styles.missing, { borderColor: colors.destructive }]}>
          <AppText variant="small" style={{ color: colors.destructive, fontWeight: "700" }}>
            Still needed for verification
          </AppText>
          <AppText variant="small" style={{ color: colors.destructive }}>
            {missing.join(", ")}
          </AppText>
        </View>
      ) : null}
      {note ? (
        <AppText variant="small" color={colors.mutedForeground} style={{ marginTop: 10 }}>
          {note}
        </AppText>
      ) : null}
    </Card>
  );
}

function Tag({ text, tone }: { text: string; tone: string }) {
  return (
    <View style={{ borderWidth: 1, borderColor: tone, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
      <AppText variant="small" style={{ color: tone, fontWeight: "600" }}>
        {text}
      </AppText>
    </View>
  );
}

/** The information sections of the web page, in the same order. Bank details show only when the API sends
 *  them (Admin); the Head Pujari API leaves them out. */
export function PujariInfoSections({ p, referralCode }: { p: Profile; referralCode?: string | null }) {
  const hasBank = !blank(p.upi_id) || !blank(p.bank_holder_name) || !blank(p.bank_ifsc) || !blank(p.bank_account_last4);
  const avg = p.avg_stars ?? p.average_rating ?? p.rating_avg ?? null;
  const ratingCount = p.rating_count ?? p.ratings_count ?? null;
  return (
    <>
      <InfoSection title="Basic">
        <InfoRow label="Full Name" value={p.full_name || p.name} />
        <InfoRow label="Father Name" value={p.father_name} />
        <InfoRow label="Gotra" value={p.gotra} />
        <InfoRow label="Pravara" value={p.pravara} />
        <InfoRow label="Date of Birth" value={p.date_of_birth ? String(p.date_of_birth).slice(0, 10) : null} />
        <InfoRow label="Native Place" value={p.native_place} />
        <InfoRow label="Sampradaya" value={p.sampradaya ? displayTokenLabel(String(p.sampradaya)) : null} />
        <InfoRow label="Website Consent" value={p.website_publication_consent ? "Yes" : "No"} />
      </InfoSection>
      <InfoSection title="Contact">
        <InfoRow label="Mobile" value={phone(p.mobile_number)} />
        <InfoRow label="WhatsApp" value={phone(p.whatsapp_number)} />
        <InfoRow label="Email" value={p.email} />
        <InfoRow label="Account Phone" value={phone(p.phone)} />
      </InfoSection>
      <InfoSection title="Address / District / Location">
        <InfoRow label="Permanent Address" value={p.permanent_address} />
        <InfoRow label="Present Address" value={p.present_address} />
        <InfoRow label="Address Line 1" value={p.address_line1} />
        <InfoRow label="Address Line 2" value={p.address_line2} />
        <InfoRow label="City" value={p.city} />
        <InfoRow label="District" value={p.district} />
        <InfoRow label="State" value={p.state} />
        <InfoRow label="Pincode" value={p.pincode} />
        <InfoRow label="Country" value={p.country} />
        <InfoRow label="Location Label" value={p.location_label} />
        <InfoRow label="Coordinates" value={p.latitude != null && p.longitude != null ? `${p.latitude}, ${p.longitude}` : null} />
      </InfoSection>
      <InfoSection title="Languages / Experience / Qualifications">
        <InfoRow label="Experience (Years)" value={p.experience_years} />
        <InfoRow label="Qualification Year" value={p.qualification_year} />
        <InfoRow label="Qualifications" value={p.qualifications} />
        <InfoRow label="Languages" value={p.languages} />
        <InfoRow label="Specializations" value={p.specializations} />
      </InfoSection>
      <InfoSection title="Availability">
        <InfoRow label="Available" value={p.available ? "Yes" : "No"} />
        <InfoRow label="Service Radius (Km)" value={p.service_radius_km} />
      </InfoSection>
      <InfoSection title="Account Status">
        <InfoRow label="Role" value={p.role ? displayTokenLabel(String(p.role)) : null} />
        <InfoRow label="Blocked" value={p.blocked ? "Yes" : "No"} />
        <InfoRow label="Requested Level" value={p.requested_level} />
        <InfoRow label="Approved Level" value={p.approved_level} />
        <InfoRow label="Verification" value={p.verification_status ? displayTokenLabel(String(p.verification_status)) : null} />
        <InfoRow label="Onboarding Step" value={p.onboarding_step} />
        {hasBank ? (
          <>
            {!blank(p.upi_id) ? <InfoRow label="UPI ID" value={p.upi_id} /> : null}
            <InfoRow label="Bank Holder" value={p.bank_holder_name} />
            <InfoRow label="Bank Name" value={p.bank_name} />
            <InfoRow label="IFSC" value={p.bank_ifsc} />
            <InfoRow
              label="Account Number"
              value={p.bank_account_number ? String(p.bank_account_number) : p.bank_account_last4 ? `****${p.bank_account_last4}` : null}
            />
          </>
        ) : null}
      </InfoSection>
      <InfoSection title="Referral">
        <InfoRow label="Referral Code" value={referralCode} />
      </InfoSection>
      {avg != null || ratingCount != null ? (
        <InfoSection title="Ratings">
          <InfoRow label="Average" value={avg != null ? Number(avg).toFixed(1) : null} />
          <InfoRow label="Count" value={ratingCount} />
        </InfoSection>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 12,
    alignItems: "flex-start",
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  missing: { marginTop: 12, borderWidth: 1, borderRadius: 8, padding: 10, gap: 2 },
  viewer: { flex: 1, backgroundColor: "rgba(0,0,0,0.92)", alignItems: "center", justifyContent: "center", padding: 16 },
  close: { marginTop: 16, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: "#FFFFFF66" },
});
