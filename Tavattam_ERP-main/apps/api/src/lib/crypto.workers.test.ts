import { pbkdf2 as derivePbkdf2 } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./crypto";

function legacyPasswordHash(password: string): Promise<string> {
  const iterations = 310_000;
  const salt = Uint8Array.from({ length: 16 }, (_, index) => 15 - index);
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
            `pbkdf2-sha256-v1$${iterations}$${Buffer.from(salt).toString("base64")}$${derived.toString("base64")}`,
          );
      },
    );
  });
}

describe("Cloudflare Workers password hashing", () => {
  it("generates and verifies a Workers-compatible 100,000-iteration hash", async () => {
    const hash = await hashPassword("workers runtime test password");
    expect(hash).toMatch(/^pbkdf2-sha256-v1\$100000\$/);
    expect(await verifyPassword("workers runtime test password", hash)).toBe(
      true,
    );
  });

  it("preserves verification of a supported 310,000-iteration hash", async () => {
    const hash = await legacyPasswordHash(
      "legacy workers runtime test password",
    );
    expect(
      await verifyPassword("legacy workers runtime test password", hash),
    ).toBe(true);
    expect(await verifyPassword("wrong password", hash)).toBe(false);
  });
});
