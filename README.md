# Al-Rehan Garments

The store uses Express, EJS and MongoDB. Product images can use Cloudinary. New EasyPaisa receipts are held in the order record and require an administrator session to view.

## Local verification

Use Node.js 22 or newer. The Docker build uses Node.js 24.

- Run `npm ci` and `npm test` for local HTTP and template tests. These use an isolated session store and mocked database calls. No production account or database is needed.
- Run `docker compose up --build` for the store at [localhost:5000](http://localhost:5000). Compose starts a local development replica set on its internal network.
- Run `docker compose --profile qa run --build --rm qa` for real MongoDB transaction tests. The test creates and removes only its own randomly named database on the Compose replica. It checks competing checkouts for the last item, rollback across products, duplicate submissions and receipt field selection.
- Run `npm audit --omit=dev` on a networked machine with registry access. An offline result does not establish that dependencies are up to date.
- For a native app server, set `MONGODB_CONNECTION_STRING` to your development replica set or sharded cluster, then run `npm start`. A standalone MongoDB server cannot run the checkout transaction.

## Release checklist

1. Compare the source branch and current deployment revision. Review local changes before publishing. Exclude private screenshots, environment files, archives, editor settings and test data from distribution.
2. Set `NODE_ENV=production`, a fresh random `SESSION_SECRET` of at least 32 characters and `MONGODB_CONNECTION_STRING` in the service's secret settings. Never put credentials in Git or URLs used to access the admin registration page. Rotating the session secret invalidates sessions and unsaved guest carts. Review previous deployment logs for database connection strings and rotate any exposed database credentials.
3. Use a transaction-capable MongoDB deployment with permission to create indexes. On startup the application checks the topology and initializes order indexes, including a sparse unique checkout key. Existing orders without a key can remain unchanged.
4. Set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` for persistent product images on hosts with ephemeral storage. Local product files must be referenced by the catalog. Render requires Cloudinary for uploads. On other hosts, use a writable persistent uploads directory if Cloudinary is omitted.
5. Leave `ADMIN_REGISTRATION_SECRET` unset to keep admin enrollment disabled. If a new admin is needed, temporarily configure a strong random key, enter it in the registration form, then disable enrollment again. Existing admins must sign in again after this update.
6. For a native Render service, use `npm ci --omit=dev` and `npm start`. Docker services use the Dockerfile. The server listens on the platform port. Use `/healthz` for readiness after deploying the new revision. The app expects one trusted HTTPS proxy in production.
7. In staging, verify search, sign-in, cart updates, both delivery methods, EasyPaisa review, cancellation and customer tracking with synthetic data. For production smoke checks use read-only navigation. Verify the deployed revision, readiness and application logs before announcing a release.

## QA and security changes

| Area | Change | What to verify |
| --- | --- | --- |
| Checkout | Cash on delivery no longer depends on a hidden file field. EasyPaisa requires a receipt and starts pending review. | Switching between payment types toggles the upload requirement. |
| Pricing | The server checks current catalog prices and stock within a transaction. Standard shipping starts at PKR 190 and express at PKR 500. Each additional unit adds PKR 50. Standard delivery is free at PKR 5,000 or more. | A stale cart prompts review. Two units at PKR 1,200 cost PKR 2,640 with standard shipping. |
| Fulfillment | Duplicate submissions use a unique cart key. Cancellation restores stock once. Delivered and cancelled orders are closed. | Confirm the payment before shipping an EasyPaisa order. |
| Privacy | Public tracking returns only the reference, date and status. Account details are limited to the owner. New receipts are excluded from normal queries and accessed through a separate admin route. | Compare the confirmation ID with the profile and tracking page. |
| Authentication | Sign-in renews the session, role changes clear previous privileges and protected requests check the current account. State changes require a session-bound CSRF token and a same-origin browser request. | Sign in through the normal form, then log out and verify access ends. |
| Storefront | Search works from both menus, cart counts persist, mobile navigation fits the screen and product images have a local fallback. | Check narrow screens and products with one image. |
| Admin | Category editing uses the correct view. Logout and delete buttons submit forms. Dashboard order value covers all pages except cancellations. | Check category edits, total order value and receipt visibility. |

## Existing private data

Removing a file from tracking does not erase earlier Git versions, old deployments, archives, backups or provider copies. Review historical screenshots and other uploaded images privately. Preserve records required by the store before restricting legacy public links or cleaning history. Legacy Cloudinary receipts still rely on the original provider's access controls. Do not rewrite published history or delete stored files as part of a routine deploy.

## Operational limits

Rate limits apply per application instance. Use a shared limiter if scaling out. Uploads are restricted by file count, byte size, content type and image signatures. Signature checks do not replace malware scanning or full image decoding. A successful screenshot upload is not proof of payment. Verify the transaction in the merchant account before confirming an order.

## Storefront

The home banner and category portraits are generated editorial artwork. The product grid, prices, availability and detail pages use the catalog. Review the artwork against the current collection before publishing. The store supports mobile navigation, keyboard search, category filtering, size-aware cart updates and reduced motion.

## Fulfillment and notifications

- Administrators open **Orders** to search, filter and manage an individual order. Pending counts refresh every 15 seconds while the admin page is open. The order detail has shipping details, line items, invoice, status timeline, and payment receipt review.
- For EasyPaisa, reconcile the receipt with the merchant account before confirming. Record courier company and tracking number at dispatch. For COD, confirm actual collection when completing delivery. Only cancel undispatched orders; returns and payment refunds are handled manually.
- Customers see courier details and payment status in **My account → My orders → View Details**. The public tracking page keeps personal and courier details private. Invoice pages can be printed or saved as PDF. They summarize the order rather than acting as tax or payment receipts.

### Enable transactional email

Configure the following **secret environment variables** on Render; never commit credentials or paste keys into screenshots or chats.

| Key | Value |
|---|---|
| RESEND_API_KEY | Sending API key from a Resend account |
| ORDER_EMAIL_FROM | Verified sender, e.g. Al-Rehan Garments <orders@your-verified-domain.example> |
| ADMIN_ORDER_EMAIL | Optional mailbox that should receive new-order notifications |

Verify the sending domain in the provider first. After deployment the application queues customer emails when an order is created and when its status changes, and optionally emails the administrator on receipt. When mail is unconfigured, in-app notifications and checkout still work. Only new events after configuration are queued; existing orders are not emailed automatically. An order and its email jobs are committed together. A worker retries temporary provider failures with an idempotency key, never includes the shipping address, phone or payment screenshot in email, and marks jobs accepted or failed. Provider acceptance is not proof of inbox delivery. Render free-tier sleep can delay queued emails until the app wakes. The app does not create a courier shipment or track the provider automatically.

The email queue test uses a fake provider and local MongoDB. No live customer emails are sent by tests.
