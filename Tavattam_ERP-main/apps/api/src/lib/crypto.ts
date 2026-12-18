import { pbkdf2 } from "node:crypto";

const encoder = new TextEncoder();
export const PASSWORD_HASH_ITERATIONS = 100_000;
const MAX_PASSWORD_HASH_ITERATIONS = 1_000_000;
const PASSWORD_HASH_BYTES = 32;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export async function sha256(value: string | ArrayBuffer): Promise<string> {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  return toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

async function derivePasswordBits(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  if (iterations > PASSWORD_HASH_ITERATIONS) {
    return new Promise((resolve, reject) => {
      pbkdf2(encoder.encode(password), salt, iterations, PASSWORD_HASH_BYTES, "sha256", (error, derived) => {
        if (error) reject(error);
        else resolve(new Uint8Array(derived));
      });
    });
  }
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const webCryptoSalt = new Uint8Array(salt);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: webCryptoSalt, iterations, hash: "SHA-256" }, key, PASSWORD_HASH_BYTES * 8));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await derivePasswordBits(password, salt, PASSWORD_HASH_ITERATIONS);
  return `pbkdf2-sha256-v1$${PASSWORD_HASH_ITERATIONS}$${toBase64(salt)}$${toBase64(derived)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const [algorithm, iterationText, saltText, expectedText] = stored.split("$");
    if (!["pbkdf2-sha256", "pbkdf2-sha256-v1"].includes(algorithm ?? "") || !iterationText || !saltText || !expectedText) return false;
    const iterations = Number(iterationText);
    if (!Number.isSafeInteger(iterations) || iterations < PASSWORD_HASH_ITERATIONS || iterations > MAX_PASSWORD_HASH_ITERATIONS) return false;
    const decodedSalt = fromBase64(saltText);
    if (decodedSalt.length < 16) return false;
    const derived = await derivePasswordBits(password, decodedSalt, iterations);
    const expected = fromBase64(expectedText);
    if (derived.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < derived.length; index += 1) difference |= derived[index]! ^ expected[index]!;
    return difference === 0;
  } catch {
    return false;
  }
}

export function randomToken(bytes = 32): string {
  return toBase64(crypto.getRandomValues(new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function generateTemporaryPassword(length = 18): string {
  if (length < 12) throw new Error("Temporary passwords must contain at least 12 characters");
  const groups = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#$%^&*_-+"];
  const all = groups.join("");
  const characters = groups.map((group) => group[crypto.getRandomValues(new Uint32Array(1))[0]! % group.length]!);
  while (characters.length < length) characters.push(all[crypto.getRandomValues(new Uint32Array(1))[0]! % all.length]!);
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swap = crypto.getRandomValues(new Uint32Array(1))[0]! % (index + 1);
    [characters[index], characters[swap]] = [characters[swap]!, characters[index]!];
  }
  return characters.join("");
}

export function makeCode(prefix: string, name: string, id: string): string {
  const readable = name.normalize("NFKD").replace(/[^a-zA-Z0-9 ]/g, "").trim().split(/\s+/)[0]?.slice(0, 10).toUpperCase() || "RECORD";
  return `${prefix}-${readable}-${id.replaceAll("-", "").slice(0, 6).toUpperCase()}`;
}
