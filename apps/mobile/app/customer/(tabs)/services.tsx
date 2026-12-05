import {
  enabledSevaServiceTypes,
  resolveSevaServiceType,
  type SevaServiceType,
} from "@bseva/config";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";

import { SafeAreaView } from "react-native-safe-area-context";
import { PujaDiscovery } from "@/components/customer/PujaDiscovery";
import { SevaTypePane } from "@/components/customer/SevaTypePane";
import { SevaTypeTabs } from "@/components/customer/SevaTypeTabs";
import { AppText, Screen } from "@/components/ui";
import { apiClient } from "@/services/api";
import { useI18n } from "@/providers/I18nProvider";

/**
 * Explore Services: Puja Seva (default) | Chadhava Seva | Pravachan Seva.
 * `?type=` selects a tab (used by the legacy `/customer/seva?type=` deep links).
 */
export default function CustomerServices() {
  const { t } = useI18n();
  const params = useLocalSearchParams<{ type?: string }>();
  const [requested, setRequested] = useState<string | undefined>(params.type);

  useEffect(() => {
    if (params.type) setRequested(params.type);
  }, [params.type]);

  const sevaConfig = useQuery({ queryKey: ["seva-config"], queryFn: () => apiClient.getSevaConfig() });
  const enabledTypes = useMemo(() => enabledSevaServiceTypes(sevaConfig.data), [sevaConfig.data]);
  const activeType: SevaServiceType = resolveSevaServiceType(requested, enabledTypes);

  return (
    <Screen>
      <SafeAreaView edges={["top"]} style={{ paddingHorizontal: 16, paddingTop: 8, gap: 12 }}>
        {/* Seva registrations are under My Bookings in the tab bar, so no separate link here. */}
        <AppText variant="h2">{t("mobile.services")}</AppText>
        <SevaTypeTabs value={activeType} types={enabledTypes} onChange={setRequested} />
      </SafeAreaView>
      {activeType === "puja" ? <PujaDiscovery /> : <SevaTypePane key={activeType} type={activeType} />}
    </Screen>
  );
}
