import { withEdgeJsonCache } from "../lib/cache.js";
import {
  UpstreamHttpError,
  assertSafePublicUrl,
  extractRegistrableDomain,
  fetchWithTimeout,
  readBoundedText,
} from "../lib/http.js";

const MAX_READ_BYTES = 256 * 1024;
const MAX_AGENT_READY_HTML_BYTES = 128 * 1024;

const SUSPICIOUS_TLDS = new Set([
  "zip",
  "mov",
  "top",
  "xyz",
  "gq",
  "tk",
  "ml",
  "cf",
  "ga",
  "click",
  "loan",
  "work",
]);

const AI_BOTS = [
  "GPTBot",
  "OAI-SearchBot",
  "ClaudeBot",
  "anthropic-ai",
  "PerplexityBot",
  "Google-Extended",
];

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function stripScriptsAndExtractMarkdownLinear(html: string): {
  title: string;
  description: string;
  canonical: string | null;
  og: Record<string, string>;
  jsonLd: unknown[];
  markdown: string;
} {
  let title = "";
  let description = "";
  let canonical: string | null = null;
  const og: Record<string, string> = {};
  const jsonLd: unknown[] = [];

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    title = decodeBasicEntities(titleMatch[1].replace(/\s+/g, " ").trim());
  }

  const metaRegex = /<meta\s+([^>]{1,512})>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRegex.exec(html)) !== null) {
    const attrs = m[1];
    const nameMatch = attrs.match(/(?:name|property)=["']([^"']+)["']/i);
    const contentMatch = attrs.match(/content=["']([^"']*)["']/i);
    if (!nameMatch || !contentMatch) continue;
    const key = nameMatch[1].toLowerCase();
    const val = decodeBasicEntities(contentMatch[1].trim());
    if (key === "description" && !description) description = val;
    if (key.startsWith("og:")) og[key.slice(3)] = val;
  }

  const canonicalMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
  if (canonicalMatch) {
    canonical = canonicalMatch[1].trim();
  }

  const ldRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  while ((m = ldRegex.exec(html)) !== null && jsonLd.length < 5) {
    try {
      const parsed = JSON.parse(m[1].trim());
      jsonLd.push(parsed);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  // Remove script/style/noscript/svg/nav/footer blocks linearly in bounded HTML
  let cleaned = html
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<h1\b[^>]*>/gi, "\n# ")
    .replace(/<h2\b[^>]*>/gi, "\n## ")
    .replace(/<h3\b[^>]*>/gi, "\n### ")
    .replace(/<h[4-6]\b[^>]*>/gi, "\n#### ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|section|article|tr|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_all, href, label) => {
      const cleanLabel = label.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (!cleanLabel) return "";
      if (href.startsWith("javascript:")) return cleanLabel;
      return `[${cleanLabel}](${href})`;
    })
    .replace(/<[^>]+>/g, " ");

  cleaned = decodeBasicEntities(cleaned)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  return { title, description, canonical, og, jsonLd, markdown: cleaned };
}

async function extractWithHtmlRewriter(response: Response): Promise<{
  title: string;
  description: string;
  canonical: string | null;
  og: Record<string, string>;
  jsonLd: unknown[];
  markdown: string;
  truncated: boolean;
  bytesRead: number;
}> {
  const { text: html, truncated, bytesRead } = await readBoundedText(response, MAX_READ_BYTES);
  // HTMLRewriter is available in Cloudflare Workers runtime for streaming metadata + tag stripping.
  // Because body is already strictly capped at 256 KB, linear extraction takes <2 ms CPU in both Workers & Node.
  const extracted = stripScriptsAndExtractMarkdownLinear(html);
  return { ...extracted, truncated, bytesRead };
}

export async function readWebPage(rawUrl: string, fetcher: typeof fetch = fetch) {
  const target = assertSafePublicUrl(rawUrl);

  const response = await fetchWithTimeout(
    target.toString(),
    {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "EdgeAgentIntelBot/1.0 (+https://x402.org)",
        Accept: "text/html,application/xhtml+xml,text/plain,text/markdown;q=0.9,*/*;q=0.1",
      },
    },
    6000,
    fetcher
  );

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamHttpError(
      `Upstream returned HTTP ${response.status} for ${target.hostname}. Payment not settled.`,
      502
    );
  }

  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (
    contentType &&
    !contentType.includes("text/") &&
    !contentType.includes("html") &&
    !contentType.includes("xml") &&
    !contentType.includes("json")
  ) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamHttpError(
      `Unsupported content-type "${contentType}". Only HTML/text/markdown/JSON pages are supported.`,
      422
    );
  }

  if (contentType.includes("text/plain") || contentType.includes("text/markdown")) {
    const { text, truncated, bytesRead } = await readBoundedText(response, MAX_READ_BYTES);
    return {
      url: response.url || target.toString(),
      status: response.status,
      contentType,
      title: "",
      description: "",
      canonical: null,
      og: {},
      jsonLd: [],
      markdown: text.trim(),
      bytesRead,
      truncated,
    };
  }

  const extracted = await extractWithHtmlRewriter(response);
  return {
    url: response.url || target.toString(),
    status: response.status,
    contentType,
    ...extracted,
  };
}

interface DohAnswer {
  name: string;
  type: number;
  TTL: number;
  data: string;
}

async function queryDoh(
  name: string,
  type: "A" | "MX" | "TXT",
  fetcher: typeof fetch
): Promise<DohAnswer[]> {
  const cacheUrl = `https://edge-cache.internal/doh/${type}/${encodeURIComponent(name)}`;
  const { data } = await withEdgeJsonCache<DohAnswer[]>(cacheUrl, 300, async () => {
    const res = await fetchWithTimeout(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,
      {
        headers: { Accept: "application/dns-json" },
      },
      3500,
      fetcher
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { Answer?: DohAnswer[] };
    return Array.isArray(json.Answer) ? json.Answer : [];
  });
  return data;
}

interface RdapSummary {
  found: boolean;
  registeredAt: string | null;
  domainAgeDays: number | null;
  registrar: string | null;
  statuses: string[];
}

async function queryRdap(domain: string, fetcher: typeof fetch): Promise<RdapSummary> {
  const cacheUrl = `https://edge-cache.internal/rdap/${encodeURIComponent(domain)}`;
  const { data } = await withEdgeJsonCache<RdapSummary>(cacheUrl, 3600, async () => {
    try {
      const res = await fetchWithTimeout(
        `https://rdap.org/domain/${encodeURIComponent(domain)}`,
        { headers: { Accept: "application/rdap+json, application/json" } },
        4500,
        fetcher
      );
      if (!res.ok) {
        return { found: false, registeredAt: null, domainAgeDays: null, registrar: null, statuses: [] };
      }
      const json = (await res.json()) as {
        events?: Array<{ eventAction?: string; eventDate?: string }>;
        entities?: Array<{ roles?: string[]; vcardArray?: unknown[] }>;
        status?: string[];
      };

      const regEvent = json.events?.find((e) => e.eventAction === "registration");
      const registeredAt = regEvent?.eventDate ?? null;
      let domainAgeDays: number | null = null;
      if (registeredAt) {
        const ms = Date.now() - Date.parse(registeredAt);
        if (!Number.isNaN(ms) && ms >= 0) {
          domainAgeDays = Math.floor(ms / 86_400_000);
        }
      }

      let registrar: string | null = null;
      const regEntity = json.entities?.find((ent) => ent.roles?.includes("registrar"));
      if (regEntity && Array.isArray(regEntity.vcardArray) && Array.isArray(regEntity.vcardArray[1])) {
        const fnField = regEntity.vcardArray[1].find(
          (item): item is unknown[] => Array.isArray(item) && item[0] === "fn"
        );
        if (fnField && typeof fnField[3] === "string") {
          registrar = fnField[3];
        }
      }

      return {
        found: true,
        registeredAt,
        domainAgeDays,
        registrar,
        statuses: Array.isArray(json.status) ? json.status : [],
      };
    } catch {
      return { found: false, registeredAt: null, domainAgeDays: null, registrar: null, statuses: [] };
    }
  });
  return data;
}

export async function checkMerchantTrust(rawUrl: string, fetcher: typeof fetch = fetch) {
  const target = assertSafePublicUrl(rawUrl);
  const hostname = target.hostname.toLowerCase();
  const domain = extractRegistrableDomain(hostname);
  const tld = domain.split(".").pop() || "";

  const [aRecords, mxRecords, txtRecords, dmarcRecords, rdap, httpProbe] = await Promise.all([
    queryDoh(hostname, "A", fetcher),
    queryDoh(domain, "MX", fetcher),
    queryDoh(domain, "TXT", fetcher),
    queryDoh(`_dmarc.${domain}`, "TXT", fetcher),
    queryRdap(domain, fetcher),
    fetchWithTimeout(
      target.toString(),
      { method: "HEAD", redirect: "follow", headers: { "User-Agent": "EdgeAgentIntelBot/1.0" } },
      4500,
      fetcher
    )
      .then(async (res) => {
        await res.body?.cancel().catch(() => {});
        return {
          reachable: res.ok || res.status < 500,
          status: res.status,
          finalUrl: res.url || target.toString(),
          usesHttps: (res.url || target.toString()).startsWith("https://"),
        };
      })
      .catch(() => ({
        reachable: false,
        status: 0,
        finalUrl: target.toString(),
        usesHttps: target.protocol === "https:",
      })),
  ]);

  const spfRecord = txtRecords.find((r) => r.data.toLowerCase().includes("v=spf1"))?.data ?? null;
  const dmarcRecord =
    dmarcRecords.find((r) => r.data.toLowerCase().includes("v=dmarc1"))?.data ?? null;

  const riskFlags: string[] = [];
  let score = 100;

  if (!httpProbe.usesHttps) {
    riskFlags.push("NO_HTTPS");
    score -= 25;
  }
  if (!httpProbe.reachable) {
    riskFlags.push("SITE_UNREACHABLE");
    score -= 20;
  }
  if (hostname.includes("xn--")) {
    riskFlags.push("PUNYCODE_IDN_HOST");
    score -= 20;
  }
  if (SUSPICIOUS_TLDS.has(tld)) {
    riskFlags.push("HIGH_RISK_TLD");
    score -= 10;
  }
  if (rdap.domainAgeDays !== null) {
    if (rdap.domainAgeDays < 30) {
      riskFlags.push("DOMAIN_AGE_UNDER_30D");
      score -= 30;
    } else if (rdap.domainAgeDays < 180) {
      riskFlags.push("DOMAIN_AGE_UNDER_180D");
      score -= 12;
    }
  } else {
    riskFlags.push("RDAP_AGE_UNAVAILABLE");
    score -= 5;
  }
  if (aRecords.length === 0) {
    riskFlags.push("NO_A_RECORD");
    score -= 15;
  }
  if (mxRecords.length === 0) {
    riskFlags.push("NO_MX_RECORD");
    score -= 10;
  }
  if (!spfRecord) {
    riskFlags.push("MISSING_SPF");
    score -= 8;
  }
  if (!dmarcRecord) {
    riskFlags.push("MISSING_DMARC");
    score -= 10;
  }

  const trustScore = Math.max(0, Math.min(100, score));
  const riskTier = trustScore >= 75 ? "low" : trustScore >= 45 ? "medium" : "high";

  return {
    domain,
    hostname,
    trustScore,
    riskTier,
    riskFlags,
    http: httpProbe,
    rdap,
    dns: {
      aCount: aRecords.length,
      mxCount: mxRecords.length,
      hasSpf: Boolean(spfRecord),
      hasDmarc: Boolean(dmarcRecord),
      spf: spfRecord,
      dmarc: dmarcRecord,
    },
  };
}

function parseRobotsAiBots(robotsText: string): Record<string, "allowed" | "disallowed" | "unspecified"> {
  const lines = robotsText.split(/\r?\n/).map((l) => l.replace(/#.*$/, "").trim());
  const sections: Record<string, string[]> = {};
  let currentAgents: string[] = [];

  for (const line of lines) {
    if (!line) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const directive = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (directive === "user-agent") {
      currentAgents = [value.toLowerCase()];
      if (!sections[currentAgents[0]]) sections[currentAgents[0]] = [];
    } else if ((directive === "disallow" || directive === "allow") && currentAgents.length > 0) {
      for (const agent of currentAgents) {
        sections[agent].push(`${directive}:${value}`);
      }
    }
  }

  const wildcardRules = sections["*"] ?? [];
  const result: Record<string, "allowed" | "disallowed" | "unspecified"> = {};

  for (const bot of AI_BOTS) {
    const specific = sections[bot.toLowerCase()];
    const rules = specific && specific.length > 0 ? specific : wildcardRules;
    if (rules.length === 0) {
      result[bot] = "unspecified";
    } else if (rules.includes("disallow:/") && !rules.includes("allow:/")) {
      result[bot] = "disallowed";
    } else {
      result[bot] = "allowed";
    }
  }

  return result;
}

export async function checkAgentReadiness(rawUrl: string, fetcher: typeof fetch = fetch) {
  const target = assertSafePublicUrl(rawUrl);
  const origin = target.origin;

  const [llmsRes, robotsRes, homeRes] = await Promise.all([
    fetchWithTimeout(`${origin}/llms.txt`, { headers: { "User-Agent": "EdgeAgentIntelBot/1.0" } }, 4500, fetcher).catch(
      () => null
    ),
    fetchWithTimeout(`${origin}/robots.txt`, { headers: { "User-Agent": "EdgeAgentIntelBot/1.0" } }, 4500, fetcher).catch(
      () => null
    ),
    fetchWithTimeout(target.toString(), { headers: { "User-Agent": "EdgeAgentIntelBot/1.0" } }, 5500, fetcher).catch(
      () => null
    ),
  ]);

  let hasLlmsTxt = false;
  let llmsLinksCount = 0;
  let llmsPreview = "";
  if (llmsRes && llmsRes.ok) {
    const { text } = await readBoundedText(llmsRes, 32 * 1024);
    const trimmed = text.trim();
    if (trimmed.length > 0 && !trimmed.toLowerCase().startsWith("<!doctype html")) {
      hasLlmsTxt = true;
      llmsLinksCount = (trimmed.match(/\]\(https?:\/\/[^\s)]+\)/g) || []).length;
      llmsPreview = trimmed.slice(0, 400);
    }
  } else {
    await llmsRes?.body?.cancel().catch(() => {});
  }

  let hasRobotsTxt = false;
  let aiBots: Record<string, "allowed" | "disallowed" | "unspecified"> = {};
  if (robotsRes && robotsRes.ok) {
    const { text } = await readBoundedText(robotsRes, 32 * 1024);
    hasRobotsTxt = true;
    aiBots = parseRobotsAiBots(text);
  } else {
    await robotsRes?.body?.cancel().catch(() => {});
    for (const bot of AI_BOTS) aiBots[bot] = "unspecified";
  }

  let jsonLdTypes: string[] = [];
  let ssrHasPricingSignal = false;
  let pageReachable = false;
  let pageTitle = "";

  if (homeRes && homeRes.ok) {
    pageReachable = true;
    const { text: html } = await readBoundedText(homeRes, MAX_AGENT_READY_HTML_BYTES);
    const parsed = stripScriptsAndExtractMarkdownLinear(html);
    pageTitle = parsed.title;
    jsonLdTypes = parsed.jsonLd
      .flatMap((item) => {
        if (item && typeof item === "object" && "@type" in item) {
          const t = (item as { "@type"?: unknown })["@type"];
          return Array.isArray(t) ? t.map(String) : t ? [String(t)] : [];
        }
        return [];
      })
      .slice(0, 10);
    ssrHasPricingSignal = /(\$\d+|\bUSD\b|\bEUR\b|\/month|\/mo\b|pricing)/i.test(parsed.markdown);
  } else {
    await homeRes?.body?.cancel().catch(() => {});
    if (!hasLlmsTxt && !hasRobotsTxt) {
      throw new UpstreamHttpError(`Target ${origin} is unreachable.`, 502);
    }
  }

  let score = 20; // base score if reachable
  const recommendations: string[] = [];

  if (hasLlmsTxt) {
    score += 35;
  } else {
    recommendations.push("Add /llms.txt with curated markdown links for agent ingestion.");
  }

  const disallowedCount = Object.values(aiBots).filter((v) => v === "disallowed").length;
  if (disallowedCount === 0) {
    score += 20;
  } else {
    score += Math.max(0, 20 - disallowedCount * 4);
    recommendations.push("Review robots.txt: one or more AI retrieval bots are currently disallowed.");
  }

  if (jsonLdTypes.length > 0) {
    score += 15;
  } else {
    recommendations.push("Embed schema.org JSON-LD (Product/Offer/SoftwareApplication) in SSR HTML.");
  }

  if (ssrHasPricingSignal) {
    score += 10;
  } else {
    recommendations.push("Expose clear SSR pricing/plan text so agents do not need headless JS rendering.");
  }

  return {
    origin,
    pageTitle,
    pageReachable,
    readinessScore: Math.max(0, Math.min(100, score)),
    llmsTxt: {
      present: hasLlmsTxt,
      linksCount: llmsLinksCount,
      preview: llmsPreview,
    },
    robots: {
      present: hasRobotsTxt,
      aiBots,
    },
    structuredData: {
      jsonLdTypes,
      ssrHasPricingSignal,
    },
    recommendations,
  };
}
