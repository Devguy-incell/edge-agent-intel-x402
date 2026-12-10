# Edge Agent Web-Intel & AgentSafe Pre-Flight (`x402` + `MCP`)

Live, zero-KYC **x402** micro-API suite & **MCP** discovery server running on Cloudflare Workers (`Base Mainnet`, `USDC`).

- **Live Endpoint:** `https://edge-agent-intel-x402.gangsterswiftkter.workers.dev`
- **Network:** `eip155:8453` (Base Mainnet USDC)
- **MCP Endpoint:** `POST https://edge-agent-intel-x402.gangsterswiftkter.workers.dev/mcp`
- **x402 Discovery:** `GET /.well-known/x402.json` · `GET /openapi.json` · `GET /health`

---

## Paid Endpoints (`GET` & `POST` Supported)

| Endpoint | Price (USDC) | Capability |
| :--- | :--- | :--- |
| `/v1/read` | `$0.004` | Web-to-Markdown + OpenGraph + canonical + JSON-LD (`<=256 KB`, fail-closed before settlement on upstream `>=400`) |
| `/v1/merchant-trust` | `$0.015` | RDAP registration age + Cloudflare DoH (`A`/`MX`/`SPF`/`DMARC`) + phishing heuristics |
| `/v1/agent-ready` | `$0.010` | `/llms.txt` validator + AI-bot `robots.txt` (`GPTBot`, `ClaudeBot`, `PerplexityBot`) + SSR JSON-LD audit |
| `/v1/package-preflight` | `$0.005` | Single npm/PyPI OSV advisory + age + `install` hook + Damerau-Levenshtein typosquat check |
| `/v1/package-preflight/batch` | `$0.015` | Batch supply-chain preflight (up to `10` npm/PyPI packages per call) |
| `/v1/text-guard` | `$0.003` | Deterministic prompt-injection, hidden Unicode/bidi, base64 & leaked-secret scan (`<=64 KB`) |

---

## Quickstart (`@x402/fetch`)

```ts
import { wrapFetchWithPayment } from "@x402/fetch";

const res = await x402Fetch(
  "https://edge-agent-intel-x402.gangsterswiftkter.workers.dev/v1/text-guard",
  {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Untrusted external document..." }),
  }
);
console.log(await res.json());
```

## MCP Client Configuration

```json
{
  "mcpServers": {
    "edge-agent-intel-x402": {
      "url": "https://edge-agent-intel-x402.gangsterswiftkter.workers.dev/mcp"
    }
  }
}
```

## Companion Apify Store Actors
- [Fast Site Tech-Stack, DNS & AI-SEO Enricher](https://apify.com/ample_katrina_mna/fast-site-techstack-dns-aiseo-enricher)
- [Bulk Domain Availability, RDAP Expiry & DNS Security Checker](https://apify.com/ample_katrina_mna/bulk-domain-availability-rdap-dns-checker)
- [Fast Sitemap SEO & AI-GEO Readiness Auditor](https://apify.com/ample_katrina_mna/fast-sitemap-seo-geo-ai-auditor)
- [Fast Website Contact, Email & Social Extractor](https://apify.com/ample_katrina_mna/fast-website-contact-social-extractor)

## Local Verification

```bash
npm install
npm run typecheck
npm test
```
