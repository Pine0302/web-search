/**
 * Smoke test: launches web-search-mcp-lite as a child process,
 * performs the MCP handshake, calls tools/list and web_search,
 * verifies results.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: "npx",
  args: ["tsx", "src/index.ts"],
  cwd: new URL("..", import.meta.url).pathname,
  stderr: "inherit",
});

const client = new Client(
  { name: "smoke-test", version: "1.0.0" },
  { capabilities: {} }
);

async function main() {
  console.log("[smoke] Connecting to web-search-mcp-lite...\n");
  await client.connect(transport);

  // 1. Test tools/list
  console.log("[smoke] Calling tools/list...");
  const tools = await client.listTools();
  console.log("Tools:", JSON.stringify(tools.tools.map((t) => t.name), null, 2));

  if (tools.tools.length !== 1) {
    throw new Error(`Expected exactly 1 tool, got ${tools.tools.length}`);
  }
  if (tools.tools[0].name !== "web_search") {
    throw new Error(`Expected tool 'web_search', got '${tools.tools[0].name}'`);
  }
  console.log("✓ tools/list exposes exactly 1 tool: web_search\n");

  // 2. Test web_search
  console.log("[smoke] Calling web_search with query='TypeScript MCP tutorial'...");
  const result = await client.callTool({
    name: "web_search",
    arguments: { query: "TypeScript MCP tutorial" },
  });

  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content.find((c) => c.type === "text")?.text ?? "";
  const parsed = JSON.parse(text);

  // Verify it's an array
  if (!Array.isArray(parsed)) {
    throw new Error(`Expected JSON array, got ${typeof parsed}`);
  }
  console.log(`✓ Result is JSON array with ${parsed.length} items\n`);

  // Verify each item has only title/url/snippet
  for (const item of parsed) {
    const keys = Object.keys(item).sort();
    const expected = ["snippet", "title", "url"];
    if (JSON.stringify(keys) !== JSON.stringify(expected)) {
      throw new Error(`Expected keys [title, url, snippet], got [${keys.join(", ")}]`);
    }
    // Verify snippet length
    if (item.snippet.length > 303) {
      // 300 + "..."
      throw new Error(`Snippet too long: ${item.snippet.length} chars`);
    }
  }
  console.log("✓ All items have correct keys and snippet lengths\n");

  // Verify domain dedup
  const domains = parsed.map((r: { url: string }) => {
    try {
      return new URL(r.url).hostname;
    } catch {
      return r.url;
    }
  });
  const uniqueDomains = new Set(domains);
  if (domains.length !== uniqueDomains.size) {
    throw new Error(`Domain dedup failed: ${domains.length} items but only ${uniqueDomains.size} unique domains`);
  }
  console.log("✓ Domain dedup verified (all domains unique)\n");

  console.log("=== Smoke test PASSED ===");
  process.exit(0);
}

main().catch((err) => {
  console.error("=== Smoke test FAILED ===");
  console.error(err);
  process.exit(1);
});
