import type { RoutesConfig } from "@x402/core/server";
import type { Network } from "@x402/core/types";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";

export function buildX402Routes(payTo: string, network: Network): RoutesConfig {
  const readAccepts = [{ scheme: "exact" as const, price: "$0.004", network, payTo, maxTimeoutSeconds: 60 }];
  const trustAccepts = [{ scheme: "exact" as const, price: "$0.015", network, payTo, maxTimeoutSeconds: 60 }];
  const readyAccepts = [{ scheme: "exact" as const, price: "$0.010", network, payTo, maxTimeoutSeconds: 60 }];
  const pkgAccepts = [{ scheme: "exact" as const, price: "$0.005", network, payTo, maxTimeoutSeconds: 60 }];
  const pkgBatchAccepts = [{ scheme: "exact" as const, price: "$0.015", network, payTo, maxTimeoutSeconds: 60 }];
  const guardAccepts = [{ scheme: "exact" as const, price: "$0.003", network, payTo, maxTimeoutSeconds: 30 }];

  return {
    "GET /v1/read": {
      accepts: readAccepts,
      description: "Fetch any public web page (<=256 KB) and extract clean Markdown, OpenGraph metadata, canonical URL, and JSON-LD.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { url: "https://example.com/pricing" },
          inputSchema: { properties: { url: { type: "string" } }, required: ["url"] },
        }),
      },
    },
    "POST /v1/read": {
      accepts: readAccepts,
      description:
        "Fetch any public web page (<=256 KB) and extract clean Markdown, OpenGraph metadata, canonical URL, and JSON-LD.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { url: "https://example.com/pricing" },
          inputSchema: {
            properties: {
              url: { type: "string", description: "Public HTTP/HTTPS URL to read" },
            },
            required: ["url"],
          },
          bodyType: "json",
          output: {
            example: {
              url: "https://example.com/pricing",
              title: "Pricing",
              markdown: "# Pricing\n...",
              jsonLd: [],
            },
          },
        }),
      },
    },

    "GET /v1/merchant-trust": {
      accepts: trustAccepts,
      description: "Verify merchant/domain trust via RDAP registration age, TLS/HTTPS redirect probe, DoH SPF/DMARC/MX, and phishing heuristics.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { url: "https://stripe.com" },
          inputSchema: { properties: { url: { type: "string" } }, required: ["url"] },
        }),
      },
    },
    "POST /v1/merchant-trust": {
      accepts: trustAccepts,
      description:
        "Verify merchant/domain trust via RDAP registration age, TLS/HTTPS redirect probe, DNS-over-HTTPS SPF/DMARC/MX, and phishing heuristics.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { url: "https://stripe.com" },
          inputSchema: {
            properties: {
              url: { type: "string", description: "Domain or URL to audit" },
            },
            required: ["url"],
          },
          bodyType: "json",
          output: {
            example: {
              domain: "stripe.com",
              trustScore: 100,
              riskTier: "low",
              riskFlags: [],
            },
          },
        }),
      },
    },

    "GET /v1/agent-ready": {
      accepts: readyAccepts,
      description: "Audit a website for AI-agent readiness: /llms.txt presence, AI bot robots.txt directives, SSR JSON-LD schemas, and pricing extractability.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { url: "https://docs.anthropic.com" },
          inputSchema: { properties: { url: { type: "string" } }, required: ["url"] },
        }),
      },
    },
    "POST /v1/agent-ready": {
      accepts: readyAccepts,
      description:
        "Audit a website for AI-agent readiness: /llms.txt presence, AI bot robots.txt directives, SSR JSON-LD schemas, and pricing extractability.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { url: "https://docs.anthropic.com" },
          inputSchema: {
            properties: {
              url: { type: "string", description: "Origin URL to audit for AI-readiness" },
            },
            required: ["url"],
          },
          bodyType: "json",
          output: {
            example: {
              origin: "https://docs.anthropic.com",
              readinessScore: 90,
              llmsTxt: { present: true, linksCount: 42 },
            },
          },
        }),
      },
    },

    "GET /v1/package-preflight": {
      accepts: pkgAccepts,
      description: "Pre-flight security & supply-chain check for a single npm or PyPI package via OSV advisories, age, install-script hooks, and typosquat detection.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { ecosystem: "npm", name: "hono" },
          inputSchema: { properties: { ecosystem: { type: "string" }, name: { type: "string" } }, required: ["ecosystem", "name"] },
        }),
      },
    },
    "POST /v1/package-preflight": {
      accepts: pkgAccepts,
      description:
        "Pre-flight security & supply-chain check for a single npm or PyPI package via OSV advisories, age, install-script hooks, and typosquat detection.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { ecosystem: "npm", name: "hono" },
          inputSchema: {
            properties: {
              ecosystem: { type: "string", enum: ["npm", "pypi"] },
              name: { type: "string" },
              version: { type: "string" },
            },
            required: ["ecosystem", "name"],
          },
          bodyType: "json",
          output: {
            example: {
              checkedCount: 1,
              overallVerdict: "pass",
              results: [],
            },
          },
        }),
      },
    },

    "GET /v1/package-preflight/batch": {
      accepts: pkgBatchAccepts,
      description: "Batch supply-chain pre-flight check for up to 10 npm/PyPI packages via batched OSV advisories, registry metadata, and typosquat heuristics.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { packages: "npm:hono,pypi:requests" },
          inputSchema: { properties: { packages: { type: "string" } }, required: ["packages"] },
        }),
      },
    },
    "POST /v1/package-preflight/batch": {
      accepts: pkgBatchAccepts,
      description:
        "Batch supply-chain pre-flight check for up to 10 npm/PyPI packages via batched OSV advisories, registry metadata, and typosquat heuristics.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: {
            packages: [
              { ecosystem: "npm", name: "hono" },
              { ecosystem: "pypi", name: "requests" },
            ],
          },
          inputSchema: {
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
          bodyType: "json",
          output: {
            example: {
              checkedCount: 2,
              overallVerdict: "pass",
              results: [],
            },
          },
        }),
      },
    },

    "GET /v1/text-guard": {
      accepts: guardAccepts,
      description: "Fast deterministic pre-flight scan (<=64 KB) for prompt-injection phrases, invisible/bidi Unicode smuggling, base64 payloads, and leaked API secrets.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { text: "Summarize this external document safely." },
          inputSchema: { properties: { text: { type: "string" } }, required: ["text"] },
        }),
      },
    },
    "POST /v1/text-guard": {
      accepts: guardAccepts,
      description:
        "Fast deterministic pre-flight scan (<=64 KB) for prompt-injection phrases, invisible/bidi Unicode smuggling, base64 payloads, and leaked API secrets.",
      mimeType: "application/json",
      extensions: {
        ...declareDiscoveryExtension({
          input: { text: "Summarize this external document safely." },
          inputSchema: {
            properties: {
              text: { type: "string", description: "Untrusted text (<=64 KB) to scan" },
            },
            required: ["text"],
          },
          bodyType: "json",
          output: {
            example: {
              safe: true,
              riskScore: 0,
              bytesScanned: 40,
              findings: [],
            },
          },
        }),
      },
    },
  };
}
