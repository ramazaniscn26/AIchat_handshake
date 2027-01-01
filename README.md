# AIchat_handshake

> **Multiplayer shared AI chat across Antigravity Desktop & Claude Desktop** — join a live session with a room password, sync responses and deliverable artifacts in real time, route prompts bidirectionally with `@claude` / `@antigravity`, and protect both computers with end-to-end encryption and engine-level security hooks.

![Status: Design Spec Complete](https://img.shields.io/badge/status-design%20spec%20complete-blue)
![Protocol: MCP Apps SEP-1865](https://img.shields.io/badge/MCP%20Apps-SEP--1865-purple)
![Security: E2EE + Hooks](https://img.shields.io/badge/security-E2EE%20%2B%20PreToolUse%20Lock-green)

---

## Status

The initial architecture and security design specification is complete and awaiting final sign-off before implementation begins:

- Design specification: [docs/superpowers/specs/2027-01-01-aichat-handshake-design.md](docs/superpowers/specs/2027-01-01-aichat-handshake-design.md)
- Repo / brand name: **`AIchat_handshake`**
- Skill / plugin slug: **`aichat-handshake`** (lowercase hyphenated per Agent Skills & MCP naming conventions)

---

## How It Works

**AIchat_handshake** uses a hybrid architecture (**Skill + Local Stdio MCP Server + SEP-1865 Live MCP App Panel + E2EE WebSocket Relay**):

1. **Host** creates a room and receives a room code (`HSK-XXXX-XX`) plus a shared password.
2. **Guest** joins with the room code and password from another desktop client (e.g., **Claude Desktop** connecting to an **Antigravity Desktop** session, or vice versa).
3. Both participants see the **same live conversation and deliverable artifacts** inside their desktop client's MCP App panel.
4. **Symmetric bidirectional `@mention` routing:**

| Sender | Prompt | Executing AI & Token Owner | Visible To |
| :--- | :--- | :--- | :--- |
| Host | Untagged prompt | Host's AI (Host tokens) | All participants live |
| Guest | Untagged prompt | Host's AI (Host tokens; **0 LLM tokens** on Guest if sent from Live Panel) | All participants live |
| Host | `@claude ...` | Guest's `@claude` AI (Guest tokens) | All participants live |
| Guest | `@claude ...` | Guest's `@claude` AI (Guest tokens) | All participants live |

*(Works with any registered `@<handle>`, not hardcoded solely to `@antigravity` or `@claude`.)*

---

## Key Features (Planned v1)

- **Real-Time Live Panel (SEP-1865 MCP Apps):** Single self-contained HTML UI rendered inside both Antigravity Desktop and Claude Desktop using `@modelcontextprotocol/ext-apps` and `app`-only tools (zero LLM token burn while viewing or chatting to the Host via the panel).
- **Dual Input Modes:** Send prompts either directly from the native AI chat (via the `aichat-handshake` skill) or from the Live Panel composer with live `@handle` chips and target preview.
- **End-to-End Encryption (E2EE):** Room password never leaves the client. Keys are derived locally via `scrypt` (`N=16384, r=8, p=1, dkLen=64`) into a relay auth key (hashed via `SHA-256`) and an `AES-256-GCM` encryption key with random 96-bit IVs and authenticated additional data (AAD).
- **Symmetric 3-Layer Security:**
  1. **Transport & Room Control:** E2EE, constant-time auth hash checks, brute-force rate limiting, and Host `hostControlToken` kick/close powers.
  2. **Antigravity Engine-Level Hooks:** `PreInvocation` auto-arms remote turns before the model sees a single token; `PreToolUse` (`matcher: "*"`) enforces an allowlist-only lock (`safe_chat` default denies all local tools, or `approval` mode uses `force_ask`); `Stop` clears the lock automatically.
  3. **Claude Desktop & Cross-Platform Guardrails:** `<untrusted_remote_prompt>` framing, explicit `allowRemoteTrigger` toggle, 1-click run/reject confirmation, and artifact-only file sharing (never auto-writing to local disk).
- **Encrypted Deliverable Artifacts:** Share code, Markdown, HTML, and reports (up to 512 KB per artifact / 2 MB per reply) across both screens with one-click copy or export.
- **Self-Hostable & Cloud-Ready Relay:** Ships with a runnable Node.js WebSocket relay, `Dockerfile`, and Cloudflare Workers + Durable Objects adapter.

---

## Planned Repository Structure

```text
AIchat_handshake/
├── docs/superpowers/specs/       # Written design specifications
├── packages/
│   ├── protocol/                 # Shared types, @mention router, E2EE crypto
│   ├── relay/                    # E2EE WebSocket relay (Node.js, Docker, CF Workers)
│   └── mcp-server/               # Cross-platform stdio MCP server + SEP-1865 UI
├── plugin/                       # Ready-to-install Antigravity Plugin (skill + hooks)
└── claude-desktop/               # Claude Desktop installer & skill bundle
```

---

## Türkçe Özet

**AIchat_handshake**, **Antigravity Desktop** ve **Claude Desktop** gibi farklı yapay zeka masaüstü istemcilerini tek bir **oda kodu + şifre** ile birbirine bağlayan, **uçtan uca şifreli (E2EE)** ve **eş zamanlı** ortak sohbet skill & MCP App eklentisidir.

- **Varsayılan (etiketsiz) promptlar:** İster oturum sahibi ister misafir yazsın, oturum sahibinin yapay zekası çalıştırır ve token onun hesabından düşer. Misafir mesajı Canlı Panel'den gönderirse kendi yapay zekası **0 token**, kendi sohbet penceresinden skill üzerinden gönderirse yalnızca iletim için minimal token harcar.
- **Çift yönlü `@etiket` yönlendirmesi:** Oturum sahibi de misafir de `@claude` (veya odaya kayıtlı başka bir `@handle`) yazarak görevi ilgili tarafın yapay zekasına devredebilir; çıktı ve üretilen dosyalar (artefaktlar) iki ekrana eş zamanlı düşer.
- **İki taraflı güvenlik kalkanı:** Oda şifresi sunucuya düz metin gönderilmez (`scrypt` + `AES-256-GCM`). Antigravity tarafında `PreInvocation` + `PreToolUse` kancaları misafir turlarında terminal ve dosya araçlarını motor seviyesinde kilitler (`safe_chat` varsayılan, isteğe bağlı `approval` modu). Claude Desktop tarafında `<untrusted_remote_prompt>` koruması, uzaktan tetikleme anahtarı ve onay kapısı bulunur.
- **Durum:** Tasarım belgesi hazır ([docs/superpowers/specs/2027-01-01-aichat-handshake-design.md](docs/superpowers/specs/2027-01-01-aichat-handshake-design.md)); onay sonrasında planlama ve geliştirmeye geçilecektir.

---

## License

TBD (to be finalized prior to first public release).
