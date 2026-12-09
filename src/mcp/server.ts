/** The MCP tools. Each tool checks the token's scopes itself, so a narrowed grant narrows what the model can do. */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import type { Library } from "../library/retrieve.js";
import type { Scope } from "../oauth/provider.js";

const SOURCE = "Dietary Guidelines for Americans, 2020-2025";
type Result = { content: { type: "text"; text: string }[]; isError?: boolean };

const text = (value: unknown): Result => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

function missingScope(auth: AuthInfo | undefined, scope: Scope): Result | null {
  if (auth?.scopes.includes(scope)) return null;
  return { ...text(`This connection was not granted the "${scope}" permission. Ask the library owner to reconnect and allow it.`), isError: true };
}

export function buildMcpServer(library: Library): McpServer {
  const server = new McpServer({ name: "library-mcp", version: "0.1.0" });

  server.registerTool(
    "list_sections",
    { description: "List what is in the library: the source document and its sections, with passage counts.", inputSchema: {} },
    async (_args, extra) => {
      const denied = missingScope(extra.authInfo, "passages:search");
      if (denied) return denied;
      const sections = new Map<string, number>();
      for (const c of library.chunks) sections.set(c.section, (sections.get(c.section) ?? 0) + 1);
      return text({ source: SOURCE, passages: library.chunks.length, sections: Object.fromEntries(sections) });
    },
  );

  server.registerTool(
    "search_passages",
    {
      description:
        "Search the library for passages that answer a question. Returns short snippets with ids; call read_passage for the full passage before quoting it.",
      inputSchema: {
        query: z.string().min(2).max(500).describe("A question or keywords"),
        limit: z.number().int().min(1).max(10).default(5),
      },
    },
    async ({ query, limit }, extra) => {
      const denied = missingScope(extra.authInfo, "passages:search");
      if (denied) return denied;
      const hits = await library.search(query, limit, "hybrid");
      if (hits.length === 0) return text("No passages matched. The library may not cover this topic.");
      return text(
        hits.map((h) => ({
          id: h.chunk.id,
          section: h.chunk.section,
          pdf_page: h.chunk.page,
          snippet: h.chunk.text.length > 280 ? h.chunk.text.slice(0, 280) + "…" : h.chunk.text,
        })),
      );
    },
  );

  server.registerTool(
    "read_passage",
    {
      description: "Read one passage in full by the id that search_passages returned.",
      inputSchema: { id: z.string().regex(/^p\d+-\d+$/).describe("Passage id, e.g. p44-1") },
    },
    async ({ id }, extra) => {
      const denied = missingScope(extra.authInfo, "passages:read");
      if (denied) return denied;
      const chunk = library.get(id);
      if (!chunk) return { ...text(`No passage has the id "${id}". Use an id from search_passages.`), isError: true };
      return text({ id: chunk.id, citation: `${SOURCE}, ${chunk.section}, PDF page ${chunk.page}`, text: chunk.text });
    },
  );

  return server;
}
