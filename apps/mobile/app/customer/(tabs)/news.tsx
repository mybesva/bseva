import { Redirect } from "expo-router";
import { NewsScreen } from "@/components/news/NewsScreen";
import { useSectionLive } from "@/hooks/useSectionLive";

export default function NewsTab() {
  return useSectionLive("news") === false ? <Redirect href="/customer" /> : <NewsScreen />;
}
