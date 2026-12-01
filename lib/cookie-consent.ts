import type { D1DatabaseLike } from "../worker/external-notifications.ts";

export type CookieChoice = "accepted" | "rejected";

export interface CookieConsentRecord {
  choice: CookieChoice;
  /** ISO-8601 UTC timestamp of when the visitor made the choice. */
  decidedAt: string;
}

export const COOKIE_CONSENT_COOKIE_NAME = "morrow_cookie_consent";
/** A rejection is asked about again after this many days (signed-in users). */
export const REJECTED_REPROMPT_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_PAST_AGE_MS = 5 * 365 * DAY_MS;

function timeOf(value: string | null | undefined): number | null {
  if (!value) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isChoice(value: unknown): value is CookieChoice {
  return value === "accepted" || value === "rejected";
}

/** Reads the browser cookie value (`accepted|2026-11-27T10:00:00.000Z`). */
export function parseConsentCookie(
  raw: string | null | undefined,
): CookieConsentRecord | null {
  if (!raw) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const [choice, decidedAt] = decoded.split("|");
  if (!isChoice(choice) || timeOf(decidedAt) === null) {
    return null;
  }
  return { choice, decidedAt };
}

export function serializeConsentCookie(record: CookieConsentRecord): string {
  return encodeURIComponent(`${record.choice}|${record.decidedAt}`);
}

/** Extracts the consent cookie from an HTTP Cookie header (or document.cookie). */
export function parseConsentCookieFromHeader(
  cookieHeader: string | null | undefined,
): CookieConsentRecord | null {
  if (!cookieHeader) {
    return null;
  }
  const prefix = `${COOKIE_CONSENT_COOKIE_NAME}=`;
  const entry = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return parseConsentCookie(entry?.slice(prefix.length));
}

export interface ConsentDecision {
  /** The choice that applies right now, or null if the visitor has never chosen. */
  effective: CookieConsentRecord | null;
  /** True when the browser holds a newer choice than the database. */
  syncToServer: boolean;
  /** True when the banner should be shown. */
  prompt: boolean;
}

/**
 * Combines the browser cookie and the signed-in user's database record.
 *
 * - The most recent choice wins, so a visitor who "rejects" on a browser that lost track
 *   of them overrides an older "accepted" once they sign in, and vice versa.
 * - Accepted never prompts again.
 * - Rejected prompts again after 7 days for signed-in users. Anonymous rejections live
 *   in a session cookie, so anonymous visitors are asked again on their next visit.
 */
export function decideConsentState(input: {
  local: CookieConsentRecord | null;
  server: CookieConsentRecord | null;
  authenticated: boolean;
  now: Date;
}): ConsentDecision {
  const { local, authenticated, now } = input;
  const server = authenticated ? input.server : null;

  let effective: CookieConsentRecord | null;
  let syncToServer = false;

  if (authenticated && local && !server) {
    effective = local;
    syncToServer = true;
  } else if (authenticated && local && server) {
    const localMs = timeOf(local.decidedAt) ?? 0;
    const serverMs = timeOf(server.decidedAt) ?? 0;
    if (localMs > serverMs) {
      effective = local;
      syncToServer = local.choice !== server.choice || localMs > serverMs;
    } else {
      effective = server;
    }
  } else {
    effective = server ?? local;
  }

  if (!effective) {
    return { effective: null, syncToServer: false, prompt: true };
  }
  if (effective.choice === "accepted") {
    return { effective, syncToServer, prompt: false };
  }
  if (!authenticated) {
    // At this point effective.choice is "rejected". Random visitors who did not
    // accept are asked again on every visit.
    return {
      effective,
      syncToServer: false,
      prompt: true,
    };
  }
  const decidedMs = timeOf(effective.decidedAt) ?? 0;
  return {
    effective,
    syncToServer,
    prompt: now.getTime() - decidedMs >= REJECTED_REPROMPT_DAYS * DAY_MS,
  };
}

export async function getUserCookieConsent(
  db: D1DatabaseLike,
  userId: string,
): Promise<CookieConsentRecord | null> {
  const row = await db
    .prepare(
      `SELECT choice, decided_at FROM cookie_consents WHERE user_id = ? LIMIT 1`,
    )
    .bind(userId)
    .first<{ choice: string; decided_at: string }>();

  if (!row || !isChoice(row.choice)) {
    return null;
  }
  return { choice: row.choice, decidedAt: row.decided_at };
}

/** Rejects timestamps from the far future or distant past; the server clock is the fallback. */
export function normalizeDecidedAt(
  candidate: unknown,
  now: Date,
): string {
  const ms = typeof candidate === "string" ? timeOf(candidate) : null;
  if (
    ms === null ||
    ms > now.getTime() + MAX_FUTURE_SKEW_MS ||
    ms < now.getTime() - MAX_PAST_AGE_MS
  ) {
    return now.toISOString();
  }
  return new Date(ms).toISOString();
}

/**
 * Stores a signed-in user's cookie choice. The latest decision wins: an older decision
 * (for example a stale browser cookie) never overwrites a newer stored one. Every
 * submission is appended to the event history, with `applied` showing whether it won.
 */
export async function saveUserCookieConsent(
  db: D1DatabaseLike,
  input: {
    userId: string;
    choice: CookieChoice;
    decidedAt?: unknown;
    userAgent?: string | null;
    now?: Date;
  },
): Promise<{ record: CookieConsentRecord; applied: boolean }> {
  const now = input.now ?? new Date();
  const decidedAt = normalizeDecidedAt(input.decidedAt, now);
  const userAgent = input.userAgent?.trim().slice(0, 300) || null;

  const upsert = await db
    .prepare(
      `
        INSERT INTO cookie_consents (user_id, choice, decided_at, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(user_id) DO UPDATE SET
          choice = excluded.choice,
          decided_at = excluded.decided_at,
          updated_at = CURRENT_TIMESTAMP
        WHERE julianday(excluded.decided_at) >= julianday(cookie_consents.decided_at)
      `,
    )
    .bind(input.userId, input.choice, decidedAt)
    .run();
  const applied = Number(upsert.meta?.changes ?? 0) > 0;

  await db
    .prepare(
      `
        INSERT INTO cookie_consent_events (
          id, user_id, choice, decided_at, applied, user_agent, recorded_at
        )
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      `,
    )
    .bind(
      crypto.randomUUID(),
      input.userId,
      input.choice,
      decidedAt,
      applied ? 1 : 0,
      userAgent,
    )
    .run();

  const record = await getUserCookieConsent(db, input.userId);
  if (!record) {
    throw new Error("We couldn't save your cookie choice. Try again.");
  }
  return { record, applied };
}
