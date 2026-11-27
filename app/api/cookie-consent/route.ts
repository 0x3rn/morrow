import { env } from "cloudflare:workers";
import { auth } from "@/lib/auth";
import { createCookieConsentHandlers } from "@/lib/cookie-consent-route";

const handlers = createCookieConsentHandlers(env, auth);

export const GET = handlers.GET;
export const POST = handlers.POST;
