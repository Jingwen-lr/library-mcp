/** Starts the server. PORT, BASE_URL and OWNER_PASSWORD come from the environment. */
import { randomBytes } from "node:crypto";
import { createApp } from "./app.js";
import { loadLibrary } from "./library/store.js";
import { LibraryAuthProvider } from "./oauth/provider.js";

const port = Number(process.env.PORT ?? 3000);
const baseUrl = new URL(process.env.BASE_URL ?? `http://localhost:${port}`);
let ownerPassword = process.env.OWNER_PASSWORD;
if (!ownerPassword) {
  ownerPassword = randomBytes(9).toString("base64url");
  console.log(`OWNER_PASSWORD is not set. Generated one for this run: ${ownerPassword}`);
}

const library = loadLibrary();
if (!library.hasVectors) console.warn("No usable embeddings in data/index: falling back to keyword search. Run `npm run index`.");
createApp({ provider: new LibraryAuthProvider(ownerPassword), library, baseUrl }).listen(port, () => {
  console.log(`library-mcp listening. MCP endpoint: ${new URL("/mcp", baseUrl).href} (${library.chunks.length} passages)`);
});
