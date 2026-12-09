/**
 * The authorization server behind the MCP endpoint: OAuth 2.1 authorization-code flow with PKCE,
 * a consent screen, scoped opaque tokens, refresh-token rotation and revocation.
 *
 * State lives in memory, which suits a single-owner demo server. For anything shared, put the four
 * maps behind a database: nothing outside this file knows how they are stored.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import { InvalidGrantError, InvalidScopeError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { consentPage } from "./consent-page.js";

export const SCOPES = {
  "passages:search": "Search your library and see matching passages",
  "passages:read": "Read the full text of a passage",
} as const;
export type Scope = keyof typeof SCOPES;
export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];

const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 30 * 24 * 60 * 60;
const CODE_TTL_S = 60;
const CONSENT_TTL_S = 10 * 60;
const MAX_WRONG_PASSWORDS = 5;

type Pending = { client: OAuthClientInformationFull; params: AuthorizationParams; scopes: Scope[]; expiresAt: number; wrongPasswords: number };
type Code = { clientId: string; scopes: Scope[]; challenge: string; redirectUri: string; resource?: string; expiresAt: number };
type Token = { kind: "access" | "refresh"; grantId: string; clientId: string; scopes: Scope[]; resource?: string; expiresAt: number };

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const newSecret = () => randomBytes(32).toString("base64url");

export type ConsentDecision = { requestId: string; approve: boolean; scopes: string[]; password: string };

export class LibraryAuthProvider implements OAuthServerProvider {
  private readonly clients = new Map<string, OAuthClientInformationFull>();
  private readonly pending = new Map<string, Pending>();
  private readonly codes = new Map<string, Code>();
  /** Keyed by the SHA-256 of the token, so a dump of this map holds no usable tokens. */
  private readonly tokens = new Map<string, Token>();

  constructor(
    private readonly ownerPassword: string,
    /** Seconds since the epoch; injectable so tests can move time forward. */
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  readonly clientsStore: OAuthRegisteredClientsStore = {
    getClient: (id) => this.clients.get(id),
    registerClient: (client) => {
      const full = client as OAuthClientInformationFull;
      this.clients.set(full.client_id, full);
      return full;
    },
  };

  /** Step 1: show the owner what the client is asking for. Nothing is granted yet. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    const requested = params.scopes?.length ? params.scopes : ALL_SCOPES;
    const unknown = requested.filter((s) => !(s in SCOPES));
    if (unknown.length) throw new InvalidScopeError(`Unknown scope: ${unknown.join(" ")}`);
    const requestId = randomUUID();
    this.pending.set(requestId, { client, params, scopes: requested as Scope[], expiresAt: this.now() + CONSENT_TTL_S, wrongPasswords: 0 });
    res
      .status(200)
      .setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
      .setHeader("Cache-Control", "no-store")
      .type("html")
      .send(consentPage({ requestId, client, scopes: requested as Scope[], redirectUri: params.redirectUri }));
  }

  /**
   * Step 2: the owner's answer from the consent screen. Returns where to send the browser.
   * A wrong password leaves the pending request open so the form can be shown again.
   */
  completeConsent(decision: ConsentDecision): { redirect: string } | { error: "unknown_request" | "wrong_password" } {
    const pending = this.pending.get(decision.requestId);
    if (!pending || pending.expiresAt < this.now()) {
      this.pending.delete(decision.requestId);
      return { error: "unknown_request" };
    }
    const target = new URL(pending.params.redirectUri);
    if (pending.params.state) target.searchParams.set("state", pending.params.state);
    // The owner may untick scopes, but can never grant more than the client asked for.
    const granted = pending.scopes.filter((s) => decision.scopes.includes(s));
    if (!decision.approve || granted.length === 0) {
      this.pending.delete(decision.requestId);
      target.searchParams.set("error", "access_denied");
      return { redirect: target.href };
    }
    if (!this.passwordMatches(decision.password)) {
      // Five wrong guesses close the request, so the form cannot be used to brute-force the password.
      if (++pending.wrongPasswords >= MAX_WRONG_PASSWORDS) this.pending.delete(decision.requestId);
      return { error: "wrong_password" };
    }
    this.pending.delete(decision.requestId);
    const code = newSecret();
    this.codes.set(code, {
      clientId: pending.client.client_id,
      scopes: granted,
      challenge: pending.params.codeChallenge,
      redirectUri: pending.params.redirectUri,
      resource: pending.params.resource?.href,
      expiresAt: this.now() + CODE_TTL_S,
    });
    target.searchParams.set("code", code);
    return { redirect: target.href };
  }

  /** The still-open request behind a consent form, for re-showing the form after a wrong password. */
  pendingRequest(requestId: string): { requestId: string; client: OAuthClientInformationFull; scopes: Scope[]; redirectUri: string } | null {
    const p = this.pending.get(requestId);
    return p && p.expiresAt >= this.now() ? { requestId, client: p.client, scopes: p.scopes, redirectUri: p.params.redirectUri } : null;
  }

  /** The SDK's token handler checks the PKCE verifier against this before calling exchangeAuthorizationCode. */
  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    return this.liveCode(client, authorizationCode).challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const code = this.liveCode(client, authorizationCode);
    this.codes.delete(authorizationCode); // single use
    if (redirectUri && redirectUri !== code.redirectUri) throw new InvalidGrantError("redirect_uri does not match the authorization request");
    if (resource && code.resource && resource.href !== code.resource) throw new InvalidGrantError("resource does not match the authorization request");
    return this.issue(randomUUID(), client.client_id, code.scopes, code.resource);
  }

  /** Refresh tokens rotate. Presenting one that was already used revokes every token from that grant. */
  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[]): Promise<OAuthTokens> {
    const record = this.tokens.get(hash(refreshToken));
    if (!record || record.kind !== "refresh" || record.clientId !== client.client_id) {
      const reused = this.usedRefresh.get(hash(refreshToken));
      if (reused) this.revokeGrant(reused);
      throw new InvalidGrantError("Invalid refresh token");
    }
    if (record.expiresAt < this.now()) throw new InvalidGrantError("Refresh token expired");
    const narrowed = scopes?.length ? scopes : record.scopes;
    if (narrowed.some((s) => !record.scopes.includes(s as Scope))) throw new InvalidScopeError("Cannot widen scope on refresh");
    this.tokens.delete(hash(refreshToken));
    this.usedRefresh.set(hash(refreshToken), record.grantId);
    return this.issue(record.grantId, record.clientId, narrowed as Scope[], record.resource);
  }
  private readonly usedRefresh = new Map<string, string>();

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const record = this.tokens.get(hash(token));
    if (!record || record.kind !== "access") throw new InvalidTokenError("Unknown or revoked token");
    if (record.expiresAt < this.now()) throw new InvalidTokenError("Token expired");
    return {
      token,
      clientId: record.clientId,
      scopes: record.scopes,
      expiresAt: record.expiresAt,
      resource: record.resource ? new URL(record.resource) : undefined,
    };
  }

  /** RFC 7009. Revoking a refresh token ends the whole grant; revoking an access token ends only that token. */
  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const record = this.tokens.get(hash(request.token));
    if (!record || record.clientId !== client.client_id) return;
    if (record.kind === "refresh") this.revokeGrant(record.grantId);
    else this.tokens.delete(hash(request.token));
  }

  private revokeGrant(grantId: string): void {
    for (const [key, t] of this.tokens) if (t.grantId === grantId) this.tokens.delete(key);
  }

  private liveCode(client: OAuthClientInformationFull, authorizationCode: string): Code {
    const code = this.codes.get(authorizationCode);
    if (!code || code.clientId !== client.client_id) throw new InvalidGrantError("Invalid authorization code");
    if (code.expiresAt < this.now()) {
      this.codes.delete(authorizationCode);
      throw new InvalidGrantError("Authorization code expired");
    }
    return code;
  }

  private issue(grantId: string, clientId: string, scopes: Scope[], resource?: string): OAuthTokens {
    const access = newSecret();
    const refresh = newSecret();
    const base = { grantId, clientId, scopes, resource };
    this.tokens.set(hash(access), { ...base, kind: "access", expiresAt: this.now() + ACCESS_TTL_S });
    this.tokens.set(hash(refresh), { ...base, kind: "refresh", expiresAt: this.now() + REFRESH_TTL_S });
    return { access_token: access, token_type: "bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: scopes.join(" ") };
  }

  private passwordMatches(given: string): boolean {
    const a = createHash("sha256").update(given).digest();
    const b = createHash("sha256").update(this.ownerPassword).digest();
    return timingSafeEqual(a, b);
  }
}
