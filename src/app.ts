/** Wires the HTTP app: OAuth endpoints and metadata, the consent form, and the bearer-protected MCP endpoint. */
import express, { type Express } from "express";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Library } from "./library/retrieve.js";
import { buildMcpServer } from "./mcp/server.js";
import { consentPage } from "./oauth/consent-page.js";
import { ALL_SCOPES, type LibraryAuthProvider } from "./oauth/provider.js";

export type AppOptions = {
  provider: LibraryAuthProvider;
  library: Library;
  /** Public origin of this server, e.g. https://library.example.com */
  baseUrl: URL;
  /** The SDK rate-limits the OAuth endpoints by default; tests turn that off. */
  rateLimit?: false;
};

export function createApp({ provider, library, baseUrl, rateLimit }: AppOptions): Express {
  const app = express();
  const mcpUrl = new URL("/mcp", baseUrl);
  const limit = rateLimit === false ? { rateLimit: false as const } : {};

  // /.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource/mcp, /authorize, /token, /register, /revoke
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: baseUrl,
      resourceServerUrl: mcpUrl,
      resourceName: "Library MCP",
      scopesSupported: ALL_SCOPES,
      authorizationOptions: limit,
      tokenOptions: limit,
      clientRegistrationOptions: limit,
      revocationOptions: limit,
    }),
  );

  app.post("/consent", express.urlencoded({ extended: false }), (req, res) => {
    const body = req.body as Record<string, string | string[] | undefined>;
    const scopes = body.scopes === undefined ? [] : Array.isArray(body.scopes) ? body.scopes : [body.scopes];
    const result = provider.completeConsent({
      requestId: String(body.request_id ?? ""),
      approve: body.decision === "approve",
      scopes,
      password: String(body.password ?? ""),
    });
    res.setHeader("Cache-Control", "no-store");
    if ("redirect" in result) return void res.redirect(302, result.redirect);
    if (result.error === "wrong_password") {
      const retry = provider.pendingRequest(String(body.request_id));
      if (retry) return void res.status(401).type("html").send(consentPage({ ...retry, error: "That password is not correct." }));
    }
    res.status(400).type("text").send("This sign-in request has expired. Go back to the app and connect again.");
  });

  // A token must be valid, unexpired and issued for this resource. Without one the client gets a 401 that
  // points at the protected-resource metadata, which is how MCP clients discover where to sign in.
  const bearer = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
    expectedResource: mcpUrl,
  });

  // Stateless: a fresh server and transport per request, so any instance can answer any call.
  app.post("/mcp", bearer, express.json({ limit: "1mb" }), async (req, res) => {
    const server = buildMcpServer(library);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (_req, res) => void res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }));

  app.get("/", (_req, res) => void res.type("text").send("library-mcp: connect an MCP client to /mcp\n"));
  return app;
}
