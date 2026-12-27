import type { CustomerAddress } from "@bseva/types";
import { useRouter } from "expo-router";
import { SelectField } from "@/components/SelectField";
import { PrimaryButton } from "@/components/ui";
import { saveFood, useFoodAddress } from "@/hooks/useFood";
import { useI18n } from "@/providers/I18nProvider";

const ADD = "add";

function line(a: CustomerAddress) {
  return a.address || [a.address_line1, a.address_line2, a.city, a.pincode].filter(Boolean).join(", ");
}

/** Where the food goes. The last row opens the address book to add one. */
export function AddressPicker() {
  const { t } = useI18n();
  const router = useRouter();
  const { addresses, address, ready } = useFoodAddress();
  const add = () => router.push("/customer/profile?tab=address");
  if (ready && !addresses.length) return <PrimaryButton title={t("address.addAddress")} icon="location-outline" variant="outline" onPress={add} />;
  return (
    <SelectField
      label={t("food.deliverTo")}
      value={address?.id ?? ""}
      placeholder={t("food.chooseAddress")}
      options={[
        ...addresses.map((a) => ({ id: a.id, label: a.label || a.location_label || line(a), subtitle: line(a) })),
        { id: ADD, label: `+ ${t("address.addAddress")}` },
      ]}
      onChange={(id) => (id === ADD ? add() : saveFood({ addressId: id }))}
    />
  );
}
