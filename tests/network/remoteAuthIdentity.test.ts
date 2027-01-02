import { describe, expect, it } from "vitest";
import {
  parseStoredSigningPair,
  type RemoteAuthKeyPair,
} from "../../frontend/api/remote/src/remoteAuthIdentity";

describe("parseStoredSigningPair", () => {
  it("reloads a saved P-256 keypair containing full JWK metadata fields", () => {
    const saved: RemoteAuthKeyPair = {
      privateKey: new Uint8Array([1, 2, 3, 4]),
      publicKey: {
        key_ops: ["verify"],
        ext: true,
        kty: "EC",
        x: "abc123",
        y: "def456",
        crv: "P-256",
      },
    };

    const parsed = parseStoredSigningPair(saved);
    expect(parsed).not.toBeNull();
    expect(parsed?.privateKey).toEqual(saved.privateKey);
    expect(parsed?.publicKey).toEqual(saved.publicKey);
  });

  it("returns null when x or y coordinates are missing", () => {
    const missingY = parseStoredSigningPair({
      privateKey: new Uint8Array([1, 2, 3, 4]),
      publicKey: { kty: "EC", crv: "P-256", x: "abc123" },
    });
    expect(missingY).toBeNull();
  });
});
