import { BRAND, logoSvg } from "@/lib/brand";

// The favicon is generated from the brand constant, so it cannot go stale after a rebrand.
export const contentType = "image/svg+xml";

export default function Icon() {
  return new Response(logoSvg(BRAND), { headers: { "Content-Type": contentType } });
}
