import { Head, Html, Main, NextScript } from "next/document";
import { SEER_FONTS_URL, ThemeScript } from "@seer-pm/ui-kit";

export default function Document() {
  return (
    // data-product picks Futarchy's accent for every page, the old ones included
    <Html lang="en" data-product="futarchy">
      <Head>
        {/* Applies the stored theme before the first paint; light by default */}
        <ThemeScript defaultTheme="light" />
        {/* Host Grotesk and Geist Mono are not in next/font's list for Next 14 */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet" href={SEER_FONTS_URL} />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
