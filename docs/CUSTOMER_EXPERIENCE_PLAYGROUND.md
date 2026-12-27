# Customer Experience Playground (`/playground`)

## Capabilities
- **Scenario Creation**: `POST /api/chat/demo/sessions` across `CUSTOMER_NOT_REACHABLE`, `ADDRESS_ISSUE`, `FUTURE_DELIVERY_REQUESTED`, `COD_NOT_READY`, and `CUSTOMER_REFUSED` in `EN`, `HI`, `HINGLISH`, and `TA`.
- **Free-Form Chat**: Processed through `CustomerChatService` -> `NdrRescueWorkflowEngine` -> `AgentOrchestrator` + `PolicyService` + `OptOutService` + `HumanTakeoverService`.
- **Changed Preferences**: Updating morning -> evening updates `ConversationState` before confirmation; stale preferences cannot execute.
- **Human Takeover**: Payment-dispute or explicit specialist requests pause AI and escalate without unauthorized payment write-backs.
- **Opt-Out**: `STOP` deterministically blocks subsequent messages (`409`).
- **Controlled Failure Simulation**: `POST /api/chat/demo/conversations/:conversationId/failure-simulation` (`NONE`, `TMS_FAILURE`, `TMS_TIMEOUT`, `INVALID_SLOT`, `ADDRESS_REJECTED`), strictly isolated to synthetic demo AWBs.
