import { useState } from "react";
import { apiBase } from "@/lib/api";
import { DEFAULT_SERVICE_IMAGE } from "@/lib/serviceImage";
import { cn } from "@/lib/utils";

/**
 * Puja photo for booking cards, by service id (bookings carry service_id, not the image path). Falls back to
 * the default thali photo if the image cannot load.
 */
export function PujaPhoto({ serviceId, alt, className }: { serviceId?: string | null; alt: string; className?: string }) {
  const src = serviceId ? `${apiBase()}/api/v1/services/${encodeURIComponent(serviceId)}/image` : DEFAULT_SERVICE_IMAGE;
  const [failed, setFailed] = useState(false);
  return (
    <img
      src={failed ? DEFAULT_SERVICE_IMAGE : src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className={cn("shrink-0 rounded-2xl bg-[#FFF1E2] object-cover", className)}
    />
  );
}
