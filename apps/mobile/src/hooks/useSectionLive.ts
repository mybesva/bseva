import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/services/api";

/** News and Food stay hidden until they are switched on in admin. undefined until the server has answered. */
export function useSectionLive(section: "news" | "food"): boolean | undefined {
  const config = useQuery({ queryKey: ["public-config"], queryFn: () => apiClient.publicConfig(), refetchInterval: 5 * 60_000 });
  return config.data ? config.data[`${section}_live`] === true : undefined;
}
