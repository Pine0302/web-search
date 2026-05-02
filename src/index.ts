#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

// ---------------------------------------------------------------------------
// Upstream one-search-mcp client (persistent, lazy-initialized)
// ---------------------------------------------------------------------------

let upstreamClient: Client | null = null;

async function getUpstreamClient(): Promise<Client> {
  if (upstreamClient) return upstreamClient;

  const transport = new StdioClientTransport({
    command: "npx",
    args: ["-y", "one-search-mcp"],
    stderr: "pipe",
  });

  // Forward upstream stderr for debugging
  if (transport.stderr) {
    transport.stderr.on("data", (data: Buffer) => {
      process.stderr.write(`[one-search-mcp] ${data.toString()}`);
    });
  }

  const client = new Client(
    { name: "web-search-mcp-lite", version: "1.0.0" },
    { capabilities: {} }
  );

  await client.connect(transport);
  upstreamClient = client;
  return client;
}

// ---------------------------------------------------------------------------
// Parsing: convert one_search text response into structured results
// ---------------------------------------------------------------------------

interface ParsedResult {
  title: string;
  url: string;
  snippet: string;
}

function parseOneSearchResponse(text: string): ParsedResult[] {
  const results: ParsedResult[] = [];

  // Split by blank lines to separate result blocks
  const blocks = text.split(/\n\n+/);
  let current: Partial<ParsedResult> = {};

  for (const block of blocks) {
    const lines = block.split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      const titleMatch = trimmed.match(/^Title:\s*(.+)/i);
      const urlMatch = trimmed.match(/^URL:\s*(.+)/i);
      const descMatch = trimmed.match(/^(?:Description|Snippet):\s*(.+)/i);

      if (titleMatch) {
        // If we already have a complete result, push it and start fresh
        if (current.title && current.url) {
          results.push({ title: current.title, url: current.url, snippet: current.snippet ?? "" });
          current = {};
        }
        current.title = titleMatch[1];
      } else if (urlMatch) {
        current.url = urlMatch[1];
      } else if (descMatch) {
        current.snippet = descMatch[1];
      }
    }
  }

  // Push any remaining result
  if (current.title && current.url) {
    results.push({ title: current.title, url: current.url, snippet: current.snippet ?? "" });
  }

  return results;
}

// ---------------------------------------------------------------------------
// Post-processing pipeline
// ---------------------------------------------------------------------------

const MAX_SNIPPET_LENGTH = 300;

function truncateSnippet(snippet: string): string {
  if (snippet.length <= MAX_SNIPPET_LENGTH) return snippet;
  return snippet.slice(0, MAX_SNIPPET_LENGTH) + "...";
}

function deduplicateByDomain(results: SearchResult[]): SearchResult[] {
  const seen = new Set<string>();
  const out: SearchResult[] = [];

  for (const r of results) {
    let hostname: string;
    try {
      hostname = new URL(r.url).hostname;
    } catch {
      // Invalid URL — keep it as-is (won't collide with valid URLs)
      hostname = r.url;
    }
    if (seen.has(hostname)) continue;
    seen.add(hostname);
    out.push(r);
  }

  return out;
}

function processResults(raw: ParsedResult[]): SearchResult[] {
  // 1. Field filter: keep only title / url / snippet
  let results: SearchResult[] = raw.map((r) => ({
    title: r.title,
    url: r.url,
    snippet: r.snippet,
  }));

  // 2. Truncate snippets
  results = results.map((r) => ({
    ...r,
    snippet: truncateSnippet(r.snippet),
  }));

  // 3. Deduplicate by domain
  results = deduplicateByDomain(results);

  return results;
}

// ---------------------------------------------------------------------------
// MCP Server
// ---------------------------------------------------------------------------

const server = new McpServer({
  name: "web-search-mcp-lite",
  version: "1.0.0",
});

server.registerTool(
  "web_search",
  {
    description: "Search the web and return deduplicated, trimmed results (max 10).",
    inputSchema: {
      query: z.string().describe("Search query"),
    },
  },
  async ({ query }) => {
    const client = await getUpstreamClient();

    // Always force limit=10 — caller-supplied limit is ignored by design
    const raw = await client.callTool({
      name: "one_search",
      arguments: { query, limit: 10 },
    });

    // Extract text from response content
    const textParts: string[] = [];
    const content = (raw as { content?: Array<{ type: string; text?: string }> }).content;
    if (content) {
      for (const item of content) {
        if (item.type === "text" && item.text) {
          textParts.push(item.text);
        }
      }
    }
    const combined = textParts.join("\n");

    // Parse → filter → truncate → dedup
    const parsed = parseOneSearchResponse(combined);
    const processed = processResults(parsed);

    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(processed, null, 2),
        },
      ],
    };
  }
);

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write("web-search-mcp-lite started\n");
}

main().catch((err) => {
  process.stderr.write(`web-search-mcp-lite fatal: ${err.message}\n`);
  process.exit(1);
});
