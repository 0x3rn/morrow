import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { CookieConsentBanner } from "@/components/cookie-consent-banner";
import { ThemeProvider } from "@/components/theme-provider";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#0A0A0A" },
  ],
  colorScheme: "light dark",
};

export const metadata: Metadata = {
  title: "Morrow — Competitor Website Monitoring",
  description:
    "Monitor competitor pages, review recorded changes and source captures, and keep a reliable history with Morrow.",
  icons: {
    icon: [{ type: "image/png", url: "/logo.png" }],
    apple: [{ type: "image/png", url: "/logo.png" }],
  },
};

const GA_MEASUREMENT_ID =
  process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ?? "G-BL73YGP427";

// Google Consent Mode v2: deny analytics and ad storage before the Google tag
// executes so no analytics cookies are stored until the visitor clicks Accept.
const GOOGLE_TAG_INIT_SCRIPT = `
window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('consent', 'default', {
  analytics_storage: 'denied',
  ad_storage: 'denied',
  ad_user_data: 'denied',
  ad_personalization: 'denied',
  wait_for_update: 500
});
gtag('js', new Date());
`.trim();

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        {GA_MEASUREMENT_ID ? (
          <>
            <script
              dangerouslySetInnerHTML={{ __html: GOOGLE_TAG_INIT_SCRIPT }}
            />
            <script
              async
              src={`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(GA_MEASUREMENT_ID)}`}
            />
          </>
        ) : null}
      </head>
      <body className="min-h-full flex flex-col">
        <ThemeProvider>
          {children}
          <CookieConsentBanner />
        </ThemeProvider>
      </body>
    </html>
  );
}
