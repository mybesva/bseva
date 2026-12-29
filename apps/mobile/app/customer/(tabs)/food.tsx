import { Redirect } from "expo-router";
import { FoodScreen } from "@/components/food/FoodScreen";
import { useSectionLive } from "@/hooks/useSectionLive";

export default function FoodTab() {
  return useSectionLive("food") === false ? <Redirect href="/customer" /> : <FoodScreen />;
}
