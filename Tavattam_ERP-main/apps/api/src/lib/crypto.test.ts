import { pbkdf2 as derivePbkdf2 } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  generateTemporaryPassword,
  hashPassword,
  makeCode,
  PASSWORD_HASH_ITERATIONS,
  verifyPassword,
} from "./crypto";

function legacyPasswordHash(
  password: string,
  iterations = 310_000,
): Promise<string> {
  const salt = Uint8Array.from({ length: 16 }, (_, index) => index);
  return new Promise((resolve, reject) => {
    derivePbkdf2(
      new TextEncoder().encode(password),
      salt,
      iterations,
      32,
      "sha256",
      (error, derived) => {
        if (error) reject(error);
        else
          resolve(
            `pbkdf2-sha256$${iterations}$${Buffer.from(salt).toString("base64")}$${derived.toString("base64")}`,
          );
      },
    );
  });
}

describe("password storage", () => {
  it("hashes with salt and verifies without storing the password", async () => {
    const hash = await hashPassword("a secure test password");
    expect(PASSWORD_HASH_ITERATIONS).toBe(100_000);
    expect(hash).toMatch(/^pbkdf2-sha256-v1\$100000\$/);
    expect(hash).not.toContain("a secure test password");
    expect(await verifyPassword("a secure test password", hash)).toBe(true);
    expect(await verifyPassword("wrong password", hash)).toBe(false);
  });

  it("continues to verify supported legacy hashes with their stored iteration count", async () => {
    const hash = await legacyPasswordHash("an existing user password");
    expect(await verifyPassword("an existing user password", hash)).toBe(true);
    expect(await verifyPassword("wrong password", hash)).toBe(false);
  });

  it("rejects malformed or unsupported password hashes", async () => {
    expect(
      await verifyPassword(
        "password",
        "pbkdf2-sha256-v1$99999$invalid$invalid",
      ),
    ).toBe(false);
    expect(
      await verifyPassword("password", "unknown$100000$invalid$invalid"),
    ).toBe(false);
  });

  it("generates policy-compliant one-time credentials", () => {
    const password = generateTemporaryPassword();
    expect(password).toHaveLength(18);
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/[0-9]/);
    expect(password).toMatch(/[^A-Za-z0-9]/);
  });
});

describe("human-readable identifiers", () => {
  it("keeps a readable prefix and collision-resistant suffix", () => {
    expect(
      makeCode("TAV", "Arun Nair", "12345678-1234-1234-1234-1234567890ab"),
    ).toBe("TAV-ARUN-123456");
  });
});
