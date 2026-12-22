import { CUSTOM_PROVIDER_IDS } from "@kazusa/client";
import { ServerIcon } from "lucide-react";
import { ProviderLogo } from "@/ui/provider-logo";

/**
 * A provider's logo, or a server for one the player added: its logo would be
 * asked of a website that can't have it.
 */
export function ProviderMark({
  provider,
  className,
}: {
  provider: string;
  className?: string;
}) {
  return CUSTOM_PROVIDER_IDS.includes(provider) ? (
    <ServerIcon
      aria-hidden
      className={`size-3.5 shrink-0 ${className ?? ""}`}
    />
  ) : (
    <ProviderLogo provider={provider} className={className} />
  );
}
