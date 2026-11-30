import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** A person in a narrow table cell: truncated name (full name on hover) with their public ID underneath. */
export function PersonCell({
  name,
  publicId,
  children,
}: {
  name?: string | null;
  publicId?: string | null;
  children?: ReactNode;
}) {
  if (!name) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="min-w-0">
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="truncate" tabIndex={0}>
            {name}
          </div>
        </TooltipTrigger>
        <TooltipContent>{name}</TooltipContent>
      </Tooltip>
      {publicId ? <div className="truncate font-mono text-xs text-muted-foreground">{publicId}</div> : null}
      {children}
    </div>
  );
}
