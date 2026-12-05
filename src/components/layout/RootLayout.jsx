// components/layout/RootLayout.jsx
// Frame for the pages that predate the redesign: the ui-kit header and footer
// around the page's own content. Redesigned pages use AppShell instead.
import React from "react";
import { AppFooter } from "@seer-pm/ui-kit";
import { Oxanium } from "next/font/google";
import { LegacySiteHeader } from "../site/siteHeader";

const oxanium = Oxanium({
  subsets: ["latin"],
  display: "swap",
});

const RootLayout = ({ children, heroContent = null }) => {
  return (
    <div className="flex flex-col min-h-screen">
      <LegacySiteHeader />
      <div className={`${oxanium.className} flex grow flex-col`}>
        {/* Sticky only on lg+, where the hero collapses to a compact bar on
            scroll. On phones and tablets the full hero (~500px) would pin
            over most of the viewport, so it scrolls away with the page;
            mt-16 clears the fixed header that top-16 clears on lg. */}
        {heroContent && (
          <div className="relative z-20 mt-16 lg:mt-0 lg:sticky lg:top-16">
            {heroContent}
          </div>
        )}
        <main className="grow">
          {children}
        </main>
      </div>
      <AppFooter appId="futarchy" className="mt-0" />
    </div>
  );
};

export default RootLayout;
