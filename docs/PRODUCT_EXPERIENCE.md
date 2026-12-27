# ReRoutePilot — Product Experience

**Tagline:** Every delivery deserves a second route.  
**Descriptor:** Autonomous Delivery Recovery Platform

## Entry Points
- **Public Product Introduction (`/`)**: Presents the platform overview and two clear entry points:
  - **Entry Point A — Start Guided Demo (`/demo`)** and **Customer Playground (`/playground`)**: No TMS API key required; uses synthetic demo sessions backed by the real workflow engine.
  - **Entry Point B — Explore Operations Console (`/ops`)**: Protected by operator authentication (`POST /api/ops/auth/login`).
- **Standalone Customer Chat (`/chat` or `/#c=<id>&t=<token>`)**: Mobile-first WhatsApp-style web chat experience (web-based, not WhatsApp Business API).

## Provenance & Honesty
- Synthetic demo sessions are explicitly labelled `SYNTHETIC_DEMO_EVENT`.
- `REATTEMPT_SCHEDULED` is never labelled `DELIVERED`.
- Phase 4 Recovery Prediction and Phase 5 LinUCB remain `NOT_READY` until verified physical delivery outcomes are ingested.
