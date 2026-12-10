import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import type { Network } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { paymentMiddleware } from "@x402/hono";
import { Hono } from "hono";
import { UpstreamHttpError } from "./lib/http.js";
import { handleMcpRequest } from "./routes/mcp.js";
import { buildX402Routes } from "./routes/x402Routes.js";
import { checkPackagePreflight, guardText, type PackageQueryInput } from "./services/agentSafe.js";
import { checkAgentReadiness, checkMerchantTrust, readWebPage } from "./services/webIntel.js";
import type { AppOptions, WorkerEnv } from "./types.js";

const DEFAULT_FACILITATOR_URL = "https://x402.org/facilitator";
const DEFAULT_NETWORK: Network = "eip155:8453";
const FALLBACK_PLACEHOLDER_PAY_TO = "0x0000000000000000000000000000000000000000";

export function createApp(env: WorkerEnv = {}, options: AppOptions = {}) {
  const app = new Hono();
  const fetcher = options.fetcher ?? fetch;
  const network = (options.network ?? env.X402_NETWORK ?? DEFAULT_NETWORK) as Network;
  const payTo = options.payTo ?? env.X402_PAY_TO ?? "";
  const facilitatorUrl = env.X402_FACILITATOR_URL || DEFAULT_FACILITATOR_URL;
  const isPayToConfigured = /^0x[0-9a-fA-F]{40}$/.test(payTo) && payTo !== FALLBACK_PLACEHOLDER_PAY_TO;

  const endpointsCatalog = [
    { method: "POST", path: "/v1/read", priceUsd: "0.004", description: "Web-to-Markdown + OG + JSON-LD (<=256 KB)" },
    { method: "POST", path: "/v1/merchant-trust", priceUsd: "0.015", description: "RDAP age + DoH SPF/DMARC + phishing check" },
    { method: "POST", path: "/v1/agent-ready", priceUsd: "0.010", description: "llms.txt + AI-bot robots.txt + JSON-LD audit" },
    { method: "POST", path: "/v1/package-preflight", priceUsd: "0.005", description: "Single npm/PyPI OSV + typosquat + install-hook audit" },
    { method: "POST", path: "/v1/package-preflight/batch", priceUsd: "0.015", description: "Batch (<=10) npm/PyPI supply-chain preflight" },
    { method: "POST", path: "/v1/text-guard", priceUsd: "0.003", description: "Prompt-injection + hidden Unicode + secret-leak scan (<=64 KB)" },
  ];

  // Free health & discovery endpoints
  app.get("/", (c) =>
    c.json({
      service: "Edge Agent Web-Intel & AgentSafe Pre-Flight API",
      protocol: "x402",
      network,
      payToConfigured: isPayToConfigured,
      endpoints: endpointsCatalog,
      discovery: {
        x402: "/.well-known/x402.json",
        openapi: "/openapi.json",
        mcp: "/mcp",
        llmsTxt: "/llms.txt",
        health: "/health",
      },
    })
  );

  app.get("/llms.txt", (c) => {
    const base = env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
    const lines = [
      "# Edge Agent Web-Intel & AgentSafe Pre-Flight (x402 + MCP)",
      "",
      `> Zero-KYC pay-per-call HTTP 402 (USDC on Base ${network}) & MCP discovery server on Cloudflare Workers.`,
      "",
      "## Discovery",
      `- x402 Manifest: ${base}/.well-known/x402.json`,
      `- OpenAPI 3.1: ${base}/openapi.json`,
      `- MCP Streamable HTTP: ${base}/mcp`,
      `- Health: ${base}/health`,
      "",
      "## Paid Endpoints (GET & POST)",
      ...endpointsCatalog.map((ep) => `- ${ep.method} ${base}${ep.path} ($${ep.priceUsd} USDC): ${ep.description}`),
      "",
      "## Payment Protocol",
      `- Network: ${network} (USDC 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913)`,
      `- PayTo: ${payTo}`,
      `- Facilitator: ${facilitatorUrl}`,
      "",
    ];
    return c.text(lines.join("\n"));
  });

  app.post("/mcp", (c) => {
    const base = env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
    return handleMcpRequest(c, base, network, payTo);
  });

  app.get("/health", (c) =>
    c.json({
      ok: true,
      network,
      payToConfigured: isPayToConfigured,
      llmBurnUsd: 0,
      timestamp: new Date().toISOString(),
    })
  );

  app.get("/.well-known/x402.json", (c) => {
    const base = env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
    return c.json({
      version: 2,
      network,
      currency: "USDC",
      payToConfigured: isPayToConfigured,
      mcpEndpoint: `${base}/mcp`,
      resources: endpointsCatalog.map((ep) => ({
        url: `${base}${ep.path}`,
        method: ep.method,
        price: `$${ep.priceUsd}`,
        description: ep.description,
      })),
    });
  });

  app.get("/openapi.json", (c) => {
    const base = env.PUBLIC_BASE_URL || new URL(c.req.url).origin;
    return c.json({
      openapi: "3.1.0",
      info: {
        title: "Edge Agent Web-Intel & AgentSafe Pre-Flight x402 API",
        version: "1.0.0",
        description: "Deterministic edge intelligence & pre-flight safety APIs gated via HTTP 402 (USDC on Base).",
      },
      servers: [{ url: base }],
      paths: Object.fromEntries(
        endpointsCatalog.map((ep) => [
          ep.path,
          {
            post: {
              summary: ep.description,
              "x-x402-price-usd": ep.priceUsd,
              "x-x402-network": network,
              responses: {
                "200": { description: "Verified x402 response payload" },
                "402": { description: "Payment Required (x402 challenge)" },
              },
            },
          },
        ])
      ),
    });
  });

  // Fail closed if payTo isn't configured in production when hitting /v1/*
  app.use("/v1/*", async (c, next) => {
    if (!payTo) {
      return c.json(
        {
          error: "X402_PAY_TO receiver wallet address is not configured.",
          actionRequired: "Set X402_PAY_TO to a valid EVM address via wrangler secret put X402_PAY_TO.",
        },
        503
      );
    }
    return next();
  });

  const facilitator =
    options.facilitatorClient ?? new HTTPFacilitatorClient({ url: facilitatorUrl });
  const resourceServer = new x402ResourceServer(facilitator)
    .register(network, new ExactEvmScheme())
    .registerExtension(bazaarResourceServerExtension);

  const routes = buildX402Routes(payTo || FALLBACK_PLACEHOLDER_PAY_TO, network);
  app.use(
    "/v1/*",
    paymentMiddleware(
      routes,
      resourceServer,
      undefined,
      undefined,
      options.syncFacilitatorOnStart ?? true
    )
  );

  async function readParams<T extends Record<string, unknown>>(c: { req: { method: string; query: () => Record<string, string>; json: <J>() => Promise<J> } }): Promise<Partial<T>> {
    if (c.req.method === "GET") {
      return c.req.query() as unknown as Partial<T>;
    }
    return (await c.req.json<Partial<T>>().catch(() => null)) ?? {};
  }

  // Paid routes (GET + POST; if a handler returns >= 400, @x402/hono cancels settlement automatically)
  app.on(["GET", "POST"], "/v1/read", async (c) => {
    const body = await readParams<{ url?: string }>(c);
    if (!body.url) return c.json({ error: "Missing required field: url" }, 400);
    return c.json(await readWebPage(body.url, fetcher));
  });

  app.on(["GET", "POST"], "/v1/merchant-trust", async (c) => {
    const body = await readParams<{ url?: string }>(c);
    if (!body.url) return c.json({ error: "Missing required field: url" }, 400);
    return c.json(await checkMerchantTrust(body.url, fetcher));
  });

  app.on(["GET", "POST"], "/v1/agent-ready", async (c) => {
    const body = await readParams<{ url?: string }>(c);
    if (!body.url) return c.json({ error: "Missing required field: url" }, 400);
    return c.json(await checkAgentReadiness(body.url, fetcher));
  });

  app.on(["GET", "POST"], "/v1/package-preflight", async (c) => {
    const body = await readParams<Partial<PackageQueryInput>>(c);
    if (!body.ecosystem || !body.name) {
      return c.json({ error: "Missing required fields: ecosystem (npm|pypi), name" }, 400);
    }
    return c.json(
      await checkPackagePreflight(
        [{ ecosystem: body.ecosystem, name: body.name, version: body.version }],
        fetcher
      )
    );
  });

  app.on(["GET", "POST"], "/v1/package-preflight/batch", async (c) => {
    let packages: PackageQueryInput[] | undefined;
    if (c.req.method === "GET") {
      const raw = c.req.query("packages");
      if (raw) {
        packages = raw
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
          .map((item) => {
            const [eco, ...rest] = item.split(":");
            return { ecosystem: eco as PackageQueryInput["ecosystem"], name: rest.join(":") };
          });
      }
    } else {
      const body = await c.req.json<{ packages?: PackageQueryInput[] }>().catch(() => null);
      packages = body?.packages;
    }
    if (!packages) {
      return c.json({ error: "Missing required field: packages" }, 400);
    }
    return c.json(await checkPackagePreflight(packages, fetcher));
  });

  app.on(["GET", "POST"], "/v1/text-guard", async (c) => {
    const body = await readParams<{ text?: string }>(c);
    if (typeof body.text !== "string") {
      return c.json({ error: "Missing required field: text" }, 400);
    }
    return c.json(guardText(body.text));
  });

  app.onError((err, c) => {
    if (err instanceof UpstreamHttpError) {
      return c.json({ error: err.message }, err.status as 400 | 413 | 422 | 502);
    }
    console.error("Unhandled edge-x402-api error:", err);
    return c.json({ error: "Internal processing error. Payment not settled." }, 500);
  });

  return app;
}
