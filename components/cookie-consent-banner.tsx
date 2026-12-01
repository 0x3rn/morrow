"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  COOKIE_CONSENT_COOKIE_NAME,
  decideConsentState,
  parseConsentCookieFromHeader,
  serializeConsentCookie,
  type CookieChoice,
  type CookieConsentRecord,
} from "@/lib/cookie-consent";
import { disableAnalytics, enableAnalytics } from "./analytics";
import styles from "./cookie-consent-banner.module.css";

const ACCEPTED_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

function readCookie(): CookieConsentRecord | null {
  return parseConsentCookieFromHeader(document.cookie);
}

/**
 * Accepted choices persist in the browser (400 days). Rejected choices live in a session
 * cookie only until synced to the database (or while browsing before signing in/up).
 */
function writeCookie(record: CookieConsentRecord): void {
  const attributes = [
    "Path=/",
    "SameSite=Lax",
    window.location.protocol === "https:" ? "Secure" : "",
    record.choice === "accepted" ? `Max-Age=${ACCEPTED_MAX_AGE_SECONDS}` : "",
  ].filter(Boolean);
  document.cookie = `${COOKIE_CONSENT_COOKIE_NAME}=${serializeConsentCookie(record)}; ${attributes.join("; ")}`;
}

function clearCookie(): void {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${COOKIE_CONSENT_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

function applyChoice(choice: CookieChoice): void {
  if (choice === "accepted") {
    enableAnalytics();
  } else {
    disableAnalytics();
  }
}

async function saveToServer(record: CookieConsentRecord): Promise<boolean> {
  try {
    const response = await fetch("/api/cookie-consent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record),
    });
    return response.ok;
  } catch {
    return false;
  }
}

type ServerState = {
  authenticated: boolean;
  consent: CookieConsentRecord | null;
};

async function loadServerState(): Promise<ServerState> {
  try {
    const response = await fetch("/api/cookie-consent", { cache: "no-store" });
    if (!response.ok) {
      return { authenticated: false, consent: null };
    }
    return (await response.json()) as ServerState;
  } catch {
    return { authenticated: false, consent: null };
  }
}

function classifyPathArea(pathname: string | null): "home" | "dashboard" | "other" {
  if (pathname === "/") {
    return "home";
  }
  if (pathname?.startsWith("/dashboard")) {
    return "dashboard";
  }
  return "other";
}

export function CookieConsentBanner() {
  const pathname = usePathname();
  const area = classifyPathArea(pathname);
  const [visible, setVisible] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const lastAuthRef = useRef<boolean | null>(null);
  const dismissedWhileAnonymousRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const server = await loadServerState();
      if (cancelled) return;

      if (
        lastAuthRef.current !== null &&
        lastAuthRef.current !== server.authenticated
      ) {
        dismissedWhileAnonymousRef.current = false;
      }
      lastAuthRef.current = server.authenticated;
      setAuthenticated(server.authenticated);

      const decision = decideConsentState({
        local: readCookie(),
        server: server.consent,
        authenticated: server.authenticated,
        now: new Date(),
      });

      if (decision.effective) {
        applyChoice(decision.effective.choice);
        if (decision.effective.choice === "accepted") {
          writeCookie(decision.effective);
          if (decision.syncToServer) {
            await saveToServer(decision.effective);
          }
        } else if (server.authenticated) {
          if (decision.syncToServer) {
            const saved = await saveToServer(decision.effective);
            if (saved) {
              clearCookie();
            }
          } else {
            // The database holds the authoritative 7-day cooldown for signed-in users.
            clearCookie();
          }
        }
      } else {
        disableAnalytics();
      }

      const canPromptOnPage = area === "home" || area === "dashboard";
      const suppressedInCurrentVisit =
        !server.authenticated && dismissedWhileAnonymousRef.current;

      if (!cancelled) {
        setVisible(
          canPromptOnPage && decision.prompt && !suppressedInCurrentVisit,
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [area]);

  async function choose(choice: CookieChoice) {
    const record: CookieConsentRecord = {
      choice,
      decidedAt: new Date().toISOString(),
    };
    applyChoice(choice);
    setVisible(false);

    if (choice === "accepted") {
      dismissedWhileAnonymousRef.current = false;
      writeCookie(record);
      if (authenticated) {
        await saveToServer(record);
      }
      return;
    }

    if (authenticated) {
      writeCookie(record);
      const saved = await saveToServer(record);
      if (saved) {
        clearCookie();
      }
    } else {
      dismissedWhileAnonymousRef.current = true;
      writeCookie(record);
    }
  }

  if (!visible) {
    return null;
  }

  return (
    <section
      className={styles.banner}
      role="dialog"
      aria-modal="false"
      aria-labelledby="cookie-consent-title"
    >
      <h2 id="cookie-consent-title">Morrow uses cookies</h2>
      <p>
        Essential cookies are needed for security and to keep you signed in.
        Optional cookies let us measure how pages are used so we can improve them.
        Read our <Link href="/privacy">Privacy Policy</Link>.
      </p>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.reject}
          onClick={() => void choose("rejected")}
        >
          Reject optional cookies
        </button>
        <button
          type="button"
          className={styles.accept}
          onClick={() => void choose("accepted")}
        >
          Accept
        </button>
      </div>
    </section>
  );
}
