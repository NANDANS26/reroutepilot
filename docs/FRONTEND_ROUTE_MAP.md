# ReRoutePilot — Frontend Route Map

## Public & Customer Routes

| Route | Component | Layout | Purpose |
| :--- | :--- | :--- | :--- |
| `/` | `LandingPage` | `PublicLayout` | Public product overview, problem statement, 4-stage flow, capabilities, and entry CTAs |
| `/demo` | `GuidedDemoPage` | `PublicLayout` | 7-stage interactive delivery recovery journey backed by synthetic demo sessions |
| `/playground` | `PlaygroundPage` | `PublicLayout` | 3-region dark testing sandbox with scenario controls, chat, and Decision Details |
| `/chat` | `CustomerChatPage` | Standalone mobile-first | Customer-facing delivery support chat (`/#c=...&t=...` fragment auth or sample launcher) |

## Operations Workspace Routes (`/ops/*`)

All operations routes share `OperationsLayout` (collapsible sidebar with `WORKSPACE`, `INTELLIGENCE`, and `TOOLS` groups, top header with breadcrumbs, Global AWB Search, brand selector, and operator session) and `OpsAuthProvider`.

| Route | Component | Purpose |
| :--- | :--- | :--- |
| `/ops` | `OpsOverviewPage` | Operational KPI summary, recent NDR activity, takeover preview, and timeline updates |
| `/ops/ndr` | `OpsNdrQueuePage` | Information-dense NDR queue with search, reason/status filters, sorting, and pagination |
| `/ops/shipments` | `OpsShipmentsPage` | Shipment monitoring table with search, status filters, and outcome verification |
| `/ops/shipments/:awb` | `OpsShipmentDetailPage` | Central shipment investigation workspace (NDRs, timeline, conversation, TMS ops, takeovers) |
| `/ops/conversations` | `OpsConversationsPage` | 3-panel conversation inspection workspace (list, messages, shipment context) |
| `/ops/conversations/:id` | `OpsConversationsPage` | Deep-linked conversation inspection |
| `/ops/takeovers` | `OpsTakeoversPage` | Action-oriented human takeover case queue |
| `/ops/takeovers/:id` | `OpsTakeoverDetailPage` | Takeover case investigation with assign, resolve modal, and resume AI automation |
| `/ops/intelligence` | `OpsIntelligencePage` | Model readiness matrix, decision history, and 4-stage decision explanation |
| `/ops/analytics` | `OpsAnalyticsPage` | Honest operational metrics, IST date filters, and distribution breakdowns |
| `/ops/testing` | `OpsTestingPage` | Controlled synthetic testing lab + 300-case evaluation harness history |
| `/ops/settings` | `OpsSettingsPage` | Versioned `BrandConfig` editor, audit history, and integration status |

## Unknown Routes

- Any unmatched public route renders an explicit `404 — Page Not Found` page inside `PublicLayout`.
- Any unmatched `/ops/*` route renders an explicit `404 — Route Not Found` state inside `OperationsLayout`.
