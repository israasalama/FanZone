# FanZone REST contracts

The browser uses same-origin JSON at `https://localhost:8443/api/v1`. Services use the SAD error shape, with `code`, `message` and `correlationId`. The HTTP response also includes `X-Correlation-ID`. Requests may supply that header to propagate an existing ID.

## Public catalogue and readiness

| Route | Result |
|---|---|
| GET `/matches` | 200 with `{"matches":[...]}`. Booking returns published fixtures in kickoff order. |
| GET `/matches/{matchId}` | 200 with a fixture or 404 `NOT_FOUND`. |
| GET `/health/{service}` | 200 with service name, status and dependency checks for `account`, `booking`, `payment`, `ticketing` and `notification`. 503 indicates an unavailable required dependency. |

```json
{
  "id": "ahly-zamalek",
  "homeTeam": "Al Ahly FC",
  "awayTeam": "Zamalek SC",
  "kickoffAt": "2026-12-19T18:00:00Z",
  "releaseAt": "2026-11-27T12:00:00Z",
  "salesOpen": true,
  "stadium": { "id": "cairo-international", "name": "Cairo International Stadium", "location": "Cairo, Egypt", "capacity": 75000 },
  "categories": [
    { "id": "ahly-zamalek-west", "standKey": "west", "name": "West Stand", "priceEgp": 950.00, "remaining": 15000 }
  ]
}
```

The dates are illustrative. Booking returns timestamps in UTC and the frontend formats them in Cairo time. `id` identifies a purchasable category. `standKey` maps it to scene geometry. Each match also includes `publishedAt` and `sourceRef`. Each category includes `capacity`.

## Phase 2 workflow

Authenticated requests send `Authorization: Bearer <JWT>`. Account verifies the signature, expiry, role and active session. Booking obtains the verified user ID and role through Account over the private Docker network. Logout revokes the session for both services.

| Route | Request and result |
|---|---|
| POST `/auth/register` | `fullName`, `email`, `phone`, `identityType`, synthetic `identityNumber`, `password` and matching `confirmPassword`. Use 14 digits for `NATIONAL_ID` or 5–20 letters or digits for `PASSPORT`. Emails normalize to lowercase. Returns 201 with the Fan profile or 409 for a duplicate normalized email or identity. |
| POST `/auth/login` | `email` and `password`. Returns the JWT, expiry and user profile. |
| GET `/auth/me` and POST `/auth/logout` | Read the active account or revoke its session. |
| POST `/friends/lookup` | Fan supplies a friend's registered `email`. Returns the friend ID and name for holder selection. |
| GET and POST `/reservations` | List the buyer's reservations or create a ten-minute hold with `categoryId` and `holderIds`. A 201 response includes `reservationId`, `serverTime`, `expiresAt`, server-calculated `totalAmountEgp`, per-holder states and `pendingAuthorizations`. |
| GET `/reservations/{id}` | Owner's reservation and current authorization states. |
| GET and POST `/authorizations` | List requests for the signed-in friend or submit a request as the buyer with `reservationId` and `friendId`. A repeated request returns the existing ID. |
| POST `/authorizations/{id}/decision` | Intended friend submits `decision` as `APPROVED` or `REJECTED`. The buyer reads the updated status from Booking. |
| POST `/checkout` | Owner submits `reservationId`. An eligible request creates or resumes the same payment and returns `paymentId`, `paymentUrl` and the authorized EGP total. `validateOnly:true` checks eligibility without starting payment. |
| GET and POST `/admin/stadiums`, `/admin/matches` | List or create venues and fixtures. Match records include their categories and sale schedule. |
| POST `/admin/categories` and PUT `/admin/{stadiums,matches,categories}/{id}` | Create a category or edit a record. Capacity edits preserve allocated stock. |

Fan, Admin and Gate Worker are the active JWT roles. Public registration always creates a Fan. `GET /auth/me` includes the active session's `expiresAt` timestamp. The MVP retired the Support, Marketing, Booking audit viewer and EPFCA import routes. Those URLs return 404.

Notification's protected internal `POST /internal/email-booking` is backed by Booking. It accepts the confirmed reservation ID and recipient user ID. It returns catalogue context, booking total, quantity and the person's stored ticket price when they hold a ticket. The caller supplies the dedicated mail token and the recipient must be the buyer or a recorded holder. Nginx does not expose the route. Account's internal recipient lookup returns only the eligible Fan's name and SMTP address.

The reservation and checkout endpoints use 409 `SOLD_OUT`, `SALES_CLOSED`, `HOLDER_ALREADY_ALLOCATED`, `AUTHORIZATION_REQUIRED` and `AUTHORIZATION_REJECTED` as appropriate. Expired holds return 410 `HOLD_EXPIRED`. Decisions from an unrelated fan return 403.

## Phase 3 payment, tickets and gate

| Route | Request and result |
|---|---|
| POST `/payments` | Booking provides its private service credential and the stable `Idempotency-Key`. Payment persists one attempt with reservation, buyer, EGP amount and original expiry. |
| GET `/payments/{id}` | The buyer sees status and gateway availability. |
| POST `/payments/{id}/simulate` | The buyer chooses `SUCCEEDED`, `FAILED`, `PENDING` or callback `REDELIVER`. The delayed scenario is resolved by status polling. |
| POST `/payments/webhook` | Validates `X-Gateway-Signature` over the delivery ID, payment ID, provider reference, normalized EGP amount and result. Payment matches the signed result against its stored attempt and local provider ledger. |
| GET and POST `/payments/gateway` | Admin reads or changes simulated availability with `{"available":false}` or `{"available":true}`. |
| GET `/tickets/me` and GET `/tickets/{id}` | The signed-in holder views history and an individual ticket with its signed payload and PNG. |
| GET `/gate/valid-tickets` | Returns version, freshness, public key, fixtures and currently valid ticket IDs with their issued payload hashes. |
| POST `/gate/scan-results` | Gate supplies `scanId`, `ticketToken`, `matchId` and `offline`. Offline uploads include `localOutcome`. Same-body retries of a scan ID return the stored outcome. Gate reports `ACCEPTED`, `ALTERED`, `INVALID`, `WRONG_MATCH`, `REUSED` or `CROSS_GATE_REPLAY`. |
| GET `/gate/audit` | Gate sees its recent outcomes and repeated-rejection staff alert. |

Every gate request requires an active bearer JWT with the `GATE_WORKER` role and both `X-Gate-ID` and `X-Gate-Key`. Missing, expired or revoked sessions receive 401. Authenticated other roles receive 403. Wrong station credentials also receive 401 with `GATE_UNAUTHENTICATED`. Audit and feed responses contain operational scanner data and use `Cache-Control: no-store`. Offline validation uses the last authorized feed in the open tab. Reconnection applies the same authorization and replay checks to queued submissions.

Booking owns inventory. An unresolved checkout can retain its hold until 15 minutes beyond the original expiry. A verified late charge after stock release is refunded through the gateway adapter.

Use 400 for invalid input, 401 for missing or invalid authentication, 403 for forbidden access, 404 for a missing resource, 409 for conflicts, 410 for expired holds and 503 for temporary service failures.
