# Commercial billing and affiliate operations

This runbook describes the manually operated Stripe commercial billing flow. Private offers don't grant tenant access. A checkout sent from a client's page does decide it: see [Billing status](#billing-status). Tenant usage billing remains a separate system.

## Billing status

A platform admin sends a checkout from `/internal/clients/new` (name, email, setup fee, monthly fee) or from a client's **Setup** tab. This creates the prices and a Stripe Payment Link that can be paid once, with `tenant_id` in its metadata, and emails it. The console waits for payment and updates itself.

| `tenant_billing.status` | Meaning |
| --- | --- |
| No row | Not billed this way. Nothing is blocked. |
| `pending` | The checkout is unpaid. The client can't be activated. |
| `active` | Paid. The client still has to pass the setup checklist before calls are answered. |
| `suspended` | A monthly payment failed, or the subscription ended. Blocked at once. |

`POST /api/webhooks/stripe` is the only thing that changes the status after a checkout is sent. It verifies the signature, skips event ids it has already handled, then reads the subscription from Stripe and applies what Stripe says now, so late and out-of-order events converge. There is no return page of ours: Stripe shows its own confirmation.

While a client is suspended:

- The dashboard, its API, `/api/v1` and MCP return 402 `account_suspended`. Only `/payment-required`, billing and account routes open.
- Calls are refused, not forwarded. The caller is saved and emailed to the owner first; if that fails, the webhook returns 503 so the event is delivered again.
- Texts, website chats, website leads and email leads are saved and emailed in full, whatever the owner's alert preferences. If nobody has accepted the invitation yet, they go to the billing email.
- A caller who hides their number can only be reported without one.

After a failed payment, the owner gets one email with a link to `/payment-required`, which opens a new Customer Portal session, and Stripe's own invoice link. `invoice.paid` turns the client back on. A canceled subscription needs a new checkout.

The Customer Portal must be configured in Stripe, in test mode and in live mode separately. Register these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, plus the refund and dispute events below.

## Custom offers and checkout

Superadmins can create an offer in `/internal/commercial` with any monthly amount and a one-time setup fee, including zero. An offer can be named freely and does not need a catalog plan. Starter, Growth, and Pro are optional private presets; the migration creates no public plan rows and new catalog rows are private by default. An affiliate is optional. Offer amounts are snapshotted server-side, and the customer pays through Stripe Checkout at `/checkout/{opaque-token}` (or `/checkout/affiliate/{referral-code}`). The browser return page is not proof of payment: a verified Stripe webhook marks payment. Stripe webhook event IDs and object IDs are unique, invoice commissions use unique source keys, and retries return success after an event has already been processed.

After payment, an administrator manually provisions the tenant and associates the commercial customer with it. The association is one-to-one and cannot be silently reassigned. The tenant owner then sees contracted commercial pricing, invoices, and payment status at `/settings/plan`. This association does not update Polar billing accounts, legacy tenant plans, entitlements, or services.

## Provider behavior

| Tenant state | Polar checkout and portal | Stripe commercial billing |
| --- | --- | --- |
| Existing Polar tenant, no commercial association or open Stripe offer | Continues to work normally. | May be associated by an administrator only after checking for existing Polar billing. Association and offer creation reject a chargeable Polar subscription or pending Polar checkout. |
| Tenant linked to a Stripe commercial customer, awaiting payment or with an open offer | Polar checkout is blocked while the Stripe flow is pending. | Offer checkout remains available. The Stripe portal is not available until Stripe customer linkage exists. |
| Tenant has a Stripe customer or subscription | Polar checkout is blocked; the Polar portal endpoint returns 409. | Tenant owner sees commercial status, invoice history, and contracted price; portal sessions are created only after tenant authorization and resolve the mapped Stripe customer. |
| Tenant has only a canceled/expired Polar subscription | Polar flow is allowed, subject to normal existing billing rules. | Commercial billing is independent. |
| Commercial prospect has no tenant association yet | Existing tenant billing is unaffected. | Checkout works without Polar. The administrator must check for a pre-existing Polar customer before associating/provisioning; the system does not match identities by email or transfer subscriptions. |

The tenant plan and usage display remains operational entitlement data. For a Stripe-linked tenant, the old Polar catalog amount and legacy transaction list are hidden as a contracted price; Stripe commercial price and invoices are shown instead. Stripe commercial events never require a Polar subscription. A customer with an unassociated Polar subscription cannot be detected from an email-only Stripe prospect, so manual identity review is required before association.

## Affiliates, commissions, and payouts

Authenticated users can open `/affiliate`. The portal creates or loads only the signed-in user's affiliate profile and returns only that profile's referral link, counts, commissions, and payouts. It shows referred/paid customers, active subscriptions, pending and available balances, paid history, and reversal debt. Attribution is attached through the dedicated affiliate checkout link; there is no marketing-site first-touch cookie or attribution reassignment.

Recurring commissions use the affiliate rate snapshotted onto the customer, defaulting to 25%, and have a 30-day hold. Each paid invoice has one commission source key, so webhook retries do not create another commission. Partial refunds adjust unpaid commission from the original invoice amounts; paid commissions remain in history and a negative reversal is recorded. Chargebacks hold pending/available commissions; a lost dispute voids unpaid commission and records a reversal against paid commission. Later manual payout entries offset outstanding reversal debt before recording net paid funds. Payouts are manual and the external reference is recorded only after transfer completion.

## Affiliate inquiries and estimated pricing

An active affiliate can share `/checkout/affiliate/{referral-code}` or submit an opportunity from **Pricing calculator** in the affiliate portal. An inquiry remains available when the catalog has zero public plans or Stripe checkout is disabled. The affiliate account or referral code supplies attribution. The first accepted attribution for a normalized business email is retained, and repeat submissions receive the same acknowledgement. Affiliates see their own progress, one indicative estimate, and booked commission from the existing ledger.

In `/internal/commercial`, open **Pricing assumptions** to enter verified unit rates in USD, conversion and usage assumptions, the fixed and percentage fees for one recurring Stripe charge, the safety buffer, setup fee, margin targets, commercial floor, and rounding increment. Enter `0` explicitly for an applicable cost that is known to be zero. An unset applicable cost or requested capability that cannot be quoted blocks the estimate and referral offer approval while keeping inquiries available. SMS remains unavailable for these quotes. The initial margin targets are 75% before and 50% after commission. A selected referral uses the applicable affiliate agreement.

`C` is the rounded-up operating cost including the buffer and fixed payment fee. `F` is the payment processing rate and `A` is the applicable commission rate. At price `P`, the modeled contribution margins are `(P − C − P × F) / P` before commission and `(P − C − P × F − P × A) / P` after commission. The financial floor is the larger of `C / (1 − F − Mpre)` and `C / (1 − F − A − Mpost)`. The calculator rejects nonpositive denominators, applies the commercial floor, and rounds upward to the configured increment. With $100 in costs, 0% variable fees and 25% commission, the default margins require $400 per month. The estimated commission is $100 and contribution after commission is $200. Contribution excludes taxes and expenses outside the modeled cost inputs.

Review the referral and adjust estimated usage or proposed terms. Choose **Use estimate in private offer** and confirm the prefilled offer. Issuance recalculates pricing from the current configuration and referral inputs, checks the included usage, and preserves the affiliate. Pricing below policy requires an explicit override and justification by an MFA-verified superadmin. Configuration updates and offer approvals go to the existing audit trail. Share the private checkout link and choose **Mark offer sent** when delivery has occurred. Closing an inquiry closes the pipeline entry. To disable an issued link, use the existing offer-revoke action. The pipeline shows conversion after verified Stripe payment. Eligible recurring line items credit commission under the existing hold, refund, dispute, and payout rules.

The internal calculation and approval snapshot preserve assumptions, usage and commercial terms. Future settings apply to new estimates and approvals. Previously approved private terms are retained. The review panel can compare approved estimates with available month-to-date calls, voice minutes, provider costs and direct contribution after a customer is associated with a tenant. The current month may be incomplete and missing telemetry stays unavailable. Estimate allowances are commercial terms for operator review. Tenant entitlement updates and onboarding remain manual. The existing public catalog and standalone offer editors keep their established terms and validation.

### Rollout and rollback

1. Apply additive migration `0097_commercial_referral_pricing.sql` via the normal migrator and verify forced RLS before starting the new admin build. Keep the existing affiliate feature flag, Stripe configuration, webhook and commission settings for the intended environment.
2. Enter verified operating assumptions in the internal console. Confirm that an unset cost blocks a quote, save the verified rates, and compare a quote with independently calculated expected numbers.
3. Use an active test affiliate to submit an inquiry through their link without a public plan. Check that the affiliate can see their referral, the internal console shows the same attribution, and a private offer inherits that attribution. In a test environment, settle through Stripe test mode and check the webhook, conversion and commission ledger before enabling real onboarding.
4. To roll back an approved rollout, restore the previous application image and leave migration `0097` and its data in place. Inquiries and estimate tracking will pause until the new admin build returns. Issued private checkout URLs and verified Stripe records use the existing commercial tables and continue through the previous checkout and webhook paths. Review any in-flight inquiries before resuming. Do not revert pricing by rewriting old offers or subscriptions.

## Configuration and operations

Set `STRIPE_BILLING_ENABLED=true`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and canonical HTTPS `APP_BASE_URL`. Keep keys server-only. Register `POST /api/webhooks/stripe` for checkout completion/async payment outcomes, invoice paid/failed, subscription create/update/delete, charge refunds, and dispute lifecycle events. Stripe retries non-2xx webhook responses; processing and financial mutations share a database transaction. Mapping failures are retryable and require operator diagnosis. Use Stripe test mode for manual acceptance checks; do not treat this document as authorization to perform live transactions.

Admin operations require the existing superadmin session and MFA gate. Offer, preset, affiliate, association, and payout changes are audit logged. Offer tokens are random bearer secrets stored as SHA-256 digests. Checkout session retries reuse the active session/idempotency key. A new session is only attempted after the prior session expires or the operator rotates the link.

## Scope and limitations

Plans and offers are USD. Tax treatment, invoicing policy, dunning, chargeback response, and the actual payout transfer remain operator responsibilities. For private offers, tenant provisioning and association are manual, and an unpaid invoice doesn't suspend the client. Nothing here deploys Railway resources, provisions Twilio, or automates payouts. Subscription MRR is a current active-subscription snapshot, not revenue recognition.

Migration `0085_commercial_stripe.sql` is additive and registered in the raw migration list. This audit did not apply it. A rollout still requires a separately planned deployment and migration. Keep the tables and records on application rollback; dropping them would erase billing, webhook-idempotency, audit, and commission history.
