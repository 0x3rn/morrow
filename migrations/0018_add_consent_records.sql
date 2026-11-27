/*
 * THE-31 — Record user consent
 *
 * 1. user_legal_consents: one row per account and legal document version accepted
 *    at sign-up (Terms of Service and Privacy Policy).
 * 2. refund_policy_consents: one row per attempted paid plan change. A row is written
 *    BEFORE the payment provider is called so that declined, failed and successful
 *    attempts are all on record. Rows are retained if the user or workspace is later
 *    deleted (foreign keys SET NULL) because they are an audit trail.
 * 3. cookie_consents: the latest optional-cookie (analytics) choice of each signed-in
 *    user. 'accepted' is permanent; 'rejected' is asked again after 7 days.
 * 4. cookie_consent_events: append-only history of every cookie choice.
 */

CREATE TABLE user_legal_consents (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    document TEXT NOT NULL
        CHECK (document IN ('terms_of_service', 'privacy_policy')),
    document_version TEXT NOT NULL,
    accepted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    user_agent TEXT,

    FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE,

    UNIQUE (user_id, document, document_version)
);

CREATE TABLE refund_policy_consents (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    workspace_id TEXT,
    target_plan_id TEXT NOT NULL,
    billing_interval TEXT
        CHECK (billing_interval IS NULL OR billing_interval IN ('monthly', 'annual')),
    policy_version TEXT NOT NULL,
    consented INTEGER NOT NULL
        CHECK (consented IN (0, 1)),
    outcome TEXT NOT NULL
        CHECK (
            outcome IN (
                'declined',
                'attempted',
                'checkout_created',
                'plan_updated',
                'failed',
                'completed'
            )
        ),
    checkout_session_id TEXT,
    error_message TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE SET NULL,

    FOREIGN KEY (workspace_id)
        REFERENCES workspaces(id)
        ON DELETE SET NULL
);

CREATE INDEX idx_refund_policy_consents_user_created
    ON refund_policy_consents (user_id, created_at DESC);

CREATE INDEX idx_refund_policy_consents_checkout_session
    ON refund_policy_consents (checkout_session_id)
    WHERE checkout_session_id IS NOT NULL;

CREATE TABLE cookie_consents (
    user_id TEXT PRIMARY KEY,
    choice TEXT NOT NULL
        CHECK (choice IN ('accepted', 'rejected')),
    decided_at TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE
);

CREATE TABLE cookie_consent_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    choice TEXT NOT NULL
        CHECK (choice IN ('accepted', 'rejected')),
    decided_at TEXT NOT NULL,
    applied INTEGER NOT NULL DEFAULT 1
        CHECK (applied IN (0, 1)),
    user_agent TEXT,
    recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE
);

CREATE INDEX idx_cookie_consent_events_user_recorded
    ON cookie_consent_events (user_id, recorded_at DESC);

PRAGMA optimize;
