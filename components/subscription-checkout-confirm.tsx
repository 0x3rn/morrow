"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import {
  toUserFacingErrorMessage,
  type WorkspaceActionResult,
} from "@/lib/user-facing-error";
import { useWorkspaceFeedback } from "./workspace-feedback";

export interface SubscriptionCheckoutConfirmProps {
  planId: string;
  planName: string;
  planTagline: string;
  billingInterval: "monthly" | "annual";
  monthlyPriceUsd: number;
  annualTotalUsd: number;
  triggerLabel: string;
  triggerClassName: string;
  disabled?: boolean;
  pendingLabel: string;
  isCheckoutRedirect: boolean;
  action: (data: FormData) => Promise<WorkspaceActionResult>;
  successMessage: string;
}

export function SubscriptionCheckoutConfirm({
  planId,
  planName,
  planTagline,
  billingInterval,
  monthlyPriceUsd,
  annualTotalUsd,
  triggerLabel,
  triggerClassName,
  disabled,
  pendingLabel,
  isCheckoutRedirect,
  action,
  successMessage,
}: SubscriptionCheckoutConfirmProps) {
  const router = useRouter();
  const notify = useWorkspaceFeedback();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const checkboxRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const titleId = useId();
  const checkboxId = useId();
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function openDialog() {
    setAgreed(false);
    setError("");
    dialogRef.current?.showModal();
    requestAnimationFrame(() => {
      checkboxRef.current?.focus({ preventScroll: true });
    });
  }

  function closeDialog() {
    if (pending) return;
    dialogRef.current?.close();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!agreed || inFlight.current) {
      return;
    }

    const formData = new FormData();
    formData.set("planId", planId);
    formData.set("billingInterval", billingInterval);
    formData.set("refundPolicyAccepted", "true");

    inFlight.current = true;
    setError("");

    startTransition(async () => {
      try {
        const result = await action(formData);
        if (result.error && result.error.trim().length > 0) {
          setError(toUserFacingErrorMessage(result.error));
          return;
        }
        if (result.checkoutUrl && result.checkoutUrl.startsWith("https://")) {
          window.location.assign(result.checkoutUrl);
          return;
        }
        dialogRef.current?.close();
        notify(successMessage);
        router.refresh();
      } catch (err) {
        setError(toUserFacingErrorMessage(err));
      } finally {
        inFlight.current = false;
      }
    });
  }

  const priceLine =
    billingInterval === "annual"
      ? `$${monthlyPriceUsd} / month · Billed annually ($${annualTotalUsd}/yr)`
      : `$${monthlyPriceUsd} / month · Billed monthly`;

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        className={triggerClassName}
        aria-haspopup="dialog"
        onClick={openDialog}
      >
        {triggerLabel}
      </button>

      <dialog
        ref={dialogRef}
        className="workspace-switcher-dialog billing-confirm-dialog"
        aria-labelledby={titleId}
        onCancel={(event) => {
          if (pending) {
            event.preventDefault();
          }
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            closeDialog();
          }
        }}
      >
        <div className="workspace-panel-heading">
          <h2 id={titleId}>Confirm subscription</h2>
          <button
            type="button"
            className="workspace-panel-close"
            aria-label="Close subscription confirmation"
            disabled={pending}
            onClick={closeDialog}
          >
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit} className="workspace-switcher-dialog-body">
          <div className="billing-confirm-summary">
            <div className="billing-confirm-summary-eyebrow">
              Selected subscription
            </div>
            <div className="billing-confirm-summary-header">
              <strong>{planName}</strong>
              <span className="workspace-badge">
                {billingInterval === "annual" ? "Annual" : "Monthly"}
              </span>
            </div>
            <div className="billing-confirm-summary-price">{priceLine}</div>
            <p className="workspace-meta">{planTagline}</p>
          </div>

          <div className="billing-confirm-policy">
            <p>
              By subscribing, you agree to the terms of the{" "}
              <Link href="/refund" target="_blank" rel="noopener noreferrer">
                Refund Policy
              </Link>
              :
            </p>
            <ul>
              <li>
                Subscriptions renew automatically unless canceled before the
                next billing date.
              </li>
              <li>
                All subscription payments are final and non-refundable, except
                for verified unresolvable platform technical issues reported
                within 7 days or confirmed billing errors.
              </li>
              <li>
                You can cancel future renewals anytime from Billing and keep
                access until the end of your current period.
              </li>
            </ul>
          </div>

          <label className="billing-confirm-checkbox" htmlFor={checkboxId}>
            <input
              ref={checkboxRef}
              id={checkboxId}
              type="checkbox"
              checked={agreed}
              disabled={pending}
              onChange={(event) => setAgreed(event.target.checked)}
            />
            <span>
              I agree to the{" "}
              <Link href="/refund" target="_blank" rel="noopener noreferrer">
                Refund Policy
              </Link>
              .
            </span>
          </label>

          {error && (
            <p className="account-error" role="alert">
              {error}
            </p>
          )}

          <div className="workspace-switcher-actions">
            <button
              type="submit"
              className="workspace-primary"
              disabled={!agreed || pending}
            >
              {pending
                ? pendingLabel
                : isCheckoutRedirect
                  ? "Proceed to checkout"
                  : "Confirm subscription"}
            </button>
            <button
              type="button"
              className="workspace-panel-trigger workspace-panel-secondary"
              disabled={pending}
              onClick={closeDialog}
            >
              Cancel
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
