# ReRoutePilot — Global Route Scroll Behavior

## Implementation

In `apps/frontend/src/App.tsx`:

- `AppRoutes` tracks `pathname = locationPath.split("?")[0] || "/"` and stores the previous pathname in `prevPathnameRef`.
- A `useEffect([pathname])` hook calls `resetDocumentScroll()` (`window.scrollTo({ top: 0, left: 0, behavior: "auto" })` plus `documentElement.scrollTop = 0` and `document.body.scrollTop = 0`) whenever `pathname` actually changes.

## Behavioral Guarantees

- **Operations & Public Navigation**: Navigating between `/ops`, `/ops/ndr`, `/ops/shipments`, `/ops/conversations`, `/ops/intelligence`, `/ops/analytics`, `/ops/testing`, `/ops/settings`, and public routes (`/`, `/demo`, `/playground`, `/chat`) always starts at the top (`window.scrollY === 0`).
- **Browser Back / Forward**: Handled consistently because `popstate` updates `locationPath` and triggers the `pathname` effect.
- **Preserved Local & Chat Scrolling**: Query-string filter changes, local component state updates, internal table/modal scrollbars, and `CustomerChatExperience` auto-scroll (`messagesEndRef`) are unaffected.
