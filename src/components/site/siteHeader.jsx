import Link from "next/link";
import { useRouter } from "next/router";
import { AppHeader } from "@seer-pm/ui-kit";
import WalletControls from "./WalletControls";

/**
 * The header for pages that predate the redesign: solid, since they have no
 * glow behind it and some put a dark hero under the bar.
 */
export function LegacySiteHeader() {
  return <AppHeader {...useSiteHeader()} className="bg-bg shadow-[0_1px_0_var(--border)]" />;
}

/**
 * Props for the ui-kit's AppHeader on every page: the site's sections, its
 * router link and the wallet.
 */
export function useSiteHeader() {
  const { pathname } = useRouter();
  return {
    appId: "futarchy",
    name: "Futarchy",
    homeHref: "/",
    Link,
    nav: [
      { label: "Organizations", href: "/", current: pathname === "/" || pathname === "/milestones" },
      { label: "Proposals", href: "/proposals", current: pathname.startsWith("/proposals") },
    ],
    wallet: <WalletControls />,
    menuWallet: <WalletControls block />,
  };
}
