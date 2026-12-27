import { FOOD_NOTICE_HOURS, KITCHEN_TYPES, formatSlotTime, rupeesField, rupeesToPaise, type KitchenType, type MyKitchen } from "@bseva/config";
import { spacing } from "@bseva/tokens";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { Failed, useFoodError } from "@/components/food/parts";
import { FormScreen, Labelled, Toggle } from "@/components/food/FormScreen";
import { MapPinPicker } from "@/components/MapPinPicker";
import { TimePicker } from "@/components/TimePicker";
import { AppText, ChoiceChips, ErrorBanner, Field, LoadingBlock, PrimaryButton } from "@/components/ui";
import { useMyKitchen } from "@/hooks/useFood";
import { useI18n } from "@/providers/I18nProvider";
import { apiClient } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";
import { getDeviceCoordinates, reverseGeocodeParts } from "@/utils/deviceLocation";

export default function KitchenDetails() {
  const { t } = useI18n();
  const errorText = useFoodError();
  const q = useMyKitchen();
  if (q.data === undefined) {
    return (
      <FormScreen title={t("food.k.details")}>
        {q.error ? <Failed message={errorText(q.error)} onRetry={() => void q.refetch()} /> : <LoadingBlock />}
      </FormScreen>
    );
  }
  return <Form kitchen={q.data} />;
}

function start(k: MyKitchen | null) {
  return {
    name: k?.name ?? "",
    about: k?.about ?? "",
    kitchen_type: k?.kitchen_type ?? ("home_kitchen" as KitchenType),
    phone: k?.phone ?? "",
    address: k?.address ?? "",
    locality: k?.locality ?? "",
    city: k?.city ?? "",
    state: k?.state ?? "",
    pincode: k?.pincode ?? "",
    latitude: k?.latitude ?? null,
    longitude: k?.longitude ?? null,
    fssai_number: k?.fssai_number ?? "",
    delivers: k?.delivers ?? true,
    pickup: k?.pickup ?? true,
    notice_hours: k?.notice_hours ?? 24,
    opens_at: k?.opens_at ?? "06:00",
    closes_at: k?.closes_at ?? "20:00",
    satvik_agreed: Boolean(k?.satvik_agreed_at),
    // Typed as text, turned into numbers when saved.
    radius: String(k?.delivery_radius_km ?? 8),
    fee: rupeesField(k?.delivery_fee_paise ?? 0),
    min: rupeesField(k?.min_order_paise ?? 0),
  };
}

function Form({ kitchen }: { kitchen: MyKitchen | null }) {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const router = useRouter();
  const client = useQueryClient();
  const errorText = useFoodError();
  const [f, setF] = useState(() => start(kitchen));
  const [checked, setChecked] = useState(false);
  const [locating, setLocating] = useState(false);
  const set = <K extends keyof typeof f>(key: K, value: (typeof f)[K]) => setF((old) => ({ ...old, [key]: value }));

  const fee = rupeesToPaise(f.fee);
  const min = rupeesToPaise(f.min);
  const radiusKm = Number(f.radius);
  const wrong = {
    name: !f.name.trim(),
    phone: f.phone.replace(/\D/g, "").length < 10,
    address: !f.address.trim(),
    city: !f.city.trim(),
    state: !f.state.trim(),
    pincode: !/^\d{6}$/.test(f.pincode.trim()),
    map: f.latitude == null || f.longitude == null,
    fssai: !/^\d{14}$/.test(f.fssai_number.trim()),
    ways: !f.delivers && !f.pickup,
    radius: f.delivers && !(Number.isInteger(radiusKm) && radiusKm >= 1 && radiusKm <= 50),
    fee: f.delivers && fee === null,
    min: min === null,
    hours: f.opens_at >= f.closes_at,
    satvik: !f.satvik_agreed,
  };
  const typed = { phone: f.phone, pincode: f.pincode, fssai: f.fssai_number, radius: f.radius, fee: f.fee, min: f.min, hours: f.opens_at } as Partial<Record<keyof typeof wrong, string>>;
  const bad = (key: keyof typeof wrong) => (checked && wrong[key] ? t(typed[key]?.trim() ? "food.f.check" : "food.f.required") : null);
  const anyWrong = Object.values(wrong).some(Boolean);

  const save = useMutation({
    mutationFn: () => {
      const { radius: _radius, fee: _fee, min: _min, ...rest } = f;
      return apiClient.saveMyKitchen({
        ...rest,
        delivery_radius_km: f.delivers ? radiusKm : kitchen?.delivery_radius_km ?? 8,
        delivery_fee_paise: f.delivers ? fee ?? 0 : 0,
        min_order_paise: min ?? 0,
      });
    },
    onSuccess: (next) => {
      client.setQueryData(["my-kitchen"], next);
      router.back();
    },
  });

  async function useHere() {
    setLocating(true);
    try {
      const pos = await getDeviceCoordinates();
      const geo = await reverseGeocodeParts(pos.latitude, pos.longitude);
      setF((old) => ({
        ...old,
        latitude: pos.latitude,
        longitude: pos.longitude,
        city: old.city || geo?.city || "",
        state: old.state || geo?.state || "",
        pincode: old.pincode || geo?.pincode || "",
      }));
    } catch {
      /* the map below still works */
    } finally {
      setLocating(false);
    }
  }

  return (
    <FormScreen title={t("food.k.details")}>
      {kitchen?.status === "approved" ? <AppText variant="small" color={colors.mutedForeground}>{t("food.f.again")}</AppText> : null}
      <Field required label={t("food.f.name")} value={f.name} onChangeText={(v) => set("name", v)} maxLength={80} error={bad("name")} />
      <Labelled label={t("food.f.type")}>
        <ChoiceChips
          options={KITCHEN_TYPES.map((id) => ({ id, label: t(`food.type.${id}`) }))}
          value={f.kitchen_type}
          onChange={(v) => set("kitchen_type", v as KitchenType)}
        />
      </Labelled>
      <Field label={t("food.f.about")} value={f.about} onChangeText={(v) => set("about", v)} maxLength={500} multiline style={{ minHeight: 90 }} />
      <Field required label={t("food.f.phone")} value={f.phone} onChangeText={(v) => set("phone", v)} keyboardType="phone-pad" maxLength={16} error={bad("phone")} />

      <Field required label={t("food.f.address")} value={f.address} onChangeText={(v) => set("address", v)} maxLength={300} multiline style={{ minHeight: 70 }} error={bad("address")} />
      <Field label={t("food.f.locality")} value={f.locality} onChangeText={(v) => set("locality", v)} maxLength={100} />
      <Field required label={t("mobile.city")} value={f.city} onChangeText={(v) => set("city", v)} maxLength={100} error={bad("city")} />
      <Field required label={t("mobile.state")} value={f.state} onChangeText={(v) => set("state", v)} maxLength={100} error={bad("state")} />
      <Field required label={t("mobile.pincode")} value={f.pincode} onChangeText={(v) => set("pincode", v)} keyboardType="phone-pad" maxLength={6} error={bad("pincode")} />
      <Labelled label={t("food.f.map")} error={bad("map")}>
        <MapPinPicker latitude={f.latitude} longitude={f.longitude} onChange={(latitude, longitude) => setF((old) => ({ ...old, latitude, longitude }))} />
        {f.latitude != null ? <AppText variant="small" color={colors.success}>{t("food.f.mapSet")}</AppText> : null}
        <PrimaryButton title={t("mobile.useCurrentLocation")} variant="outline" loading={locating} onPress={() => void useHere()} />
      </Labelled>

      <Field required label={t("food.f.fssai")} value={f.fssai_number} onChangeText={(v) => set("fssai_number", v)} keyboardType="phone-pad" maxLength={14} error={bad("fssai")} />

      <Labelled label={t("food.f.fulfilment")} error={bad("ways")}>
        <Toggle label={t("food.f.weDeliver")} value={f.delivers} onChange={(v) => set("delivers", v)} />
        <Toggle label={t("food.f.theyPickUp")} value={f.pickup} onChange={(v) => set("pickup", v)} />
      </Labelled>
      {f.delivers ? (
        <>
          <Field required label={t("food.f.radius")} value={f.radius} onChangeText={(v) => set("radius", v)} keyboardType="number-pad" maxLength={2} error={bad("radius")} />
          <Field label={t("food.f.fee")} value={f.fee} onChangeText={(v) => set("fee", v)} keyboardType="decimal-pad" maxLength={8} error={bad("fee")} />
        </>
      ) : null}
      <Field label={t("food.f.min")} value={f.min} onChangeText={(v) => set("min", v)} keyboardType="decimal-pad" maxLength={8} error={bad("min")} />
      <Labelled label={t("food.f.notice")}>
        <ChoiceChips
          options={FOOD_NOTICE_HOURS.map((h) => ({ id: String(h), label: t("food.f.noticeDays", { count: h / 24 }) }))}
          value={String(f.notice_hours)}
          onChange={(v) => set("notice_hours", Number(v))}
        />
      </Labelled>
      <View style={{ flexDirection: "row", gap: spacing.md }}>
        <View style={{ flex: 1 }}>
          <Labelled label={t("food.f.opens")}><TimePicker title={t("food.f.opens")} value={f.opens_at} onChange={(v) => set("opens_at", v)} /></Labelled>
        </View>
        <View style={{ flex: 1 }}>
          <Labelled label={t("food.f.closes")}><TimePicker title={t("food.f.closes")} value={f.closes_at} onChange={(v) => set("closes_at", v)} /></Labelled>
        </View>
      </View>
      {checked && wrong.hours ? <ErrorBanner message={`${formatSlotTime(f.opens_at)} – ${formatSlotTime(f.closes_at)}`} /> : null}
      <Toggle label={t("food.f.satvik")} value={f.satvik_agreed} error={checked && wrong.satvik} onChange={(v) => set("satvik_agreed", v)} />

      <ErrorBanner message={checked && anyWrong ? t("food.f.fillAll") : errorText(save.error)} />
      <PrimaryButton
        title={t("common.save")}
        loading={save.isPending}
        onPress={() => {
          setChecked(true);
          if (!anyWrong) save.mutate();
        }}
      />
    </FormScreen>
  );
}
