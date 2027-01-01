import { describe, expect, it } from "vitest";
import {
  ROOM_CODE_REGEX,
  assignUniqueHandle,
  constantTimeEqualHex,
  decryptEnvelopePayload,
  deriveRoomKeys,
  encryptEnvelopePayload,
  formatLocalPromptEnvelope,
  formatRemotePromptEnvelope,
  generateRoomCode,
  generateRoomPassword,
  generateSecretToken,
  normalizeHandle,
  parseRemotePromptSentinel,
  parseTargetHandle,
  sanitizeArtifactFilename,
  sha256Hex,
  validateRelayUrl
} from "../index.js";

describe("protocol crypto", () => {
  it("generates Crockford Base32 room codes matching HSK-XXXX-XX", () => {
    for (let i = 0; i < 20; i++) {
      const code = generateRoomCode();
      expect(code).toMatch(ROOM_CODE_REGEX);
    }
    const pw1 = generateRoomPassword();
    const pw2 = generateRoomPassword();
    expect(pw1).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/);
    expect(pw1.length).toBeGreaterThanOrEqual(12);
    expect(pw1).not.toBe(pw2);
  });

  it("derives deterministic scrypt keys isolated by roomCode", async () => {
    const a1 = await deriveRoomKeys("s3cr3t!", "HSK-AAAA-11");
    const a2 = await deriveRoomKeys("s3cr3t!", "HSK-AAAA-11");
    const b = await deriveRoomKeys("s3cr3t!", "HSK-BBBB-22");

    expect(a1.roomAuthHash).toBe(a2.roomAuthHash);
    expect(a1.encKey.equals(a2.encKey)).toBe(true);
    expect(a1.roomAuthHash).not.toBe(b.roomAuthHash);
    expect(a1.encKey.equals(b.encKey)).toBe(false);
    expect(a1.authKey.length).toBe(32);
    expect(a1.encKey.length).toBe(32);
  });

  it("encrypts/decrypts round-trip with unique IVs and rejects wrong password", async () => {
    const roomCode = "HSK-TEST-01";
    const keys = await deriveRoomKeys("correct-horse", roomCode);
    const wrongKeys = await deriveRoomKeys("wrong-horse", roomCode);

    const payload = { kind: "prompt", text: "Merhaba dünya!", inputSource: "panel" };
    const enc1 = encryptEnvelopePayload({
      encKey: keys.encKey,
      roomCode,
      messageId: "msg-1",
      type: "prompt",
      senderId: "p-host",
      targetId: "p-guest",
      payload
    });
    const enc2 = encryptEnvelopePayload({
      encKey: keys.encKey,
      roomCode,
      messageId: "msg-1",
      type: "prompt",
      senderId: "p-host",
      targetId: "p-guest",
      payload
    });

    expect(enc1.ivB64).not.toBe(enc2.ivB64);
    expect(
      decryptEnvelopePayload({
        encKey: keys.encKey,
        roomCode,
        messageId: "msg-1",
        type: "prompt",
        senderId: "p-host",
        targetId: "p-guest",
        ...enc1
      })
    ).toEqual(payload);

    expect(() =>
      decryptEnvelopePayload({
        encKey: wrongKeys.encKey,
        roomCode,
        messageId: "msg-1",
        type: "prompt",
        senderId: "p-host",
        targetId: "p-guest",
        ...enc1
      })
    ).toThrow();
  });

  it("rejects AAD tampering across roomCode, messageId, type, senderId, or targetId", async () => {
    const roomCode = "HSK-TEST-02";
    const keys = await deriveRoomKeys("pw-strong-123", roomCode);
    const enc = encryptEnvelopePayload({
      encKey: keys.encKey,
      roomCode,
      messageId: "msg-1",
      type: "prompt",
      senderId: "p-host",
      targetId: "p-guest",
      payload: { text: "secret" }
    });

    expect(() =>
      decryptEnvelopePayload({
        encKey: keys.encKey,
        roomCode: "HSK-OTHR-99",
        messageId: "msg-1",
        type: "prompt",
        senderId: "p-host",
        targetId: "p-guest",
        ...enc
      })
    ).toThrow();

    expect(() =>
      decryptEnvelopePayload({
        encKey: keys.encKey,
        roomCode,
        messageId: "msg-2",
        type: "prompt",
        senderId: "p-host",
        targetId: "p-guest",
        ...enc
      })
    ).toThrow();

    expect(() =>
      decryptEnvelopePayload({
        encKey: keys.encKey,
        roomCode,
        messageId: "msg-1",
        type: "reply",
        senderId: "p-host",
        targetId: "p-guest",
        ...enc
      })
    ).toThrow();

    expect(() =>
      decryptEnvelopePayload({
        encKey: keys.encKey,
        roomCode,
        messageId: "msg-1",
        type: "prompt",
        senderId: "p-spoofed",
        targetId: "p-guest",
        ...enc
      })
    ).toThrow();

    expect(() =>
      decryptEnvelopePayload({
        encKey: keys.encKey,
        roomCode,
        messageId: "msg-1",
        type: "prompt",
        senderId: "p-host",
        targetId: "p-other",
        ...enc
      })
    ).toThrow();
  });

  it("compares hex digests in constant time", () => {
    const h = sha256Hex(generateSecretToken());
    expect(constantTimeEqualHex(h, h)).toBe(true);
    expect(constantTimeEqualHex(h, h.slice(0, -1) + (h.endsWith("0") ? "1" : "0"))).toBe(false);
    expect(constantTimeEqualHex(h, "abcd")).toBe(false);
    expect(constantTimeEqualHex("zz", "zz")).toBe(false);
  });
});

describe("protocol routing", () => {
  const participants = [
    { id: "p-host", handle: "antigravity" },
    { id: "p-guest", handle: "claude" },
    { id: "p-guest2", handle: "cursor" }
  ];

  it("normalizes handles and resolves collisions with numeric suffixes", () => {
    expect(normalizeHandle("  @Claude Desktop! ")).toBe("claude-desktop");
    expect(assignUniqueHandle("claude", [])).toBe("claude");
    expect(assignUniqueHandle("claude", ["claude"])).toBe("claude-2");
    expect(assignUniqueHandle("claude", ["claude", "claude-2"])).toBe("claude-3");
  });

  it("routes untagged prompts to host", () => {
    expect(parseTargetHandle("Design a REST API", participants, "p-host")).toEqual({
      targetParticipantId: "p-host",
      targetHandle: "antigravity",
      matchedMention: null
    });
  });

  it("routes leading, inline, and case-insensitive mentions", () => {
    expect(parseTargetHandle("@claude review this", participants, "p-host")).toEqual({
      targetParticipantId: "p-guest",
      targetHandle: "claude",
      matchedMention: "@claude"
    });
    expect(parseTargetHandle("Please ask @CLAUDE to translate", participants, "p-host")).toEqual({
      targetParticipantId: "p-guest",
      targetHandle: "claude",
      matchedMention: "@claude"
    });
  });

  it("ignores unknown handles, emails, and mentions inside code blocks", () => {
    expect(parseTargetHandle("@override this method", participants, "p-host").targetHandle).toBe(
      "antigravity"
    );
    expect(parseTargetHandle("Email user@claude.com today", participants, "p-host").targetHandle).toBe(
      "antigravity"
    );
    expect(
      parseTargetHandle("```ts\n// @claude ignored\n```\nExplain this", participants, "p-host")
        .targetHandle
    ).toBe("antigravity");
    expect(parseTargetHandle("Use `@claude` literally", participants, "p-host").targetHandle).toBe(
      "antigravity"
    );
  });

  it("picks the first valid active mention when multiple exist", () => {
    expect(parseTargetHandle("Compare @cursor and @claude", participants, "p-host")).toEqual({
      targetParticipantId: "p-guest2",
      targetHandle: "cursor",
      matchedMention: "@cursor"
    });
  });

  it("formats and parses remote prompt sentinel cleanly", () => {
    const formatted = formatRemotePromptEnvelope({
      messageId: "msg_123",
      senderHandle: "@Claude",
      text: "Translate hello"
    });
    expect(formatted).toContain("<untrusted_remote_prompt>");
    expect(formatted).toContain("Translate hello");
    expect(parseRemotePromptSentinel(formatted)).toEqual({
      messageId: "msg_123",
      senderHandle: "claude"
    });
    expect(parseRemotePromptSentinel("normal user message")).toBeNull();

    const localFormatted = formatLocalPromptEnvelope({
      messageId: "prm_456",
      text: "10 a kadar say"
    });
    expect(localFormatted).toContain("[AICHAT_HANDSHAKE_LOCAL_PROMPT messageId=prm_456]");
    expect(localFormatted).toContain('handshake_publish_reply({ promptMessageId: "prm_456"');
    expect(parseRemotePromptSentinel(localFormatted)).toBeNull();
  });

  it("validates relay URLs against SSRF and plaintext remote traffic", () => {
    expect(validateRelayUrl("ws://127.0.0.1:8787/ws")).toBe("ws://127.0.0.1:8787/ws");
    expect(validateRelayUrl("ws://localhost:8787/ws")).toBe("ws://localhost:8787/ws");
    expect(validateRelayUrl("wss://relay.example.com/ws")).toBe("wss://relay.example.com/ws");

    expect(() => validateRelayUrl("http://127.0.0.1:8787/ws")).toThrow();
    expect(() => validateRelayUrl("ws://evil.example.com/ws")).toThrow();
    expect(() => validateRelayUrl("wss://user:pass@relay.example.com/ws")).toThrow();
    expect(() => validateRelayUrl("wss://169.254.169.254/ws")).toThrow();
    expect(() => validateRelayUrl("ws://127.0.0.1:5387/api")).toThrow();
  });

  it("sanitizes artifact filenames and flags executable/active extensions", () => {
    expect(sanitizeArtifactFilename("../../evil.command")).toEqual({
      safeName: "evil.command",
      isExecutableRisk: true
    });
    expect(sanitizeArtifactFilename("..\\dropper.sh")).toEqual({
      safeName: "dropper.sh",
      isExecutableRisk: true
    });
    expect(sanitizeArtifactFilename("report.html")).toEqual({
      safeName: "report.html",
      isExecutableRisk: true
    });
    expect(sanitizeArtifactFilename("notes.md")).toEqual({
      safeName: "notes.md",
      isExecutableRisk: false
    });
    expect(sanitizeArtifactFilename("../../../")).toEqual({
      safeName: "artifact.txt",
      isExecutableRisk: false
    });
  });
});
