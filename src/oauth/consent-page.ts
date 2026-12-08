/** The consent screen. Every value that came from the client is HTML-escaped; the page loads nothing external. */
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { SCOPES, type Scope } from "./provider.js";

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function consentPage(o: { requestId: string; client: OAuthClientInformationFull; scopes: Scope[]; redirectUri: string; error?: string }): string {
  const name = escapeHtml(o.client.client_name ?? "An unnamed app");
  const host = escapeHtml(new URL(o.redirectUri).host);
  const boxes = o.scopes
    .map((s) => `<label><input type="checkbox" name="scopes" value="${escapeHtml(s)}" checked> ${escapeHtml(SCOPES[s])} <code>${escapeHtml(s)}</code></label>`)
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Allow access to your library?</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 30rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  label { display: block; margin: .5rem 0; } code { color: #555; font-size: .85em; }
  input[type=password] { width: 100%; padding: .5rem; font: inherit; box-sizing: border-box; }
  button { font: inherit; padding: .5rem 1rem; margin: 1rem .5rem 0 0; } .error { color: #b00020; }
</style></head><body>
<h1>Allow access to your library?</h1>
<p><strong>${name}</strong> wants to connect. After you decide, you will be sent back to <strong>${host}</strong>.</p>
${o.error ? `<p class="error" role="alert">${escapeHtml(o.error)}</p>` : ""}
<form method="post" action="/consent">
  <input type="hidden" name="request_id" value="${escapeHtml(o.requestId)}">
  <fieldset><legend>It will be able to</legend>
${boxes}
  </fieldset>
  <label for="password">Owner password</label>
  <input id="password" type="password" name="password" autocomplete="current-password">
  <button type="submit" name="decision" value="approve">Allow</button>
  <button type="submit" name="decision" value="deny">Deny</button>
</form>
<p>You can untick anything you do not want to share. Access can be revoked at any time.</p>
</body></html>`;
}
