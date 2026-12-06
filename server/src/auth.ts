import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Per-run agent tokens: base64url(JSON claims) + "." + base64url(HMAC-SHA256).
 * The secret is created on first start, so agents get credentials with no setup.
 */
export interface RunTokenClaims {
  /** run id */
  rid: string;
  /** agent id */
  aid: string;
  /** company id */
  cid: string;
  /** expiry, epoch seconds */
  exp: number;
}

export class TokenSigner {
  constructor(private readonly secret: Buffer) {}

  static fromHome(home: string): TokenSigner {
    const file = path.join(home, "signing.key");
    if (!fs.existsSync(file)) {
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
    }
    return new TokenSigner(Buffer.from(fs.readFileSync(file, "utf8").trim(), "hex"));
  }

  static ephemeral(): TokenSigner {
    return new TokenSigner(randomBytes(32));
  }

  private mac(payload: string): Buffer {
    return createHmac("sha256", this.secret).update(payload).digest();
  }

  sign(claims: Omit<RunTokenClaims, "exp">, ttlSeconds: number): string {
    const full: RunTokenClaims = { ...claims, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
    const payload = Buffer.from(JSON.stringify(full)).toString("base64url");
    return `kbr_${payload}.${this.mac(payload).toString("base64url")}`;
  }

  /** Returns the claims if the signature is valid and the token has not expired, else null. */
  verify(token: string): RunTokenClaims | null {
    if (!token.startsWith("kbr_")) return null;
    const [payload, sig] = token.slice(4).split(".");
    if (!payload || !sig) return null;
    const expected = this.mac(payload);
    const given = Buffer.from(sig, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let claims: RunTokenClaims;
    try {
      claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (typeof claims.exp !== "number" || claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  }
}
