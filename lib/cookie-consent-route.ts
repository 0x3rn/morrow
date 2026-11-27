import {
  getUserCookieConsent,
  saveUserCookieConsent,
  type CookieChoice,
} from "./cookie-consent.ts";
import type { D1DatabaseLike } from "../worker/external-notifications.ts";

interface SessionLike {
  user: { id: string };
}

interface AuthLike {
  api: {
    getSession(input: { headers: Headers }): Promise<SessionLike | null>;
  };
}

const MAX_BODY_BYTES = 2 * 1024;
const NO_STORE = { "Cache-Control": "no-store" } as const;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

/** Cookie-consent API. GET reports the signed-in user's stored choice; POST saves one. */
export function createCookieConsentHandlers(
  env: { DB: D1DatabaseLike },
  auth: AuthLike,
) {
  async function GET(request: Request): Promise<Response> {
    try {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) {
        return json({ authenticated: false, consent: null });
      }
      const consent = await getUserCookieConsent(env.DB, session.user.id);
      return json({ authenticated: true, consent });
    } catch (error) {
      console.error("cookie-consent GET failed", error);
      return json({ error: "Unable to load cookie preferences." }, 500);
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      // Same-origin only: a cross-site page must not be able to change a user's choice.
      const origin = request.headers.get("origin");
      if (origin && origin !== new URL(request.url).origin) {
        return json({ error: "Forbidden." }, 403);
      }
      if (!request.headers.get("content-type")?.includes("application/json")) {
        return json({ error: "Expected a JSON body." }, 415);
      }

      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) {
        return json({ error: "Sign in to save cookie preferences." }, 401);
      }

      const text = await request.text();
      if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
        return json({ error: "Request body is too large." }, 413);
      }

      let body: { choice?: unknown; decidedAt?: unknown };
      try {
        body = JSON.parse(text);
      } catch {
        return json({ error: "Request body is not valid JSON." }, 400);
      }
      if (body.choice !== "accepted" && body.choice !== "rejected") {
        return json({ error: 'choice must be "accepted" or "rejected".' }, 400);
      }

      const result = await saveUserCookieConsent(env.DB, {
        userId: session.user.id,
        choice: body.choice as CookieChoice,
        decidedAt: body.decidedAt,
        userAgent: request.headers.get("user-agent"),
      });
      return json({ authenticated: true, consent: result.record });
    } catch (error) {
      console.error("cookie-consent POST failed", error);
      return json({ error: "Unable to save cookie preferences." }, 500);
    }
  }

  return { GET, POST };
}
