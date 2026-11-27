import type { D1DatabaseLike } from "../worker/external-notifications.ts";

/**
 * Bump a version when the matching legal page changes in a way that needs fresh
 * consent. Stored with every consent record so we can show exactly what was accepted.
 */
export const TERMS_OF_SERVICE_VERSION = "2026-11-27";
export const PRIVACY_POLICY_VERSION = "2026-11-27";
export const REFUND_POLICY_VERSION = "2026-11-27";

/** Header the sign-up form sends once the "Terms and Privacy" box is ticked. */
export const TERMS_ACCEPTED_HEADER = "x-morrow-terms-accepted";

export const TERMS_REQUIRED_MESSAGE =
  "Please agree to the Terms of Service and Privacy Policy before creating an account.";

export const REFUND_CONSENT_REQUIRED_MESSAGE =
  "Please agree to the Refund Policy before subscribing.";

const MAX_USER_AGENT_LENGTH = 300;
const MAX_ERROR_LENGTH = 500;

function clean(value: string | null | undefined, max: number): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/** Records acceptance of the Terms of Service and Privacy Policy at sign-up. Idempotent. */
export async function recordSignupLegalConsents(
  db: D1DatabaseLike,
  input: { userId: string; userAgent?: string | null },
): Promise<void> {
  const userAgent = clean(input.userAgent, MAX_USER_AGENT_LENGTH);
  const documents = [
    ["terms_of_service", TERMS_OF_SERVICE_VERSION],
    ["privacy_policy", PRIVACY_POLICY_VERSION],
  ] as const;

  const statements = documents.map(([document, version]) =>
    db
      .prepare(
        `
          INSERT INTO user_legal_consents (
            id, user_id, document, document_version, accepted_at, user_agent
          )
          VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, ?)
          ON CONFLICT(user_id, document, document_version) DO NOTHING
        `,
      )
      .bind(crypto.randomUUID(), input.userId, document, version, userAgent),
  );

  if (typeof db.batch === "function") {
    await db.batch(statements);
  } else {
    for (const statement of statements) {
      await statement.run();
    }
  }
}

export interface PlanChangeConsentInput {
  userId: string;
  workspaceId: string;
  planId: string;
  billingInterval?: string | null;
  refundPolicyAccepted: boolean;
  userAgent?: string | null;
}

export interface PlanChangeOutcome {
  mode: "checkout_redirect" | "updated_in_place";
  checkoutSessionId?: string | null;
}

/**
 * Wraps a paid plan change so every attempt is recorded, whether it was declined,
 * failed or succeeded.
 *
 * - Free plan changes involve no payment, so no consent is needed or recorded.
 * - The consent row is written before the provider is called. If that write fails the
 *   attempt is aborted (fail closed) rather than charging without a record.
 * - Without acceptance the attempt is recorded as 'declined' and rejected.
 */
export async function runConsentedPlanChange<T extends PlanChangeOutcome>(
  db: D1DatabaseLike,
  input: PlanChangeConsentInput,
  perform: () => Promise<T>,
): Promise<T> {
  const planId = input.planId.trim().toLowerCase();
  if (planId === "free") {
    return perform();
  }

  const interval = input.billingInterval?.trim().toLowerCase();
  const billingInterval =
    interval === "monthly" || interval === "annual" ? interval : null;
  const consentId = crypto.randomUUID();

  await db
    .prepare(
      `
        INSERT INTO refund_policy_consents (
          id, user_id, workspace_id, target_plan_id, billing_interval,
          policy_version, consented, outcome, user_agent
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    )
    .bind(
      consentId,
      input.userId,
      input.workspaceId,
      planId.slice(0, 40),
      billingInterval,
      REFUND_POLICY_VERSION,
      input.refundPolicyAccepted ? 1 : 0,
      input.refundPolicyAccepted ? "attempted" : "declined",
      clean(input.userAgent, MAX_USER_AGENT_LENGTH),
    )
    .run();

  if (!input.refundPolicyAccepted) {
    throw new Error(REFUND_CONSENT_REQUIRED_MESSAGE);
  }

  let result: T;
  try {
    result = await perform();
  } catch (error) {
    await updateConsentOutcome(db, consentId, {
      outcome: "failed",
      errorMessage: error instanceof Error ? error.message : "Unknown error",
    });
    throw error;
  }

  await updateConsentOutcome(db, consentId, {
    outcome:
      result.mode === "checkout_redirect" ? "checkout_created" : "plan_updated",
    checkoutSessionId: result.checkoutSessionId ?? null,
  });
  return result;
}

async function updateConsentOutcome(
  db: D1DatabaseLike,
  consentId: string,
  update: {
    outcome: "checkout_created" | "plan_updated" | "failed";
    checkoutSessionId?: string | null;
    errorMessage?: string;
  },
): Promise<void> {
  try {
    await db
      .prepare(
        `
          UPDATE refund_policy_consents
          SET
            outcome = ?,
            checkout_session_id = COALESCE(?, checkout_session_id),
            error_message = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `,
      )
      .bind(
        update.outcome,
        update.checkoutSessionId ?? null,
        clean(update.errorMessage, MAX_ERROR_LENGTH),
        consentId,
      )
      .run();
  } catch (error) {
    // The attempt itself already happened; surface the audit gap without masking the real result.
    console.error("Failed to update refund consent outcome", {
      consentId,
      outcome: update.outcome,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
