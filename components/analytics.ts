"use client";

/**
 * Updates Google Consent Mode v2 state for the single Google tag installed in
 * app/layout.tsx. Ad storage remains denied; analytics storage is granted only
 * after the visitor accepts optional cookies and revoked if they reject.
 */
type GtagWindow = Window &
  typeof globalThis & {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  };

function ensureGtag(w: GtagWindow): void {
  w.dataLayer = w.dataLayer || [];
  if (typeof w.gtag !== "function") {
    w.gtag = function gtag() {
      // Google Tag expects the real `arguments` object, not a rest-parameter Array.
      // eslint-disable-next-line prefer-rest-params
      w.dataLayer?.push(arguments);
    };
  }
}

export function enableAnalytics(): void {
  const w = window as GtagWindow;
  ensureGtag(w);
  w.gtag?.("consent", "update", {
    analytics_storage: "granted",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
  });
}

export function disableAnalytics(): void {
  const w = window as GtagWindow;
  ensureGtag(w);
  w.gtag?.("consent", "update", {
    analytics_storage: "denied",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
  });

  const host = window.location.hostname;
  const domains = [
    undefined,
    host,
    `.${host}`,
    `.${host.split(".").slice(-2).join(".")}`,
  ];
  for (const cookie of document.cookie.split(";")) {
    const name = cookie.split("=")[0]?.trim();
    if (
      !name ||
      !(
        name === "_ga" ||
        name.startsWith("_ga_") ||
        name === "_gid" ||
        name.startsWith("_gcl_")
      )
    ) {
      continue;
    }
    for (const domain of domains) {
      document.cookie = `${name}=; Max-Age=0; Path=/${domain ? `; Domain=${domain}` : ""}`;
    }
  }
}
