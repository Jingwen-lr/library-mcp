import { createHash, randomBytes } from "node:crypto";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Chunk } from "../src/library/chunk.js";
import { Library } from "../src/library/retrieve.js";
import { LibraryAuthProvider } from "../src/oauth/provider.js";

export const BASE = "http://localhost:3000";
export const PASSWORD = "correct horse";
export const REDIRECT = "http://localhost:9999/callback";

export const CHUNKS: Chunk[] = [
  { id: "p1-0", page: 1, section: "Vegetables", text: "Healthy dietary patterns include a variety of vegetables from all five subgroups." },
  { id: "p2-0", page: 2, section: "Infants", text: "Infants should not consume cow milk before age 12 months." },
  { id: "p3-0", page: 3, section: "Alcohol", text: "Adults who choose to drink are encouraged to limit daily intakes." },
];

export function setup() {
  const clock = { now: 1_800_000_000 };
  const provider = new LibraryAuthProvider(PASSWORD, () => clock.now);
  const app = createApp({ provider, library: new Library(CHUNKS, null, null), baseUrl: new URL(BASE), rateLimit: false });
  return { app, provider, clock };
}

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export async function register(app: ReturnType<typeof setup>["app"]) {
  const res = await request(app)
    .post("/register")
    .send({ client_name: "Test Client", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] });
  return res.body.client_id as string;
}

/** Opens the consent screen and returns the request id embedded in its form. */
export async function openConsent(app: ReturnType<typeof setup>["app"], clientId: string, challenge: string, scope = "passages:search passages:read") {
  const res = await request(app).get("/authorize").query({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256",
    scope, state: "xyz", resource: `${BASE}/mcp`,
  });
  return { res, requestId: /name="request_id" value="([^"]+)"/.exec(res.text)?.[1] ?? "" };
}

export async function decide(app: ReturnType<typeof setup>["app"], requestId: string, o: { decision?: string; scopes?: string[]; password?: string } = {}) {
  return request(app).post("/consent").type("form").send({
    request_id: requestId, decision: o.decision ?? "approve", scopes: o.scopes ?? ["passages:search", "passages:read"], password: o.password ?? PASSWORD,
  });
}

export async function exchange(app: ReturnType<typeof setup>["app"], clientId: string, code: string, verifier: string) {
  return request(app).post("/token").type("form").send({
    grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT, resource: `${BASE}/mcp`,
  });
}

/** Runs the whole flow and returns tokens. */
export async function connect(app: ReturnType<typeof setup>["app"], scopes?: string[]) {
  const clientId = await register(app);
  const { verifier, challenge } = pkce();
  const { requestId } = await openConsent(app, clientId, challenge);
  const redirect = (await decide(app, requestId, { scopes })).headers.location as string;
  const code = new URL(redirect).searchParams.get("code")!;
  const tokens = (await exchange(app, clientId, code, verifier)).body as { access_token: string; refresh_token: string; scope: string };
  return { clientId, ...tokens };
}

export async function callTool(app: ReturnType<typeof setup>["app"], token: string, name: string, args: object) {
  const res = await request(app)
    .post("/mcp")
    .set("Authorization", `Bearer ${token}`)
    .set("Accept", "application/json, text/event-stream")
    .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const payload = res.text.includes("data: ") ? JSON.parse(res.text.split("data: ")[1]!.split("\n")[0]!) : res.body;
  return { status: res.status, result: payload.result as { content: { text: string }[]; isError?: boolean } | undefined, res };
}
