import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { betterAuth } from "better-auth";
import test from "node:test";
import { createMorrowAuth } from "../lib/auth-config.ts";
import {
  COOKIE_CONSENT_COOKIE_NAME,
  decideConsentState,
  getUserCookieConsent,
  normalizeDecidedAt,
  parseConsentCookie,
  parseConsentCookieFromHeader,
  saveUserCookieConsent,
  serializeConsentCookie,
} from "../lib/cookie-consent.ts";
import { createCookieConsentHandlers } from "../lib/cookie-consent-route.ts";
import {
  PRIVACY_POLICY_VERSION,
  REFUND_CONSENT_REQUIRED_MESSAGE,
  REFUND_POLICY_VERSION,
  TERMS_ACCEPTED_HEADER,
  TERMS_OF_SERVICE_VERSION,
  TERMS_REQUIRED_MESSAGE,
  recordSignupLegalConsents,
  runConsentedPlanChange,
} from "../lib/legal-consent.ts";
import {
  computePolarSignature,
  initiateOrUpdateWorkspaceSubscription,
  processPolarWebhook,
} from "../lib/polar.ts";
import {
  getAuthErrorMessage,
  toUserFacingErrorMessage,
} from "../lib/user-facing-error.ts";

function createD1Fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(new URL("../migrations/", import.meta.url))
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    sqlite.exec(
      `BEGIN;\n${readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8")}\nCOMMIT;`,
    );
  }
  t.after(() => sqlite.close());

  const db = {
    exec: async (sql) => sqlite.exec(sql),
    prepare(sql) {
      let bindings = [];
      return {
        bind(...values) {
          bindings = values;
          return this;
        },
        async all() {
          const results = sqlite.prepare(sql).all(...bindings);
          const meta = sqlite
            .prepare("SELECT changes() AS changes, last_insert_rowid() AS last_row_id")
            .get();
          return { results, meta, success: true };
        },
        async first() {
          return sqlite.prepare(sql).get(...bindings) ?? null;
        },
        async run() {
          return this.all();
        },
      };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) {
          results.push(await statement.all());
        }
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };

  return { sqlite, db };
}

function createAuthFixture(t) {
  const { sqlite, db } = createD1Fixture(t);
  const configuredAuth = createMorrowAuth(
    {
      DB: db,
      BETTER_AUTH_URL: "http://localhost:3001",
      BETTER_AUTH_SECRET: "morrow-tests-only-secret-at-least-32-characters",
      RESEND_API_KEY: "test-key",
      MORROW_EMAIL_FROM: "Morrow <auth@example.com>",
    },
    async () => Response.json({ id: "mail-1" }),
  );
  const hash = async (password) =>
    createHash("sha256").update(password).digest("hex");
  const auth = betterAuth({
    ...configuredAuth.options,
    emailAndPassword: {
      ...configuredAuth.options.emailAndPassword,
      password: {
        hash,
        verify: async ({ hash: stored, password }) =>
          stored === (await hash(password)),
      },
    },
  });

  async function signup(body, headers = {}) {
    const response = await auth.handler(
      new Request("http://localhost:3001/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          Origin: "http://localhost:3001",
          "Content-Type": "application/json",
          "cf-connecting-ip": "192.0.2.55",
          "user-agent": "MorrowTestAgent/1.0",
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );
    const json = await response.json().catch(() => null);
    return { status: response.status, body: json };
  }

  return { sqlite, db, signup };
}

test("signup requires accepting Terms of Service and Privacy Policy and records consent in DB", async (t) => {
  const { sqlite, db, signup } = createAuthFixture(t);

  // Without acceptance header: rejected before creating user
  const rejected = await signup({
    name: "No Consent",
    email: "noconsent@example.com",
    password: "password-12345",
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.code, "TERMS_NOT_ACCEPTED");
  assert.equal(getAuthErrorMessage(rejected.body), TERMS_REQUIRED_MESSAGE);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS c FROM users").get().c, 0);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS c FROM user_legal_consents").get().c,
    0,
  );

  // With acceptance header and browser cookie consent: creates user & records both consents
  const cookieTime = new Date(Date.now() - 60_000).toISOString();
  const cookieValue = serializeConsentCookie({
    choice: "accepted",
    decidedAt: cookieTime,
  });
  const accepted = await signup(
    {
      name: "Consent User",
      email: "consent@example.com",
      password: "password-12345",
    },
    {
      [TERMS_ACCEPTED_HEADER]: "true",
      Cookie: `${COOKIE_CONSENT_COOKIE_NAME}=${cookieValue}`,
    },
  );
  assert.equal(accepted.status, 200);
  const user = sqlite
    .prepare("SELECT id FROM users WHERE email = 'consent@example.com'")
    .get();
  assert.ok(user?.id);

  const legalRows = sqlite
    .prepare(
      "SELECT document, document_version, user_agent FROM user_legal_consents WHERE user_id = ? ORDER BY document",
    )
    .all(user.id)
    .map((r) => ({ ...r }));
  assert.deepEqual(legalRows, [
    {
      document: "privacy_policy",
      document_version: PRIVACY_POLICY_VERSION,
      user_agent: "MorrowTestAgent/1.0",
    },
    {
      document: "terms_of_service",
      document_version: TERMS_OF_SERVICE_VERSION,
      user_agent: "MorrowTestAgent/1.0",
    },
  ]);

  // Calling recordSignupLegalConsents again is idempotent
  await recordSignupLegalConsents(db, {
    userId: user.id,
    userAgent: "MorrowTestAgent/1.0",
  });
  assert.equal(
    sqlite
      .prepare("SELECT COUNT(*) AS c FROM user_legal_consents WHERE user_id = ?")
      .get(user.id).c,
    2,
  );

  // Browser cookie consent from before signup was stored in DB
  const storedCookie = await getUserCookieConsent(db, user.id);
  assert.deepEqual(storedCookie, {
    choice: "accepted",
    decidedAt: cookieTime,
  });
});

test("refund policy consent is recorded per attempted paid payment (declined, failed, checkout_created, completed, plan_updated)", async (t) => {
  const { sqlite, db } = createD1Fixture(t);
  sqlite
    .prepare("INSERT INTO users (id, email, name) VALUES ('usr_1', 'owner@test.dev', 'Owner')")
    .run();
  sqlite
    .prepare("INSERT INTO workspaces (id, name, created_by) VALUES ('ws_1', 'Acme', 'usr_1')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('ws_1', 'usr_1', 'owner')",
    )
    .run();

  // Free plan change needs no refund consent and creates no record
  let freeCalled = false;
  await runConsentedPlanChange(
    db,
    {
      userId: "usr_1",
      workspaceId: "ws_1",
      planId: "free",
      billingInterval: "monthly",
      refundPolicyAccepted: false,
    },
    async () => {
      freeCalled = true;
      return { mode: "updated_in_place" };
    },
  );
  assert.equal(freeCalled, true);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS c FROM refund_policy_consents").get().c,
    0,
  );

  // 1. Attempt without refund policy agreement -> recorded as 'declined', provider never called
  let providerCalled = false;
  await assert.rejects(
    () =>
      runConsentedPlanChange(
        db,
        {
          userId: "usr_1",
          workspaceId: "ws_1",
          planId: "growth",
          billingInterval: "monthly",
          refundPolicyAccepted: false,
          userAgent: "Browser/1",
        },
        async () => {
          providerCalled = true;
          return { mode: "checkout_redirect", checkoutSessionId: "chk_1" };
        },
      ),
    (error) => {
      assert.equal(error.message, REFUND_CONSENT_REQUIRED_MESSAGE);
      assert.equal(
        toUserFacingErrorMessage(error),
        REFUND_CONSENT_REQUIRED_MESSAGE,
      );
      return true;
    },
  );
  assert.equal(providerCalled, false);

  // 2. Attempt with agreement that fails at payment provider -> recorded as 'failed' with error_message
  await assert.rejects(
    () =>
      runConsentedPlanChange(
        db,
        {
          userId: "usr_1",
          workspaceId: "ws_1",
          planId: "growth",
          billingInterval: "monthly",
          refundPolicyAccepted: true,
          userAgent: "Browser/1",
        },
        async () => {
          throw new Error("Polar checkout creation failed: HTTP 502");
        },
      ),
    /HTTP 502/,
  );

  // 3. Attempt with agreement that creates Polar checkout -> recorded as 'checkout_created', then webhook completes it
  const polarEnv = {
    DB: db,
    MORROW_APP_URL: "https://morrow.example.com",
    POLAR_ACCESS_TOKEN: "test-token",
    POLAR_ORGANIZATION_ID: "org_consent_test",
    POLAR_WEBHOOK_SECRET: "consent-test-webhook-secret-1234",
    POLAR_GROWTH_MONTHLY_PRODUCT_ID: "prod_growth_m_1",
    POLAR_GROWTH_ANNUAL_PRODUCT_ID: "prod_growth_a_1",
    POLAR_SCALE_MONTHLY_PRODUCT_ID: "prod_scale_m_1",
    POLAR_SCALE_ANNUAL_PRODUCT_ID: "prod_scale_a_1",
  };
  const checkoutResult = await runConsentedPlanChange(
    db,
    {
      userId: "usr_1",
      workspaceId: "ws_1",
      planId: "growth",
      billingInterval: "monthly",
      refundPolicyAccepted: true,
      userAgent: "Browser/1",
    },
    () =>
      initiateOrUpdateWorkspaceSubscription(
        polarEnv,
        {
          actorUserId: "usr_1",
          actorEmail: "owner@test.dev",
          actorName: "Owner",
          workspaceId: "ws_1",
          planId: "growth",
          billingInterval: "monthly",
        },
        async () =>
          new Response(
            JSON.stringify({
              id: "chk_polar_99",
              url: "https://buy.polar.sh/polar_cl_chk_99",
            }),
            { status: 201 },
          ),
      ),
  );
  assert.equal(checkoutResult.mode, "checkout_redirect");

  const beforeWebhook = {
    ...sqlite
      .prepare(
        "SELECT outcome, consented, checkout_session_id FROM refund_policy_consents WHERE checkout_session_id = ?",
      )
      .get(checkoutResult.checkoutSessionId),
  };
  assert.deepEqual(beforeWebhook, {
    outcome: "checkout_created",
    consented: 1,
    checkout_session_id: checkoutResult.checkoutSessionId,
  });

  // Polar webhook completes the checkout session -> refund consent marked 'completed'
  const webhookBody = JSON.stringify({
    type: "subscription.created",
    data: {
      id: "sub_polar_99",
      status: "active",
      cancel_at_period_end: false,
      customer_id: "cus_99",
      product_id: "prod_growth_m_1",
      current_period_end: "2027-01-01T00:00:00.000Z",
      modified_at: "2026-12-01T00:00:00.000Z",
      metadata: {
        workspace_id: "ws_1",
        actor_user_id: "usr_1",
        checkout_session_id: checkoutResult.checkoutSessionId,
      },
      product: {
        id: "prod_growth_m_1",
        organization_id: "org_consent_test",
      },
    },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const webhookResult = await processPolarWebhook(polarEnv, {
    rawBody: webhookBody,
    webhookId: "msg_complete_99",
    webhookTimestamp: ts,
    signatureHeader: computePolarSignature(
      webhookBody,
      polarEnv.POLAR_WEBHOOK_SECRET,
      "msg_complete_99",
      ts,
    ),
  });
  assert.equal(webhookResult.outcome, "processed");

  // 4. In-place upgrade attempt -> separate row recorded with outcome = 'plan_updated'
  await runConsentedPlanChange(
    db,
    {
      userId: "usr_1",
      workspaceId: "ws_1",
      planId: "scale",
      billingInterval: "annual",
      refundPolicyAccepted: true,
    },
    async () => ({ mode: "updated_in_place" }),
  );

  const allRows = sqlite
    .prepare(
      "SELECT target_plan_id, billing_interval, policy_version, consented, outcome, error_message FROM refund_policy_consents ORDER BY rowid ASC",
    )
    .all();
  assert.equal(allRows.length, 4);
  assert.deepEqual(
    allRows.map((r) => ({
      plan: r.target_plan_id,
      interval: r.billing_interval,
      version: r.policy_version,
      consented: r.consented,
      outcome: r.outcome,
    })),
    [
      {
        plan: "growth",
        interval: "monthly",
        version: REFUND_POLICY_VERSION,
        consented: 0,
        outcome: "declined",
      },
      {
        plan: "growth",
        interval: "monthly",
        version: REFUND_POLICY_VERSION,
        consented: 1,
        outcome: "failed",
      },
      {
        plan: "growth",
        interval: "monthly",
        version: REFUND_POLICY_VERSION,
        consented: 1,
        outcome: "completed",
      },
      {
        plan: "scale",
        interval: "annual",
        version: REFUND_POLICY_VERSION,
        consented: 1,
        outcome: "plan_updated",
      },
    ],
  );
  assert.match(allRows[1].error_message, /HTTP 502/);
});

test("cookie consent decision state machine covers anonymous visits, 7-day reprompt, permanent accept, and cross-session overrides", () => {
  const now = new Date("2026-11-27T12:00:00.000Z");
  const threeDaysAgo = "2026-11-24T12:00:00.000Z";
  const sixDays23HoursAgo = "2026-11-20T13:00:00.000Z";
  const sevenDaysAgo = "2026-11-20T12:00:00.000Z";
  const oneYearAgo = "2025-11-27T12:00:00.000Z";
  const oneMinuteAgo = "2026-11-27T11:59:00.000Z";

  // 1. Random visitor who has never chosen -> prompt
  assert.deepEqual(
    decideConsentState({ local: null, server: null, authenticated: false, now }),
    { effective: null, syncToServer: false, prompt: true },
  );

  // 2. Random visitor who rejected -> still prompts on every visit
  assert.deepEqual(
    decideConsentState({
      local: { choice: "rejected", decidedAt: oneMinuteAgo },
      server: null,
      authenticated: false,
      now,
    }),
    {
      effective: { choice: "rejected", decidedAt: oneMinuteAgo },
      syncToServer: false,
      prompt: true,
    },
  );

  // 3. Random visitor who accepted -> does not prompt as long as cookie persists
  assert.deepEqual(
    decideConsentState({
      local: { choice: "accepted", decidedAt: oneYearAgo },
      server: null,
      authenticated: false,
      now,
    }),
    {
      effective: { choice: "accepted", decidedAt: oneYearAgo },
      syncToServer: false,
      prompt: false,
    },
  );

  // 4. Visitor accepted then signed in -> syncs to DB, does not prompt
  assert.deepEqual(
    decideConsentState({
      local: { choice: "accepted", decidedAt: oneMinuteAgo },
      server: null,
      authenticated: true,
      now,
    }),
    {
      effective: { choice: "accepted", decidedAt: oneMinuteAgo },
      syncToServer: true,
      prompt: false,
    },
  );

  // 5. Signed-in user who accepted in DB -> never prompted again (even with no local cookie)
  assert.deepEqual(
    decideConsentState({
      local: null,
      server: { choice: "accepted", decidedAt: oneYearAgo },
      authenticated: true,
      now,
    }),
    {
      effective: { choice: "accepted", decidedAt: oneYearAgo },
      syncToServer: false,
      prompt: false,
    },
  );

  // 6. Signed-in user who rejected in DB < 7 days ago -> not prompted yet
  assert.equal(
    decideConsentState({
      local: null,
      server: { choice: "rejected", decidedAt: sixDays23HoursAgo },
      authenticated: true,
      now,
    }).prompt,
    false,
  );

  // 7. Signed-in user who rejected in DB >= 7 days ago -> prompted again
  assert.equal(
    decideConsentState({
      local: null,
      server: { choice: "rejected", decidedAt: sevenDaysAgo },
      authenticated: true,
      now,
    }).prompt,
    true,
  );

  // 8. User rejected in DB before, then accepted while logged out and logged in -> updates DB to accepted
  assert.deepEqual(
    decideConsentState({
      local: { choice: "accepted", decidedAt: oneMinuteAgo },
      server: { choice: "rejected", decidedAt: threeDaysAgo },
      authenticated: true,
      now,
    }),
    {
      effective: { choice: "accepted", decidedAt: oneMinuteAgo },
      syncToServer: true,
      prompt: false,
    },
  );

  // 9. User accepted in DB before, browser lost track, user clicked reject then logged in -> updates DB to rejected & enters 7-day cycle
  assert.deepEqual(
    decideConsentState({
      local: { choice: "rejected", decidedAt: oneMinuteAgo },
      server: { choice: "accepted", decidedAt: threeDaysAgo },
      authenticated: true,
      now,
    }),
    {
      effective: { choice: "rejected", decidedAt: oneMinuteAgo },
      syncToServer: true,
      prompt: false,
    },
  );

  // 10. Older browser cookie does not overwrite newer server choice
  assert.deepEqual(
    decideConsentState({
      local: { choice: "rejected", decidedAt: sevenDaysAgo },
      server: { choice: "accepted", decidedAt: threeDaysAgo },
      authenticated: true,
      now,
    }),
    {
      effective: { choice: "accepted", decidedAt: threeDaysAgo },
      syncToServer: false,
      prompt: false,
    },
  );

  // Cookie serialization / parsing / header extraction / timestamp clamping
  const encoded = serializeConsentCookie({ choice: "accepted", decidedAt: now.toISOString() });
  assert.deepEqual(parseConsentCookie(encoded), {
    choice: "accepted",
    decidedAt: now.toISOString(),
  });
  assert.deepEqual(
    parseConsentCookieFromHeader(`other=1; ${COOKIE_CONSENT_COOKIE_NAME}=${encoded}; foo=bar`),
    { choice: "accepted", decidedAt: now.toISOString() },
  );
  assert.equal(parseConsentCookie("bogus|not-a-date"), null);
  assert.equal(normalizeDecidedAt("2099-01-01T00:00:00.000Z", now), now.toISOString());
  assert.equal(normalizeDecidedAt("not-a-date", now), now.toISOString());
});

test("cookie consent API enforces auth, origin, size, validation, and newest-wins DB persistence", async (t) => {
  const { sqlite, db } = createD1Fixture(t);
  sqlite
    .prepare("INSERT INTO users (id, email, name) VALUES ('usr_c', 'cookie@test.dev', 'Cookie User')")
    .run();

  let currentSession = null;
  const handlers = createCookieConsentHandlers(
    { DB: db },
    { api: { getSession: async () => currentSession } },
  );

  // Unauthenticated GET returns authenticated: false, consent: null with no-store
  const anonGet = await handlers.GET(
    new Request("https://morrow.example.com/api/cookie-consent"),
  );
  assert.equal(anonGet.status, 200);
  assert.equal(anonGet.headers.get("cache-control"), "no-store");
  assert.deepEqual(await anonGet.json(), { authenticated: false, consent: null });

  // Unauthenticated POST returns 401
  const anonPost = await handlers.POST(
    new Request("https://morrow.example.com/api/cookie-consent", {
      method: "POST",
      headers: {
        Origin: "https://morrow.example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ choice: "accepted" }),
    }),
  );
  assert.equal(anonPost.status, 401);

  currentSession = { user: { id: "usr_c" } };

  // Cross-origin POST rejected with 403
  const crossOrigin = await handlers.POST(
    new Request("https://morrow.example.com/api/cookie-consent", {
      method: "POST",
      headers: {
        Origin: "https://evil.example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ choice: "accepted" }),
    }),
  );
  assert.equal(crossOrigin.status, 403);

  // Non-JSON content-type rejected with 415
  const badType = await handlers.POST(
    new Request("https://morrow.example.com/api/cookie-consent", {
      method: "POST",
      headers: { Origin: "https://morrow.example.com", "Content-Type": "text/plain" },
      body: "accepted",
    }),
  );
  assert.equal(badType.status, 415);

  // Oversized body rejected with 413
  const huge = await handlers.POST(
    new Request("https://morrow.example.com/api/cookie-consent", {
      method: "POST",
      headers: {
        Origin: "https://morrow.example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ choice: "accepted", pad: "x".repeat(3000) }),
    }),
  );
  assert.equal(huge.status, 413);

  // Invalid choice rejected with 400
  const invalidChoice = await handlers.POST(
    new Request("https://morrow.example.com/api/cookie-consent", {
      method: "POST",
      headers: {
        Origin: "https://morrow.example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ choice: "maybe" }),
    }),
  );
  assert.equal(invalidChoice.status, 400);

  // Valid accepted choice saves and is returned by GET
  const t1 = new Date(Date.now() - 10_000).toISOString();
  const save1 = await handlers.POST(
    new Request("https://morrow.example.com/api/cookie-consent", {
      method: "POST",
      headers: {
        Origin: "https://morrow.example.com",
        "Content-Type": "application/json",
        "User-Agent": "ConsentTest/1",
      },
      body: JSON.stringify({ choice: "accepted", decidedAt: t1 }),
    }),
  );
  assert.equal(save1.status, 200);
  assert.deepEqual(await save1.json(), {
    authenticated: true,
    consent: { choice: "accepted", decidedAt: t1 },
  });

  // Newer rejected choice overwrites older accepted choice
  const t2 = new Date(Date.now() - 2_000).toISOString();
  const save2 = await handlers.POST(
    new Request("https://morrow.example.com/api/cookie-consent", {
      method: "POST",
      headers: {
        Origin: "https://morrow.example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ choice: "rejected", decidedAt: t2 }),
    }),
  );
  assert.equal(save2.status, 200);
  assert.deepEqual(await save2.json(), {
    authenticated: true,
    consent: { choice: "rejected", decidedAt: t2 },
  });

  // Older timestamp does NOT overwrite newer choice, and event history records applied = 0
  const stale = await saveUserCookieConsent(db, {
    userId: "usr_c",
    choice: "accepted",
    decidedAt: t1,
  });
  assert.equal(stale.applied, false);
  assert.equal(stale.record.choice, "rejected");

  const events = sqlite
    .prepare("SELECT choice, applied FROM cookie_consent_events WHERE user_id = 'usr_c' ORDER BY rowid ASC")
    .all()
    .map((r) => ({ ...r }));
  assert.deepEqual(events, [
    { choice: "accepted", applied: 1 },
    { choice: "rejected", applied: 1 },
    { choice: "accepted", applied: 0 },
  ]);

  const authedGet = await handlers.GET(
    new Request("https://morrow.example.com/api/cookie-consent"),
  );
  assert.deepEqual(await authedGet.json(), {
    authenticated: true,
    consent: { choice: "rejected", decidedAt: t2 },
  });
});
