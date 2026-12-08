import request from "supertest";
import { describe, expect, it } from "vitest";
import { BASE, REDIRECT, callTool, connect, decide, exchange, openConsent, pkce, register, setup } from "./helpers.js";

describe("discovery", () => {
  it("answers an unauthenticated MCP call with a 401 that points at the resource metadata", async () => {
    const { app } = setup();
    const res = await request(app).post("/mcp").send({});
    expect(res.status).toBe(401);
    expect(res.headers["www-authenticate"]).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("publishes protected-resource and authorization-server metadata", async () => {
    const { app } = setup();
    const resource = await request(app).get("/.well-known/oauth-protected-resource/mcp");
    expect(resource.body.resource).toBe(`${BASE}/mcp`);
    expect(resource.body.scopes_supported).toEqual(["library:search", "library:read"]);
    const server = await request(app).get("/.well-known/oauth-authorization-server");
    expect(server.body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(server.body.registration_endpoint).toBe(`${BASE}/register`);
    expect(server.body.revocation_endpoint).toBe(`${BASE}/revoke`);
  });
});

describe("consent", () => {
  it("shows the client name and requested scopes, escaped", async () => {
    const { app } = setup();
    const res = await request(app).post("/register").send({ client_name: "<script>alert(1)</script>", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" });
    const page = await openConsent(app, res.body.client_id, pkce().challenge);
    expect(page.res.status).toBe(200);
    expect(page.res.text).not.toContain("<script>alert(1)</script>");
    expect(page.res.text).toContain("&lt;script&gt;");
    expect(page.res.text).toContain("library:read");
  });

  it("rejects an unknown scope and an unregistered redirect URI", async () => {
    const { app } = setup();
    const clientId = await register(app);
    const bad = await openConsent(app, clientId, pkce().challenge, "library:delete");
    expect(new URL(bad.res.headers.location as string).searchParams.get("error")).toBe("invalid_scope");
    const res = await request(app).get("/authorize").query({ response_type: "code", client_id: clientId, redirect_uri: "https://evil.example/cb", code_challenge: "x", code_challenge_method: "S256" });
    expect(res.status).toBe(400);
  });

  it("sends access_denied back when the owner denies", async () => {
    const { app } = setup();
    const { requestId } = await openConsent(app, await register(app), pkce().challenge);
    const url = new URL((await decide(app, requestId, { decision: "deny" })).headers.location as string);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("xyz");
  });

  it("re-shows the form on a wrong password and closes the request after five wrong guesses", async () => {
    const { app } = setup();
    const { requestId } = await openConsent(app, await register(app), pkce().challenge);
    for (let i = 0; i < 5; i++) expect((await decide(app, requestId, { password: "nope" })).status).toBe(i < 4 ? 401 : 400);
    expect((await decide(app, requestId)).status).toBe(400);
  });
});

describe("tokens", () => {
  it("completes the authorization-code flow with PKCE and calls a tool", async () => {
    const { app } = setup();
    const { access_token, scope } = await connect(app);
    expect(scope).toBe("library:search library:read");
    const { result } = await callTool(app, access_token, "search_library", { query: "cow milk infants" });
    expect(result?.content[0]?.text).toContain("p2-0");
  });

  it("rejects a wrong PKCE verifier and a reused code", async () => {
    const { app } = setup();
    const clientId = await register(app);
    const { verifier, challenge } = pkce();
    const first = await openConsent(app, clientId, challenge);
    const code = new URL((await decide(app, first.requestId)).headers.location as string).searchParams.get("code")!;
    expect((await exchange(app, clientId, code, pkce().verifier)).body.error).toBe("invalid_grant");
    expect((await exchange(app, clientId, code, verifier)).status).toBe(200);
    expect((await exchange(app, clientId, code, verifier)).body.error).toBe("invalid_grant");
  });

  it("expires authorization codes after a minute and access tokens after an hour", async () => {
    const { app, clock } = setup();
    const clientId = await register(app);
    const { verifier, challenge } = pkce();
    const { requestId } = await openConsent(app, clientId, challenge);
    const code = new URL((await decide(app, requestId)).headers.location as string).searchParams.get("code")!;
    clock.now += 61;
    expect((await exchange(app, clientId, code, verifier)).body.error).toBe("invalid_grant");

    const { access_token } = await connect(app);
    clock.now += 3601;
    expect((await callTool(app, access_token, "get_library_summary", {})).status).toBe(401);
  });

  it("lets the owner grant fewer scopes than requested, and the tool enforces it", async () => {
    const { app } = setup();
    const { access_token, scope } = await connect(app, ["library:search"]);
    expect(scope).toBe("library:search");
    expect((await callTool(app, access_token, "search_library", { query: "vegetables" })).result?.isError).toBeFalsy();
    const read = await callTool(app, access_token, "read_source", { id: "p1-0" });
    expect(read.result?.isError).toBe(true);
    expect(read.result?.content[0]?.text).toContain("library:read");
  });

  it("rotates refresh tokens and revokes the whole grant when an old one is replayed", async () => {
    const { app } = setup();
    const { clientId, refresh_token } = await connect(app);
    const refresh = (token: string) => request(app).post("/token").type("form").send({ grant_type: "refresh_token", client_id: clientId, refresh_token: token });
    const second = (await refresh(refresh_token)).body as { access_token: string; refresh_token: string };
    expect(second.refresh_token).not.toBe(refresh_token);
    expect((await callTool(app, second.access_token, "get_library_summary", {})).status).toBe(200);
    expect((await refresh(refresh_token)).body.error).toBe("invalid_grant"); // replay of the old token
    expect((await callTool(app, second.access_token, "get_library_summary", {})).status).toBe(401);
    expect((await refresh(second.refresh_token)).body.error).toBe("invalid_grant");
  });

  it("cannot widen scope on refresh", async () => {
    const { app } = setup();
    const { clientId, refresh_token } = await connect(app, ["library:search"]);
    const res = await request(app).post("/token").type("form").send({ grant_type: "refresh_token", client_id: clientId, refresh_token, scope: "library:search library:read" });
    expect(res.body.error).toBe("invalid_scope");
  });

  it("revokes: an access token alone, or the whole grant through the refresh token", async () => {
    const { app } = setup();
    const a = await connect(app);
    await request(app).post("/revoke").type("form").send({ client_id: a.clientId, token: a.access_token });
    expect((await callTool(app, a.access_token, "get_library_summary", {})).status).toBe(401);

    const b = await connect(app);
    await request(app).post("/revoke").type("form").send({ client_id: b.clientId, token: b.refresh_token });
    expect((await callTool(app, b.access_token, "get_library_summary", {})).status).toBe(401);
  });

  it("refuses a token that was issued for a different resource", async () => {
    const { app } = setup();
    const clientId = await register(app);
    const { verifier, challenge } = pkce();
    const res = await request(app).get("/authorize").query({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", resource: "http://localhost:3000/other" });
    const requestId = /name="request_id" value="([^"]+)"/.exec(res.text)![1]!;
    const code = new URL((await decide(app, requestId)).headers.location as string).searchParams.get("code")!;
    const tokens = (await request(app).post("/token").type("form").send({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT })).body;
    expect((await callTool(app, tokens.access_token, "get_library_summary", {})).status).toBe(401);
  });
});

describe("tools", () => {
  it("lists three tools and reads a passage with its citation", async () => {
    const { app } = setup();
    const { access_token } = await connect(app);
    const list = await request(app).post("/mcp").set("Authorization", `Bearer ${access_token}`).set("Accept", "application/json, text/event-stream").send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(list.text).toContain("search_library");
    expect(list.text).toContain("read_source");
    expect(list.text).toContain("get_library_summary");
    const read = await callTool(app, access_token, "read_source", { id: "p3-0" });
    expect(read.result?.content[0]?.text).toContain("PDF page 3");
    expect((await callTool(app, access_token, "read_source", { id: "p99-0" })).result?.isError).toBe(true);
  });
});
