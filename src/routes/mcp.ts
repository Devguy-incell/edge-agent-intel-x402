import type { Network } from "@x402/core/types";
import type { Context } from "hono";

interface McpToolDef {
  name: string;
  path: string;
  priceUsd: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: "web_read",
    path: "/v1/read",
    priceUsd: "0.004",
    description:
      "Fetch any public web page (<=256 KB) and extract clean Markdown, OpenGraph metadata, canonical URL, and JSON-LD. Paid via x402 ($0.004 USDC on Base).",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "Public HTTP/HTTPS URL to read" } },
      required: ["url"],
    },
  },
  {
    name: "merchant_trust",
    path: "/v1/merchant-trust",
    priceUsd: "0.015",
    description:
      "Audit merchant/domain trust via RDAP age, TLS/HTTPS redirect probe, DoH SPF/DMARC/MX, and phishing heuristics. Paid via x402 ($0.015 USDC on Base).",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "Domain or URL to audit" } },
      required: ["url"],
    },
  },
  {
    name: "agent_ready",
    path: "/v1/agent-ready",
    priceUsd: "0.010",
    description:
      "Audit a website for AI-agent readiness: /llms.txt presence, AI bot robots.txt directives, SSR JSON-LD, and pricing extractability. Paid via x402 ($0.010 USDC on Base).",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "Origin URL to audit" } },
      required: ["url"],
    },
  },
  {
    name: "package_preflight",
    path: "/v1/package-preflight",
    priceUsd: "0.005",
    description:
      "Supply-chain security check for an npm or PyPI package via OSV advisories, age, install-script hooks, and typosquat heuristics. Paid via x402 ($0.005 USDC on Base).",
    inputSchema: {
      type: "object",
      properties: {
        ecosystem: { type: "string", enum: ["npm", "pypi"] },
        name: { type: "string" },
        version: { type: "string" },
      },
      required: ["ecosystem", "name"],
    },
  },
  {
    name: "package_preflight_batch",
    path: "/v1/package-preflight/batch",
    priceUsd: "0.015",
    description:
      "Batch supply-chain check for up to 10 npm/PyPI packages via OSV advisories, age, install hooks, and typosquat heuristics. Paid via x402 ($0.015 USDC on Base).",
    inputSchema: {
      type: "object",
      properties: {
        packages: {
          type: "array",
          maxItems: 10,
          items: {
            type: "object",
            properties: {
              ecosystem: { type: "string", enum: ["npm", "pypi"] },
              name: { type: "string" },
              version: { type: "string" },
            },
            required: ["ecosystem", "name"],
          },
        },
      },
      required: ["packages"],
    },
  },
  {
    name: "text_guard",
    path: "/v1/text-guard",
    priceUsd: "0.003",
    description:
      "Fast deterministic scan (<=64 KB) for prompt-injection phrases, invisible/bidi Unicode, base64 payloads, and leaked API secrets. Paid via x402 ($0.003 USDC on Base).",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", description: "Untrusted text (<=64 KB) to scan" } },
      required: ["text"],
    },
  },
];

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export async function handleMcpRequest(
  c: Context,
  baseUrl: string,
  network: Network,
  payTo: string
) {
  const body = await c.req.json<JsonRpcRequest>().catch(() => null);
  if (!body || body.jsonrpc !== "2.0" || !body.method) {
    return c.json(
      {
        jsonrpc: "2.0",
        id: body?.id ?? null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      },
      400
    );
  }

  const id = body.id ?? null;

  if (body.method === "initialize") {
    return c.json({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: {
          name: "edge-agent-intel-x402",
          version: "1.0.0",
        },
      },
    });
  }

  if (body.method === "notifications/initialized") {
    return c.body(null, 202);
  }

  if (body.method === "tools/list") {
    return c.json({
      jsonrpc: "2.0",
      id,
      result: {
        tools: MCP_TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: {
            readOnlyHint: true,
            openWorldHint: true,
            x402: {
              endpoint: `${baseUrl}${t.path}`,
              method: "POST",
              priceUsd: t.priceUsd,
              network,
              currency: "USDC",
            },
          },
        })),
      },
    });
  }

  if (body.method === "tools/call") {
    const params = body.params as { name?: string } | undefined;
    const tool = MCP_TOOLS.find((t) => t.name === params?.name);
    if (!tool) {
      return c.json({
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Unknown tool: ${params?.name ?? ""}` },
      });
    }

    return c.json({
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: 402,
              error: "x402 Payment Required",
              message: `Invoke POST ${baseUrl}${tool.path} using an x402-enabled HTTP client ($${tool.priceUsd} USDC on ${network}).`,
              endpoint: `${baseUrl}${tool.path}`,
              method: "POST",
              priceUsd: tool.priceUsd,
              network,
              payTo,
            }),
          },
        ],
      },
    });
  }

  return c.json({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${body.method}` },
  });
}
