# Etomu Research

Etomu Research is a Next.js web application for academic research drafting, questionnaire collection, document processing, and DOCX export.

## Stack

- Next.js 16 App Router, React 19, and TypeScript
- Tailwind CSS
- Firebase Authentication and Cloud Firestore
- Firebase Admin SDK for trusted server-side operations and Firebase Storage for uploaded research documents
- Google Gemini API for text generation and document analysis
- `docx` for Word export and the maintained `@e965/xlsx` SheetJS fork for spreadsheet export
- MarzSMS for OTP delivery over its merchant SMS API
- MarzPay Mobile Money collections for credit-package checkout

## Local development

1. Install Node.js 22 or newer and npm.
2. Install dependencies:

   ```sh
   npm install
   ```

3. Copy `.env.example` to `.env.local` and set the Firebase, Gemini, MarzSMS, and MarzPay credentials required by the features you intend to run. Keep server secrets private and never commit `.env.local`.
4. Configure Firebase Authentication providers. Install and authenticate the Firebase CLI, select the project with `firebase use --add`, then deploy the checked-in database configuration:
   ```sh
   firebase deploy --only firestore:rules,firestore:indexes
   ```
   The current equality queries use Firestore's built-in single-field indexes, so `firestore.indexes.json` has no composite indexes yet. Add and deploy composite indexes if future queries require them. The rules protect user/project data and keep credit, payment, phone-claim, rate-limit, and usage-ledger collections server-managed. Configure Firestore TTL policies for `otp_rate_limits.expiresAt` and `ai_rate_limits.expiresAt` separately in the Firebase console; TTL cleanup is not immediate.
5. Start the development server:

   ```sh
   npm run dev
   ```

The app is available at `http://localhost:3000`.

## Scripts

- `npm run dev` — local Next.js development server
- `npm run build` — production build
- `npm run start` — serve a production build
- `npm run lint` — ESLint
- `npm run typecheck` — TypeScript validation
- `npm run test:acceptance` — offline acceptance checks for tariffs, credit allocation, editor conversion, and DOCX structure

Production builds run Next.js TypeScript and ESLint checks; run the focused acceptance tests before deployment as well. The project requires Node.js 22 or newer.

## Environment variables

See `.env.example` for variable names. `NEXT_PUBLIC_FIREBASE_*` values are client-side Firebase configuration. `GEMINI_API_KEY`, `GEMINI_USD_TO_UGX_RATE` (optional; defaults to `3700`), Firebase Admin credentials, `OTP_SECRET`, `MARZSMS_API_KEY`, `MARZSMS_API_SECRET`, `MARZPAY_API_KEY`, `MARZPAY_API_SECRET`, and `ADMIN_EMAIL` are server-only values. The Admin SDK needs a service account with access to the configured Firebase project and its Storage bucket. Set `FIREBASE_STORAGE_BUCKET` for server-side document uploads (or reuse `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`). `/xyz` also uses `NEXT_PUBLIC_ADMIN_EMAIL` as a client-side navigation check; set it to the same allowlisted email as `ADMIN_EMAIL`.

For Vercel, set `NODE_OPTIONS` to `--experimental-require-module` in the project's Environment Variables for every deployment environment, then redeploy. Firebase Admin's auth dependency loads the ESM-only `jose` package from CommonJS; Vercel disables Node.js `require()`-of-ESM support by default. This is runtime configuration, not an application secret.

Phone verification sends OTPs through `POST /sms/send` on MarzSMS using HTTP Basic authentication. Set `MARZSMS_API_BASE`, `MARZSMS_API_KEY`, and `MARZSMS_API_SECRET`; `OTP_SECRET` must be a high-entropy private value used to hash OTPs and phone/rate-limit identifiers. OTPs expire after five minutes, are limited to five attempts, and can be requested at most once per minute, five times per account/phone per hour, and ten times per IP per hour. A phone number is claimed atomically when verified and can earn the one-time trial grant only once across accounts. The `otp_rate_limits` documents include an `expiresAt` field; configure Firestore TTL on this field to clean up old rate-limit records.

Credit-package payments (and the `instrument_publish` service fee, which is bound client-side after confirmation) are initiated through MarzPay's `POST /collect-money` API with a server-selected UGX amount and a unique UUID reference. Credits are granted only after an authenticated MarzPay transaction lookup confirms the successful collection; duplicate webhook deliveries and status polls are idempotent. Set `MARZPAY_API_BASE`, `MARZPAY_API_KEY`, and `MARZPAY_API_SECRET`. For provider callbacks, configure `MARZPAY_CALLBACK_URL` to the public HTTPS URL ending in `/api/webhooks/marzpay`; if omitted, the checkout still verifies payment by polling MarzPay's transaction API. Use MarzPay sandbox credentials for development and enable the required collection service in its dashboard before going live.

## Credits and consent

- Trial credits are granted once after authenticated phone verification and expire after 14 days.
- MarzSMS delivery and verification requests are rate-limited per account, phone number, and source IP; HMAC-based phone claims prevent one phone number from receiving trial credits on multiple accounts.
- Paid AI operations and clean DOCX exports require the current Terms of Service acceptance.
- Credit reservations and deductions are performed by the server; usage records are written to `credit_transactions`.
- Successful credit-consuming Gemini operations write provider/model, input/output/thinking token counts, the pricing-table version, estimated USD cost, and credit usage to `ai_usage_logs`. The versioned standard-rate table covers `gemini-2.5-flash` ($0.30/M input, $2.50/M output) and `gemini-2.5-pro` ($1.25/M input and $10/M output through 200,000 input tokens; $2.50/M and $15/M above that). Actual AI credit charges are computed dynamically from token usage (`estimatedCostUsd * 3.6 * GEMINI_USD_TO_UGX_RATE` divided by the Research package UGX-per-credit rate), and billing throws an error if model pricing or token metadata is unavailable. Review the [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing) before changing model IDs or refreshing the table. The estimate does not include cached-input discounts or non-standard service tiers.
- All credit-consuming Gemini API routes apply a 60-second request timeout; timeout failures release the reservation and return an explicit 504 response.
- Gemini 2.5 Flash and Pro requests use bounded thinking budgets (1,024 and 2,048 tokens). Gemini 3 model requests use the low thinking level; output-token caps remain in place.
- Watermarked draft exports are free. Current clean-export tariffs are 5 credits for a section and 15 for a complete document.
- Accounts, saved work, manual editing, viewing, existing research-document downloads, balance checks, and watermarked draft exports remain available without credits.

## Product areas

- **Research workspace:** sequential AI-assisted chapter drafts, university guideline parsing, free Tiptap section editing with saved JSON/version snapshots, reviewable highlight suggestions, supervisor revisions, project-level running headers/footers and page-number settings, and DOCX export.
- **Document analysis:** authenticated PDF/TXT uploads are stored in the project's Firebase Storage area and can be downloaded or deleted without credits. Uploads are limited to 10 MB, 100 pages, and 50,000 extractable words; synthesis accepts 2–5 documents and at most 30,000 combined words. Analysis costs are quoted and charged server-side, results are review-only until the user explicitly opens an editor to append them.
- **Supervisor collections:** named review packs snapshot selected saved sections and optional summaries/revision notes. Snapshot content is immutable through the API; feedback and review status remain separately editable. Review packs support a free watermarked or credit-gated clean DOCX download.
- **Structured DOCX export:** editor JSON is converted to Word paragraphs, headings, lists, tables, links, and page breaks without flattening. Images are embedded only when hosted by Firebase Storage; the export retains document headers/footers and page numbers.
- Parsed university handbooks (PDF, DOCX, TXT, PNG, JPEG, and WebP) are stored as a versioned `guidelinesProfile` with ordered sections, word-count targets, requirements, formatting, citation style, compliance rules, and source filename; legacy `guidelines` data remains available for compatibility.
- **Originality Center:** pasted-text rewriting and Turnitin PDF analysis/document remediation.
- **Data Collector:** questionnaire parsing, public response links, response analytics, Excel export, and AI summaries.
- **Credit billing:** trial balances, server-authoritative quotes, operation confirmation, clean/watermarked export options, and MarzPay credit-package checkout.
- Document analysis currently accepts PDF and UTF-8 text files only. Scanned PDFs without extractable text are rejected. Gemini token usage, estimated USD model costs when rates are known, and credit charges are logged.

The implementation plan and remaining acceptance checks are in `TODO.md`. Client Firestore access is owner-limited; public questionnaire reads are restricted to active instruments, and direct client writes to `responses` are denied (public submissions go through `/api/submit-response` using the Admin SDK). Credit balances, `phone_claims`, `otp_rate_limits`, `ai_rate_limits`, `payments`, `credit_transactions`, `credit_buckets`, and `ai_usage_logs` are server-managed. Firebase Admin API routes bypass client rules and must continue to verify authentication and ownership.
