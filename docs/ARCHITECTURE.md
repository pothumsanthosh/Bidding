# AUCTION HUB — System Architecture

## Monorepo Layout
- `packages/shared`: Pure TypeScript domain models, Zod request schemas, RBAC permission matrix, Template Registry (`EVENT_TEMPLATES`), and configurable auction engine (`validateBid`, `rankBids`, `resolveAnswerAttempt`, `getEligibleBonusTeamIds`, `checkRecoveryEligibility`).
- `apps/server`: Express + `ws` WebSocket Hub + Node 26 `node:sqlite` (`DatabaseSync` with WAL mode & `BEGIN IMMEDIATE` ACID transactions).
- `apps/web`: React 19 + TypeScript + Vite + Tailwind CSS + Framer Motion + Recharts + Lucide icons.
- `firebase`: `firebase.json`, `firestore.rules`, `firestore.indexes.json`, and Cloud Functions adapter.

## Security & Multi-Tenancy Guarantees
1. **Strict Tenant Isolation:** Every event belongs to an `organizationId` and `ownerUserId`. Private events return `403` to unauthorized users and are excluded from other organizers' dashboards.
2. **Confidentiality During Blind Bidding:**
   - Unreleased questions are excluded from `GET /api/events/:eventId/live/state` until `QUESTION_REVEALED` / answering phases (or authorized Organizer/Admin).
   - Rival sealed bid amounts are excluded until `REVEALING_BIDS`.
   - `GET /api/events/:eventId/questions` is gated strictly by `event:manage_questions`.
3. **Atomic Credit Ledger & Idempotency:**
   - All balance changes run inside `BEGIN IMMEDIATE` transactions via `applyTeamCreditDelta`.
   - Unique `idempotencyKey` constraints block duplicate credit adjustments and duplicate offline paper-slip submissions (`409 Conflict`).
4. **Manual Offline Mode:**
   - Live connectivity monitor tracks `ONLINE`, `RECONNECTING`, `OFFLINE`, `CONNECTION_RESTORED`, and `READY_TO_RESUME`.
   - Enabling Manual Offline Mode pauses active rounds and rejects online round openings/bids until the organizer verifies connectivity and commits a previewed offline slip batch.
