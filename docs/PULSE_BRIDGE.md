# Pulse Bridge v1 Protocol Specification (MIT)

**Pulse Bridge v1** is an open, loopback-only local HTTP protocol exposed by **Antigravity HUD** (`http://127.0.0.1:3789`) so companion apps (such as [CLI Pulse](https://github.com/cli-pulse/cli-pulse) on macOS) can exchange sanitized quota and session telemetry without touching each other's files, containers, or credentials.

## Architecture & Sandbox Principles

- **Antigravity HUD is always the local HTTP server** (bound strictly to `127.0.0.1`).
- **Companion apps (e.g. CLI Pulse) are always the HTTP client**. Sandboxed macOS apps only need `com.apple.security.network.client` — no filesystem exceptions, no App Group sharing, and no cross-app container prompts.
- **Zero credentials or prompt content ever cross the bridge**:
  - HUD → Client: numeric metrics, tool names, hashed session IDs (`conversationHash`), `cacheExpiresAt` ISO timestamps, and alerts only.
  - Client → HUD: model pool percentage usage, plan name, and reset timestamps only. No OAuth tokens, cookies, or other providers' secrets.

## Security Requirements (All `/api/bridge/*` Routes)

1. **`Host` validation**: Only `127.0.0.1[:port]`, `localhost[:port]`, or `[::1][:port]` are accepted (`403` otherwise).
2. **`Origin` rejection**: Any request carrying an `Origin` header is rejected with `403` (prevents browser CSRF and DNS rebinding). No `Access-Control-Allow-Origin` header is emitted on `/api/bridge/*`.
3. **4-digit in-window pairing**: Clients cannot silently obtain a token; the user must explicitly click **Allow** in the Antigravity HUD floating drawer or Web UI while matching a 4-digit code.
4. **Scoped Bearer tokens**: Stored as SHA-256 hashes in `~/.config/antigravity-hud/bridge.json` (mode `0600`). The Web UI lists paired apps and can remove each one; a removed app gets `401` and has to pair again.

The HUD's other endpoints (`/api/snapshot`, `/api/stream`, `/api/config`, `/api/ui/*`, …) are not part of the bridge and carry conversation titles. They require a loopback `Host`, and refuse (`403`) any request that comes from another web page (by `Origin`, or by `Sec-Fetch-Site` where a browser sends no `Origin`), unless it has the key the HUD gives the pill it injects. The key is new each time the HUD starts. Local tools, which send neither header, can still use them.

## Endpoints

### 1. Discovery — `GET /api/bridge/hello` (No Auth)
Probe ports `3789`, `3790`, `3791` on `127.0.0.1`.

```json
{
  "product": "antigravity-hud",
  "version": "0.3.0",
  "bridgeVersion": 1,
  "capabilities": ["read:telemetry", "write:quota"]
}
```

### 2. Pairing Request — `POST /api/bridge/pair` (No Auth)
Request:
```json
{
  "client": "cli-pulse",
  "clientName": "CLI Pulse",
  "nonce": "random-client-nonce",
  "scopes": ["read:telemetry", "write:quota"]
}
```
Response (`202 Accepted`):
```json
{
  "status": "pending",
  "requestId": "...",
  "code": "4821",
  "scopes": ["read:telemetry", "write:quota"],
  "expiresAt": "2026-12-11T12:01:30.000Z",
  "pollUrl": "/api/bridge/pair/..."
}
```

### 3. Poll Pairing — `GET /api/bridge/pair/:requestId?nonce=<nonce>` (No Auth)
Returns `{ "status": "pending" | "denied" | "expired" }`, or once approved by the user in HUD (one-time token delivery):
```json
{
  "status": "approved",
  "clientId": "cli-pulse-a1b2c3d4",
  "scopes": ["read:telemetry", "write:quota"],
  "token": "aghud_..."
}
```

### 4. Push Official Quotas — `POST /api/bridge/quota` (`Authorization: Bearer <token>`, scope `write:quota`)
```json
{
  "provider": "antigravity",
  "plan": "Google AI Pro",
  "updatedAt": "2026-12-11T12:00:00Z",
  "pools": [
    {
      "id": "claude-gpt",
      "label": "Claude & GPT",
      "fiveHour": { "usedPct": 62, "resetAt": "2026-12-11T14:30:00Z" },
      "weekly": { "usedPct": 34, "resetAt": "2026-12-16T00:00:00Z" }
    },
    {
      "id": "gemini",
      "label": "Gemini",
      "fiveHour": { "usedPct": 29, "resetAt": "2026-12-11T15:00:00Z" },
      "weekly": { "usedPct": 18, "resetAt": "2026-12-16T00:00:00Z" }
    }
  ]
}
```

### 5. Read Privacy-Safe Telemetry — `GET /api/bridge/telemetry` (`Authorization: Bearer <token>`, scope `read:telemetry`)
Returns `schemaVersion: 2` telemetry with `conversationHash`, `cacheExpiresAt` (for SwiftUI `Text(timerInterval:)`), `burnRate`, `toolBloat`, `quota.source`, and `alerts` — omitting raw conversation titles and IDs (also from `alerts`) and file paths.
