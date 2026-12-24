# Etomu Research MVP 1 — Implementation TODO

This checklist tracks implementation of the provided AI Coding Agent Implementation Specification. Completed items are checked.

## 1. Baseline fixes and project setup

- [x] Standardize new project and supervisor collection ownership on `userId` in project creation, `src/lib/projectService.ts`, `src/app/api/collections/route.ts`, and dashboard queries; preserve reads of legacy `ownerId` documents.
- [x] Route supervisor feedback and optional image submissions from the workspace to `/api/corrections`; do not send them to `/api/chapters`.
- [x] Add `/login` or replace all `/login` navigation with a working authentication flow.
- [x] Add `.env.example` containing variable names and safe placeholders only; document server-only secrets.
- [x] Send authenticated signup phone-verification OTPs through MarzSMS; atomically reserve verified phone numbers so each number can receive trial credits only once.
- [x] Rate-limit OTP requests per account, phone number, and source IP; cap verification attempts per code.
- [x] Align `/how-to`, `/privacy`, `/terms`, and `/refunds` with Gemini, MarzPay, and credit-only, pay-as-you-go billing.
- [x] Define shared types for user credit accounts, credit transactions, payments, guideline profiles, sections, and editor documents.
- [x] Add Firestore rules/index configuration and setup documentation required by the implemented data model.

Baseline server routes for project generation, guideline parsing, correction, and DOCX export verify Firebase ID tokens and project ownership. Firestore rules restrict client reads and writes to owned records, permit active public questionnaire reads while denying direct client writes to `responses` (submissions go through `/api/submit-response`), and keep server-managed billing, rate-limit (`otp_rate_limits`, `ai_rate_limits`), and verification records private.

## 2. Server-authoritative credit ledger

- [x] Add `src/lib/pricing.ts` with the operation tariffs and four UGX credit packages from the specification.
- [x] Encode the initial package catalog: Starter (100 credits / UGX 5,000), Standard (300 / UGX 12,000), Plus (750 / UGX 25,000), and Research (2,000 / UGX 55,000).
- [x] Encode operation tariffs: guideline parse 5 credits; quick highlight edit 2 (up to 500 words); Similarity & AI Polish 4 (up to 500 words); custom highlight prompt 3 (up to 500 words). Note: AI routes reserve these flat amounts (or `countTokens` / 1-credit pre-reservations) and settle dynamically from Gemini token usage via `src/lib/ai-usage.ts`.
- [x] Encode summary tariffs: up to 15 pages / ~7,500 words = 5 credits; 16–40 pages / ~20,000 words = 10; 41–100 pages / ~50,000 words = 18.
- [x] Encode analysis tariffs: guideline compliance audit 8 credits; critical appraisal/gap extraction 10; synthesis matrix for 2–5 documents 15.
- [x] Encode section generation tariffs: short (<800 target words) 8; standard (800–2,000) 15; long (2,000–4,000) 25; supervisor revision 10 per section.
- [x] Encode export tariffs: watermarked draft 0 credits; clean full document 15 credits; clean single section 5 credits.
- [x] Add `src/lib/credits.ts` for atomic Firestore `runTransaction` operations: balance calculation, grants, reservations, settlement, release, refunds, and idempotency.
- [x] Store user balances in `users/{uid}` as `trialCredits`, `promoCredits`, `purchasedCredits`, and server-computed `creditBalance`.
- [x] Record the user's `acceptedTermsAt` timestamp before any paid operation.
- [x] Grant 150 trial credits once per verified account, with a 14-day expiry; support promo credits with explicit expiry and purchased credits without routine expiry.
- [x] Enforce consumption order: soonest-expiring promo credits, unexpired trial credits, remaining promo credits, then purchased credits.
- [x] Record all grants, purchases, reservations, deductions, refunds, releases, and expirations in `credit_transactions/{txId}`.
- [x] Require an idempotency key for every credit-consuming operation; never accept client-calculated balances or deductions.
- [x] Return HTTP 402 with `INSUFFICIENT_CREDITS`, required/available amounts, and package options when a reservation cannot be fulfilled.
- [x] Complete `ai_usage_logs` with versioned model-rate-based estimated costs and dynamic token-based credit charges (3.6x markup via `GEMINI_USD_TO_UGX_RATE`); billing throws if model pricing or token metadata is unavailable.
- [x] Release or refund the exact reserved bucket amounts when AI/export operations fail.
- [x] Add 60-second Gemini request timeouts across all credit-consuming AI routes; timeout errors return 504 after releasing reservations.
- [x] Set explicit Gemini `maxOutputTokens` for credit-consuming AI operations.
- [x] Configure controlled Gemini thinking/reasoning budgets for credit-consuming operations.
- [x] Preserve free access to accounts, saved work, manual editing, viewing, existing downloads, balance checks, and watermarked exports at zero credits.

## 3. MarzPay payments

- [x] Add `src/lib/marzpay.ts` for authenticated MarzPay API requests using server-only credentials and the required Basic authorization header.
- [x] Replace LivePay initiation/status/webhook integration with MarzPay; remove obsolete LivePay configuration and code.
- [x] Implement `/api/pay/initiate`: verify the Firebase ID token, resolve product and price server-side, normalize Ugandan phone numbers to E.164, use a fresh UUID v4 reference, and create a pending `payments/{reference}` record.
- [x] Never grant credits from the payment initiation response alone.
- [x] Implement payment status lookup using the MarzPay transaction UUID and trigger shared idempotent fulfillment for terminal statuses.
- [x] Implement `/api/webhooks/marzpay` for direct and wrapped payload formats; verify every event against MarzPay's authenticated transaction API before processing it.
- [x] Fulfill successful credit purchases inside an Admin Firestore transaction keyed by the payment reference; add purchased credits once and record the provider transaction ID.
- [x] Mark failed/cancelled payments and retain the raw callback payload; respond safely to duplicate callbacks.
- [x] Ensure each payment uses a fresh UUID reference and that state transitions are recorded.

## 4. Consent, cost confirmation, and balance UX

- [x] Add `TermsConsentModal` and require explicit acceptance before the first paid AI/export operation; persist a versioned `acceptedTermsAt`.
- [x] Add `OperationConfirmModal` showing action, server-quoted credit cost, current/remaining balance, and an academic review reminder.
- [x] Add an optional “don't ask again” preference for low-cost quick edits; it only skips confirmation for server-quoted quick edits costing at most 2 credits.
- [x] Add a low-balance banner at 30 credits or fewer with a pricing link and reassurance that saved work remains accessible.
- [x] Show insufficient balances, all four packages, live MarzPay checkout access, and free watermarked export availability where applicable.
- [x] Add a MarzPay package-selection and checkout flow with Ugandan phone input, payment initiation, status updates, and retry behavior.
- [x] Wire credit-package checkout to server-authoritative prices and payment/credit APIs; keep paid legacy products on a fixed server-side product catalog.

## 5. Dynamic university guideline profile

- [x] Use each uploaded handbook's `guidelinesProfile` as the authoritative structure; retain only project-specific legacy data for existing projects.
- [x] Support PDF, DOCX, TXT, PNG, JPEG, and WebP handbook uploads; reject unsupported or oversized files and surface parse errors.
- [x] Parse exact section titles/order, required subheadings, rubric instructions, target word counts, formatting, citation style, and compliance rules.
- [x] Save the typed profile on `projects/{projectId}` and retain the legacy guideline field for existing clients/projects.
- [x] Render workspace navigation and generation steps from the profile (or project-specific legacy data); do not insert generic default chapters or formatting rules.
- [x] Load profile section requirements and citation style into generation and revision prompts.
- [x] Update `GuidelineUploader.tsx` and `/api/guidelines` to display and handle structured parse results and errors.
- [x] Charge the guideline parse tariff through the credit reservation/settlement lifecycle.

## 6. Tiptap editor and section storage

- [x] Add Tiptap dependencies and `ResearchEditor.tsx` with an A4 editing canvas.
- [x] Store each section as Tiptap `contentJson` under `projects/{projectId}/sections/{sectionId}`.
- [x] Save version snapshots for manual edits and supervisor revisions.
- [x] Implement toolbar controls: headings, font family/size, text emphasis, alignment, line spacing, first-line indent, lists, tables, images, and page breaks.
- [x] Implement editable running headers/footers and page-number settings.
- [x] Display live word count and estimated page count.
- [x] Ensure manual editing and viewing remain available at zero credits.

## 7. Highlight-to-Ask AI with reviewable diffs

- [x] Add a contextual selection toolbar for academic edits, similarity/clarity polishing, and custom prompts; research-objective alignment and summarization actions remain.
- [x] Add `/api/ai/highlight`, validating authenticated ownership, section selection limits, action type, and server-side tariff.
- [x] Return proposed replacements without mutating saved editor content.
- [x] Show before/after comparisons with explicit Accept and Reject controls.
- [x] Apply accepted changes to the editor only after confirmation; rejected suggestions leave content unchanged.
- [x] Reserve, settle, and release credits using the shared ledger helper.

## 8. Document analysis

- [x] Add authenticated PDF/TXT upload and deletion through Firebase Storage with ownership, MIME/content validation, and size/page/word limits.
- [x] Add `/api/ai/analyze-document` for quick summaries, critical appraisal/research gaps, 2–5 document synthesis matrices, and guideline compliance audits.
- [x] Return bounded structured results for review; insert only after explicit user action, with an unsaved editor preview.
- [x] Apply server-side tariffs and log Gemini token usage and credit charges; verified USD model-cost rates remain tracked under section 2.
- [x] Add workspace UI for uploads, selection, cost confirmation, analysis results, errors, and explicit section insertion.

## 9. Supervisor Collections

- [x] Add named collections that snapshot selected sections, an optional summary, and revision notes.
- [x] Track review status and open/resolved supervisor feedback items per collection.
- [x] Support immutable, versioned review-pack snapshots with stored section versions and hashes.
- [x] Export collections as a free watermarked or 15-credit clean DOCX bundle.
- [x] Enforce project and collection ownership on reads, updates, creation, and exports.

## 10. Deterministic DOCX export

- [x] Add `src/lib/tiptapToDocx.ts` to convert saved Tiptap JSON to structured DOCX elements without flattening.
- [x] Preserve headings, emphasis, alignment, paragraph spacing/indentation, lists, tables, Firebase Storage images, page breaks, document headers/footers, and page numbers.
- [x] Apply validated guideline font, size, line spacing, alignment, paragraph indentation, and margins in `/api/compile-document`.
- [x] Support free watermarked exports and credit-gated clean full-document or single-section exports.
- [x] Perform export authorization, credit reservation, settlement, and release on the server.
- [x] Keep existing generated/uploaded files accessible and keep watermarked draft export free.
- [x] Validate structured DOCX output against representative editor content and formatting profiles.

## 11. Integration and acceptance checks

- [ ] Verify a new user can sign in, accept required terms, verify their phone, and receive the one-time trial grant.
- [ ] Verify credit expiry and bucket consumption order using Firestore transactions.
- [ ] Verify concurrent and duplicate requests cannot double-charge or double-grant credits.
- [ ] Verify MarzPay success, failure, cancellation, duplicate callbacks, and status polling against sandbox credentials.
- [ ] Verify a failed or timed-out AI/export operation releases/refunds its reservation exactly once.
- [x] Verify no hardcoded chapter list or fallback typography rules remain in the workspace or DOCX export flows.
- [ ] Verify saved work, manual edits, viewing, and watermarked export remain available at zero balance.
- [ ] Verify accepted Highlight-to-Ask edits apply and rejected edits do not change document content.
- [ ] Verify guideline formatting is reflected in the editor and generated DOCX.
- [x] Run offline acceptance tests, TypeScript, lint, a production build with placeholder public Firebase configuration, and the production dependency audit. Live Firebase, MarzSMS, MarzPay, and browser acceptance checks remain pending until project credentials and provider sandbox access are available.
