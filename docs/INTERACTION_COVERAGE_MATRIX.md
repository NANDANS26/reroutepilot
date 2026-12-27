# ReRoutePilot — Interaction Coverage Matrix

| Page | Element | Expected Behaviour | Actual Behaviour | Result | Evidence |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/` | `Experience the Product` button | Navigates to `/demo` | Navigates to `/demo` | PASS | Playwright Test 1 |
| `/` | `Explore Operations` button | Navigates to `/ops` | Navigates to `/ops` | PASS | Playwright Test 1 |
| `/` | Mobile menu button & `Start Demo` | Opens mobile drawer and navigates to `/demo` | Opens drawer and navigates to `/demo` | PASS | `01-landing-mobile.png` |
| `/*` | Unknown route | Renders explicit 404 page with Return button | Renders `404 — Page Not Found` and returns to `/` | PASS | Playwright Test 1 |
| `/demo` | Stage 1–7 stepper & Next/Prev | Advances through all 7 stages | Transitions stages cleanly | PASS | Playwright Test 2 |
| `/demo` | Customer message composer | Sends message to backend & updates journey | Updates messages, AI, and TMS execution | PASS | `02-demo-stage3-chat.png` |
| `/demo` | Page reload & Reset | Restores `#c=...&t=...` session & resets state | Restores session and resets to Stage 1 | PASS | Playwright Test 2 |
| `/playground` | Scenario & TMS failure selectors | Switches scenario and sets simulation mode | Updates scenario and failure mode | PASS | Playwright Test 3 |
| `/playground` | `STOP` message submission | Enforces opt-out for that session only | Opts out isolated synthetic customer | PASS | Playwright Test 3 |
| `/chat` | Sample chat launcher & composer | Starts chat, disables empty send, Enter submits | Starts chat, validates, sends on Enter | PASS | `04-customer-chat-mobile.png` |
| `/chat` | `Talk to Agent` button | Escalates conversation to human takeover | Displays specialist notice | PASS | Playwright Test 4 |
| `/ops` | `Sign in to Operations` | Authenticates dev session & loads KPIs | Loads real PostgreSQL KPIs | PASS | `05-ops-overview-desktop.png` |
| `/ops/ndr` | Reason filter & table | Filters NDR shipments via backend API | Updates table with `sortBy=updatedAt` | PASS | Playwright Test 5 |
| `/ops/shipments` | Row click -> `:awb` | Opens `/ops/shipments/:awb` detail & tabs | Loads shipment detail and switches tabs | PASS | Playwright Test 5 |
| `/ops/conversations` | 3-panel layout | Displays list, messages, and shipment context | Renders list and detail cleanly | PASS | Playwright Test 5 |
| `/ops/takeovers` | Queue view | Lists escalated human takeover cases | Renders queue with status badges | PASS | Playwright Test 5 |
| `/ops/intelligence` | Readiness & 4-stage explanation | Preserves `NOT_READY` & explains decisions | Displays 5 capabilities & 4-stage panel | PASS | Playwright Test 5 |
| `/ops/analytics` | Metric tiles & breakdowns | Displays honest verified metrics | Renders metrics without fake delivery rates | PASS | Playwright Test 5 |
| `/ops/testing` | Embedded sandbox & eval | Separates synthetic testing from live data | Displays controlled testing banner | PASS | Playwright Test 5 |
| `/ops/settings` | Brand config & integration status | Displays operator, ML, TMS, and brand configs | Loads configs with `maxReminders <= 1` | PASS | `15-ops-mobile-drawer.png` |
