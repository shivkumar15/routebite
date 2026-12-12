# RouteBite — Account Email Verification

> **Status:** IMPLEMENTED — owner inbox delivery and verification passed
>
> **Provider:** Google Cloud Console (Gmail API + OAuth2)
>
> **Normal product behavior:** verification code arrives in the account email inbox
>
> **Development fallback:** backend console only when explicitly working without a functioning provider

This decision supersedes the **phone-verification requirement** in ADR-026 and the sentence in ADR-045 that describes phone OTP as the initial product-verification flow. The rest of those decisions remains valid.

## Decision

RouteBite verifies account ownership through **email OTP** rather than making paid SMS OTP a dependency of the working MVP.

```text
Register / sign in
      ↓
Request email OTP
      ↓
6-digit code sent through Resend
      ↓
Backend verifies hashed OTP + expiry + attempt limit
      ↓
emailVerified = true
      ↓
Partner can be approved after manual campus-ID review
```

The phone number remains stored for future delivery/contact use, but RouteBite must not claim that a phone number is verified unless a real SMS verification provider is used.

Account email OTP is separate from the customer-to-partner delivery handoff OTP. This change does not affect delivery completion rules.

## Current implementation

The application code already supports real inbox delivery:

- `backend/src/services/email.service.js` sends the registration welcome email (`sendRegistrationWelcomeEmail`) and the six-digit verification OTP (`sendEmailVerificationOtp`) through the Gmail API using OAuth2;
- `backend/src/services/auth.service.js` generates the code, stores only its hash, enforces five-minute expiry, cooldown and attempt limits;
- `frontend/src/pages/customer/AccountPage.jsx` reports whether the code was sent by email or whether the development console fallback was used;
- production rejects missing/failed email delivery instead of exposing an OTP in logs.

If the code appears in the backend terminal, one or more `GOOGLE_GMAIL_*` credentials are missing or Google rejected the OAuth2/Gmail API request. That is a configuration/provider result, not the intended user experience.

## Live evidence

On 30 August 2026, the product owner configured Resend and confirmed that the account-verification email arrived and the verification flow worked without retrieving the code from the backend terminal.

This proves the initial owner-inbox path. It does not yet prove arbitrary-recipient delivery: the default Resend sender remains restricted until RouteBite configures a verified owned sending domain/subdomain.

## Provider

- Google Cloud Console (Gmail API with OAuth2 `https://www.googleapis.com/auth/gmail.send`) is the active transactional email provider.
- `GOOGLE_GMAIL_CLIENT_ID`, `GOOGLE_GMAIL_CLIENT_SECRET`, `GOOGLE_GMAIL_REFRESH_TOKEN`, and `GOOGLE_GMAIL_USER` are required for inbox delivery.
- `GOOGLE_GMAIL_FROM_NAME` sets the sender display name (defaults to `RouteBite`).
- If Gmail credentials are not configured in development, the backend prints the email OTP to the terminal as an explicit development fallback.
- Production must not fall back to console OTP.
- Unlike Resend's unverified `onboarding@resend.dev` sender, Gmail API sends from `GOOGLE_GMAIL_USER` to any valid recipient email address.
- If the Google Cloud OAuth consent screen is in **Testing** mode, refresh tokens expire after 7 days; publish the OAuth app to **In Production** for long-lived tokens.

## Environment configuration

Local `backend/.env`:

```env
GOOGLE_GMAIL_CLIENT_ID=your-oauth-client-id.apps.googleusercontent.com
GOOGLE_GMAIL_CLIENT_SECRET=your-oauth-client-secret
GOOGLE_GMAIL_REFRESH_TOKEN=your-oauth-refresh-token
GOOGLE_GMAIL_USER=your-sender@gmail.com
GOOGLE_GMAIL_FROM_NAME=RouteBite
```

Never paste OAuth secrets or refresh tokens into chat, commit them, expose them through the frontend, or place them in a `VITE_` variable.

Restart the backend after changing `.env`.

## Security rules

- Generate OTP server-side with cryptographically secure randomness.
- Store only an HMAC/hash representation of the OTP.
- OTP expires after 5 minutes.
- Enforce a resend cooldown.
- Limit incorrect verification attempts.
- Do not return the OTP in an API response.
- Partner approval checks `emailVerified` server-side.
- Keep request/resend rate limiting; email delivery can otherwise become an abuse and cost vector.
- Treat accepted-by-provider, delivered, bounced and complained as different operational states before a real-user pilot.

## Acceptance gates

```text
[x] personal inbox receives the code without reading the backend terminal
[ ] UI says the code was sent to the account email
[ ] wrong, expired and reused codes remain rejected
[ ] resend cooldown and attempt limit remain enforced
[ ] external-recipient test passes from a verified sending domain before sharing publicly
[ ] provider failure produces a truthful recoverable error outside explicit development fallback
[ ] no raw account-verification OTP is logged in production
```

## Phone verification decision

Do not add SMS merely to avoid looking at the terminal. Email delivery already solves account ownership at lower complexity and cost. Add real phone OTP later only when delivery/contact trust requires it, as a separate verification signal:

```text
email verification → account ownership
phone verification → delivery/contact trust
campus ID review   → partner identity trust
```
