# ReRoutePilot — E2E Test Results

## Playwright End-to-End Suite (`e2e/reroutepilot.spec.ts`)

Executed against live Vite (`http://localhost:5173`), Express backend (`http://localhost:5000`), and PostgreSQL (`dellivery_ndr_rescue`).

| Test Case | Initial Run | Root Cause / Fix | Retest Result |
| :--- | :--- | :--- | :--- |
| 1. Landing Page (desktop + mobile), navigation, and 404 handling | PASS (4.7s) | — | **PASS (2.9s)** |
| 2. Guided Demo (`/demo`) 7-stage journey, messaging, reset, persistence | FAIL (37.3s) | `chat.demo.ts` shared one `phoneHash` across sessions; `STOP` poisoned future sessions + StrictMode effect cleanup | **PASS (8.7s)** |
| 3. Customer Playground (`/playground`) scenarios, simulation, STOP | PASS (2.6s) | — | **PASS (2.4s)** |
| 4. Customer Chat (`/chat`) mobile experience, validation, takeover | FAIL (60s) | `CustomerChatPage.tsx` missed `setLoading(false)` in `finally` & re-fetched on `credentials` change + `DEMO_APPAREL` opt-out poison | **PASS (3.7s)** |
| 5. Operations Console (`/ops/*`) — all 11 pages & responsive | FAIL (6.0s) | `OpsNdrQueuePage.tsx` sent `sortBy=latestAttemptAt` (400 Bad Request) + heading strict selector | **PASS (9.4s)** |

**Final Playwright Run**: **5 passed (28.4s)**, 0 console errors, 0 failed network requests.
