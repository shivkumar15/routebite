# Phase 17 — Real-Time Customer ↔ Delivery Partner Messaging

> **Branch:** `feat/phase-17-realtime-chat`
> **Status:** Implemented and verified with backend + frontend automated test suites and production build. Live two-browser manual E2E verification pending runtime session.

---

## 1. Feature Overview

Phase 17 adds a real-time, two-way text messaging system between a RouteBite customer and their currently assigned delivery partner without exposing personal phone numbers or email addresses.

- **Unavailable before assignment:** No chat exists during `DRAFT`, `AWAITING_PAYMENT`, `MATCHING`, or `MATCHING_FAILED`.
- **Created atomically on assignment:** `acceptOffer` initializes an assignment-scoped `ChatConversation` inside the MongoDB transaction and emits `chat:conversation:ready` to both participants.
- **Auto-opens once on assignment:** Both the customer's checkout/tracking page and the partner's active delivery workspace open the chat panel automatically on initial assignment and respect user dismissal via `sessionStorage` so refreshes/reconnects do not repeatedly force it open.
- **Read-only after completion/cancellation:** Delivery OTP completion (`verifyDeliveryOtpAndComplete`), customer cancellation (`cancelCustomerOrder`), and partner recovery (`reportPartnerCannotComplete`) close the active conversation and emit `chat:conversation:closed`. Historical messages remain readable for completed/cancelled orders, while message sending is disabled.
- **Rematch isolation:** Conversations are keyed by `(orderId, assignmentNumber)` where `assignmentNumber = order.recovery.rematchCount`. When a partner cancels before purchase and the order rematches, the previous partner loses access immediately (`403 CHAT_ACCESS_DENIED`) and the newly assigned partner gets a fresh conversation without seeing prior partner messages.

---

## 2. Database Models & Indexes

### `ChatConversation` (`backend/src/models/chat-conversation.model.js`)
- Fields: `orderId`, `assignmentNumber` (default `0`), `customerId`, `partnerId`, `partnerUserId`, `status` (`ACTIVE` | `CLOSED`), `closedReason`, `closedAt`, `lastMessage`, `lastMessageAt`, `lastMessageSenderRole`, `customerLastReadAt`, `partnerLastReadAt`, `createdAt`, `updatedAt`.
- Indexes:
  - `{ orderId: 1, assignmentNumber: 1 }` (`unique: true`)
  - `{ customerId: 1, updatedAt: -1 }`
  - `{ partnerId: 1, updatedAt: -1 }`

### `ChatMessage` (`backend/src/models/chat-message.model.js`)
- Fields: `conversationId`, `orderId`, `senderId`, `senderRole` (`CUSTOMER` | `PARTNER`), `message` (trimmed, 1..2000 chars), `clientMessageId`, `readAt`, `createdAt`, `updatedAt`.
- Indexes:
  - `{ conversationId: 1, createdAt: -1, _id: -1 }` (cursor pagination with deterministic tie-breaker)
  - `{ conversationId: 1, senderId: 1, clientMessageId: 1 }` (`unique: true`, partial string filter for idempotent retries)

---

## 3. REST APIs (`/api/v1/orders/:orderId/chat`)

All endpoints require `requireAuth` (HttpOnly JWT cookie) and server-side membership/order-state verification in `chat.service.js`:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/orders/:orderId/chat` | Returns authorized conversation metadata, counterpart display info (first name / partner name + initials), `unreadCount`, and `isWritable`. |
| `GET` | `/api/v1/orders/:orderId/chat/messages` | Cursor-based pagination (`before`, `limit` default 30 / max 50) returning messages in chronological order. |
| `POST` | `/api/v1/orders/:orderId/chat/messages` | Rate-limited (40 req/min). Validates 1..2000 char text, deduplicates via `clientMessageId`, persists to MongoDB, emits `chat:message:new`. |
| `POST` | `/api/v1/orders/:orderId/chat/read` | Updates caller's `LastReadAt`, marks counterpart messages `readAt`, emits `chat:message:read`. |

---

## 4. Socket.IO Events

Reuses the existing Socket.IO server in `backend/src/socket/index.js` + `backend/src/socket/chat.socket.js`.

### Client → Server
- `chat:join` (`{ orderId }`) — validates membership, joins `chat:conv:<conversationId>`, exchanges `chat:presence`.
- `chat:leave` (`{ orderId }`) — leaves conversation room.
- `chat:typing:start` / `chat:typing:stop` (`{ orderId }`) — validates active conversation, emits `chat:typing` to counterpart's `user:<userId>` room (not persisted).
- `chat:read` (`{ orderId }`) — marks messages read and emits `chat:message:read`.

### Server → Client
- `chat:conversation:ready`
- `chat:message:new`
- `chat:message:read`
- `chat:typing`
- `chat:presence` (multi-tab aware via `onlineSocketsByUser`)
- `chat:conversation:closed`
- `chat:error`

---

## 5. Frontend Architecture

- `frontend/src/services/chat.service.js` — REST client helpers.
- `frontend/src/hooks/useChat.js` — state management, cursor pagination, socket subscription + reconnect recovery, typing throttle, read-receipt sync, `clientMessageId` idempotency, and retry handling.
- `frontend/src/components/chat/` — `OrderChatWidget`, `ChatWindow`, `ChatHeader`, `ChatMessageList`, `ChatMessageBubble`, `ChatInput`, `TypingIndicator`, `ChatLauncher`, `ChatUnreadBadge`.
- `frontend/src/styles/chat.css` — desktop floating panel (`390x550px`) and mobile full-screen sheet (`100dvh`).
- Integrated into `CheckoutPage.jsx` (customer), `PartnerOffersPage.jsx` (redirects to `/partner` on accept), and `PartnerDashboardPage.jsx` (partner).

---

## 6. Testing & Verification

- **Backend unit tests (`backend/tests/unit/phase17.chat.test.js`):** authorization, rematch access revocation, read-only closure, `clientMessageId` deduplication, read receipts, cursor pagination, and multi-tab socket presence.
- **Backend route integration tests (`backend/tests/integration/chat.routes.test.js`):** `401 AUTH_REQUIRED` and `400 VALIDATION_ERROR` contracts.
- **Frontend component tests (`frontend/src/components/chat/OrderChatWidget.test.jsx`):** pre-assignment hiding, auto-open, send/receive, minimize + unread badge, typing indicator, read-only closure, and listener cleanup.
- **Manual two-browser E2E test:** Run backend + frontend locally, sign in as Customer (Browser A) and Partner (Browser B), complete Razorpay Test Mode checkout, accept the offer, verify auto-open, live messaging, unread count while minimized, browser refresh recovery, and read-only transition after delivery OTP completion.
