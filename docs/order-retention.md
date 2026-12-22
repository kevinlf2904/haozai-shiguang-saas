# Order abuse-prevention retention

## Retention windows

- Per-tenant IP rate-limit hashes: 24 hours.
- Per-tenant phone rate-limit hashes: 24 hours.
- Per-tenant checkout idempotency records: 7 days. A key reused after expiry may create a new order; clients must generate a fresh UUID for a new checkout.
- Devices waiting for a ready notification (`order_ready_subscriptions`): deleted when the notification is sent or the order is cancelled, otherwise after 24 hours.
- Each tenant cleanup call deletes at most 500 stale rows from each table. The scheduled all-tenant function applies that bounded cleanup once per tenant.

This cleanup does **not** delete orders, order items, customer names, customer phone numbers, order notes, or public order-tracking links.

The privacy policy (`src/app/privacy/page.tsx`) promises that customer names, phone numbers and notes (order notes and per-item notes) are removed 2 years after the order was placed. **That removal is not implemented yet.** It must be running before the first order turns 2 years old (December 2028), and needs its own migration and approval because it changes production order data. If the period changes, update the policy page and this document together.

## Scheduled execution

Both deployment targets invoke the same shared cleanup helper (`src/lib/order-retention.mjs`) to run `cleanup_all_public_order_retention` daily at 03:17 UTC (11:17 Taiwan time):

- **Netlify (Pilot NT$0 default)**: `netlify/functions/order-retention.mjs` is configured as a Netlify Scheduled Function (`schedule: "17 3 * * *"`). Netlify runs scheduled functions only on published production deploys (never automatically on Deploy Previews) and logs only aggregate counts.
- **Vercel (preserved rollback target)**: `vercel.json` schedules `GET /api/cron/order-retention` at `17 3 * * *`. The route requires an exact `Authorization: Bearer <CRON_SECRET>` header compared in constant time.

Configure `CRON_SECRET` as a high-entropy server-only environment variable in the hosting project whenever `/api/cron/order-retention` is used. Never prefix it with `NEXT_PUBLIC_`, commit its value, or expose it to the browser. Both entry points fail closed if required server credentials are missing.

The cleanup returns successful/failed tenant counts and deleted-row counts. A failure for one tenant is isolated so other tenants continue; any tenant failure causes the HTTP route to return HTTP 500 and the Netlify Scheduled Function to throw so platform logs flag the failure. Monitor failed runs and repeated maximum-size cleanup batches as operational signals that the bounded per-tenant backlog may need attention. The migration and local SQL/unit tests validate the scheduled cleanup implementation. Hosted cron execution, hosted secrets, and production database behavior remain unverified until separately configured and explicitly deployed.
