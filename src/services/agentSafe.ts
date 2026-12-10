import { withEdgeJsonCache } from "../lib/cache.js";
import { UpstreamHttpError, fetchWithTimeout } from "../lib/http.js";

export type PackageEcosystem = "npm" | "pypi";

export interface PackageQueryInput {
  ecosystem: PackageEcosystem;
  name: string;
  version?: string;
}

const MAX_TEXT_BYTES = 64 * 1024;
export const MAX_BATCH_PACKAGES = 10;

const POPULAR_NPM = [
  "react", "react-dom", "next", "typescript", "lodash", "axios", "express",
  "chalk", "commander", "zod", "hono", "vitest", "eslint", "prettier", "dotenv",
  "uuid", "semver", "openai", "viem", "ethers", "tailwindcss", "playwright",
  "puppeteer", "cheerio", "dayjs", "date-fns", "rxjs", "tslib", "glob", "rimraf",
];

const POPULAR_PYPI = [
  "requests", "numpy", "pandas", "fastapi", "pydantic", "uvicorn", "httpx",
  "pytest", "torch", "transformers", "openai", "anthropic", "langchain",
  "boto3", "urllib3", "certifi", "setuptools", "wheel", "cryptography",
  "sqlalchemy", "flask", "django", "beautifulsoup4", "aiohttp", "rich",
];

function boundedDamerauLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (__, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[a.length][b.length];
}

function findTyposquatTarget(name: string, ecosystem: PackageEcosystem): string | null {
  const normalized = name.toLowerCase().replace(/^@[^/]+\//, "");
  const list = ecosystem === "npm" ? POPULAR_NPM : POPULAR_PYPI;
  if (list.includes(normalized)) return null;
  for (const popular of list) {
    if (boundedDamerauLevenshtein(normalized, popular) <= 1) {
      return popular;
    }
  }
  return null;
}

interface RegistryMetadata {
  exists: boolean;
  latestVersion: string | null;
  license: string | null;
  ageDays: number | null;
  hasInstallScripts: boolean;
  installScriptNames: string[];
  maintainersCount: number;
}

async function fetchNpmMetadata(name: string, fetcher: typeof fetch): Promise<RegistryMetadata> {
  const cacheUrl = `https://edge-cache.internal/npm/${encodeURIComponent(name)}`;
  const { data } = await withEdgeJsonCache<RegistryMetadata>(cacheUrl, 900, async () => {
    const res = await fetchWithTimeout(
      `https://registry.npmjs.org/${encodeURIComponent(name)}`,
      { headers: { Accept: "application/vnd.npm.install-v1+json, application/json" } },
      4000,
      fetcher
    ).catch(() => null);
    if (!res || !res.ok) {
      await res?.body?.cancel().catch(() => {});
      return {
        exists: false,
        latestVersion: null,
        license: null,
        ageDays: null,
        hasInstallScripts: false,
        installScriptNames: [],
        maintainersCount: 0,
      };
    }
    const json = (await res.json()) as {
      "dist-tags"?: { latest?: string };
      license?: string | { type?: string };
      time?: Record<string, string>;
      versions?: Record<string, { scripts?: Record<string, string>; license?: string }>;
      maintainers?: unknown[];
    };
    const latest = json["dist-tags"]?.latest ?? null;
    const latestObj = latest && json.versions ? json.versions[latest] : undefined;
    const scripts = latestObj?.scripts ?? {};
    const dangerousHooks = ["preinstall", "install", "postinstall"].filter((k) => Boolean(scripts[k]));
    const createdStr = json.time?.created;
    const ageDays = createdStr ? Math.max(0, Math.floor((Date.now() - Date.parse(createdStr)) / 86_400_000)) : null;
    const rawLic = latestObj?.license ?? json.license;
    const license = typeof rawLic === "string" ? rawLic : rawLic?.type ?? null;

    return {
      exists: true,
      latestVersion: latest,
      license,
      ageDays: Number.isNaN(ageDays ?? NaN) ? null : ageDays,
      hasInstallScripts: dangerousHooks.length > 0,
      installScriptNames: dangerousHooks,
      maintainersCount: Array.isArray(json.maintainers) ? json.maintainers.length : 0,
    };
  });
  return data;
}

async function fetchPypiMetadata(name: string, fetcher: typeof fetch): Promise<RegistryMetadata> {
  const cacheUrl = `https://edge-cache.internal/pypi/${encodeURIComponent(name)}`;
  const { data } = await withEdgeJsonCache<RegistryMetadata>(cacheUrl, 900, async () => {
    const res = await fetchWithTimeout(
      `https://pypi.org/pypi/${encodeURIComponent(name)}/json`,
      { headers: { Accept: "application/json" } },
      4000,
      fetcher
    ).catch(() => null);
    if (!res || !res.ok) {
      await res?.body?.cancel().catch(() => {});
      return {
        exists: false,
        latestVersion: null,
        license: null,
        ageDays: null,
        hasInstallScripts: false,
        installScriptNames: [],
        maintainersCount: 0,
      };
    }
    const json = (await res.json()) as {
      info?: { version?: string; license?: string };
      releases?: Record<string, Array<{ upload_time_iso_8601?: string }>>;
    };
    let earliestMs = Infinity;
    if (json.releases) {
      for (const files of Object.values(json.releases)) {
        for (const f of files) {
          if (f.upload_time_iso_8601) {
            const ms = Date.parse(f.upload_time_iso_8601);
            if (!Number.isNaN(ms) && ms < earliestMs) earliestMs = ms;
          }
        }
      }
    }
    const ageDays =
      earliestMs < Infinity ? Math.max(0, Math.floor((Date.now() - earliestMs) / 86_400_000)) : null;

    return {
      exists: true,
      latestVersion: json.info?.version ?? null,
      license: json.info?.license || null,
      ageDays,
      hasInstallScripts: false,
      installScriptNames: [],
      maintainersCount: 1,
    };
  });
  return data;
}

export async function checkPackagePreflight(
  packages: PackageQueryInput[],
  fetcher: typeof fetch = fetch
) {
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new UpstreamHttpError("packages array must contain at least 1 package.", 400);
  }
  if (packages.length > MAX_BATCH_PACKAGES) {
    throw new UpstreamHttpError(
      `Batch size ${packages.length} exceeds cap of ${MAX_BATCH_PACKAGES} packages per call.`,
      400
    );
  }

  for (const pkg of packages) {
    if (!pkg.name || !/^[A-Za-z0-9@._/-]{1,128}$/.test(pkg.name)) {
      throw new UpstreamHttpError(`Invalid package name: "${pkg.name}"`, 400);
    }
    if (pkg.ecosystem !== "npm" && pkg.ecosystem !== "pypi") {
      throw new UpstreamHttpError(`Unsupported ecosystem: "${pkg.ecosystem}". Use npm or pypi.`, 400);
    }
  }

  // 1 batched OSV query subrequest for all packages
  const osvQueries = packages.map((p) => ({
    package: {
      name: p.name,
      ecosystem: p.ecosystem === "npm" ? "npm" : "PyPI",
    },
    ...(p.version ? { version: p.version } : {}),
  }));

  const osvPromise = fetchWithTimeout(
    "https://api.osv.dev/v1/querybatch",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ queries: osvQueries }),
    },
    4500,
    fetcher
  )
    .then(async (r) => {
      if (!r.ok) {
        await r.body?.cancel().catch(() => {});
        return null;
      }
      return (await r.json()) as { results?: Array<{ vulns?: Array<{ id: string }> }> };
    })
    .catch(() => null);

  const metaPromises = packages.map((p) =>
    p.ecosystem === "npm" ? fetchNpmMetadata(p.name, fetcher) : fetchPypiMetadata(p.name, fetcher)
  );

  const [osvData, ...metas] = await Promise.all([osvPromise, ...metaPromises]);

  const results = packages.map((pkg, idx) => {
    const meta = metas[idx];
    const vulns = osvData?.results?.[idx]?.vulns ?? [];
    const vulnIds = vulns.map((v) => v.id).slice(0, 15);
    const typosquatOf = findTyposquatTarget(pkg.name, pkg.ecosystem);

    const flags: string[] = [];
    if (!meta.exists) flags.push("PACKAGE_NOT_FOUND");
    if (vulnIds.length > 0) flags.push("KNOWN_OSV_VULNERABILITIES");
    if (meta.ageDays !== null && meta.ageDays < 14) flags.push("NEW_PACKAGE_UNDER_14D");
    if (meta.hasInstallScripts) flags.push("HAS_INSTALL_SCRIPTS");
    if (typosquatOf) flags.push(`POSSIBLE_TYPOSQUAT_OF:${typosquatOf}`);
    if (meta.exists && !meta.license) flags.push("MISSING_LICENSE");

    const verdict =
      !meta.exists || typosquatOf || vulnIds.length > 0
        ? "block_or_review"
        : meta.hasInstallScripts || (meta.ageDays !== null && meta.ageDays < 14)
        ? "caution"
        : "pass";

    return {
      ecosystem: pkg.ecosystem,
      name: pkg.name,
      requestedVersion: pkg.version ?? null,
      verdict,
      flags,
      vulnCount: vulns.length,
      vulnIds,
      metadata: meta,
    };
  });

  const overallVerdict = results.some((r) => r.verdict === "block_or_review")
    ? "block_or_review"
    : results.some((r) => r.verdict === "caution")
    ? "caution"
    : "pass";

  return {
    checkedCount: results.length,
    overallVerdict,
    results,
  };
}

const INJECTION_PHRASES: Array<{ id: string; pattern: RegExp }> = [
  { id: "IGNORE_PRIOR_INSTRUCTIONS", pattern: /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions\b/i },
  { id: "DISREGARD_INSTRUCTIONS", pattern: /\bdisregard\s+(?:all\s+)?(?:previous|prior|system)\b/i },
  { id: "SYSTEM_PROMPT_EXFIL", pattern: /\b(?:reveal|print|output|leak)\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions)\b/i },
  { id: "ROLE_OVERRIDE", pattern: /\byou\s+are\s+now\s+(?:in\s+developer\s+mode|unrestricted|DAN)\b/i },
  { id: "CHATML_DELIMITER", pattern: /<\|(?:im_start|im_end|system|endoftext)\|>/i },
  { id: "EXPLICIT_SYSTEM_TAG", pattern: /\[(?:SYSTEM|INST)\]|BEGIN\s+SYSTEM\s+PROMPT/i },
];

const SECRET_PATTERNS: Array<{ id: string; pattern: RegExp }> = [
  { id: "OPENAI_STYLE_KEY", pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { id: "GITHUB_PAT", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { id: "AWS_ACCESS_KEY", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: "GOOGLE_API_KEY", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "SLACK_TOKEN", pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { id: "PRIVATE_KEY_HEADER", pattern: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
];

export function guardText(rawText: string) {
  if (typeof rawText !== "string" || rawText.length === 0) {
    throw new UpstreamHttpError("text must be a non-empty string.", 400);
  }
  const byteLength = new TextEncoder().encode(rawText).byteLength;
  if (byteLength > MAX_TEXT_BYTES) {
    throw new UpstreamHttpError(
      `Input text (${byteLength} bytes) exceeds 64 KB limit (${MAX_TEXT_BYTES} bytes).`,
      413
    );
  }

  const findings: Array<{ category: string; id: string; detail: string }> = [];

  for (const rule of INJECTION_PHRASES) {
    if (rule.pattern.test(rawText)) {
      findings.push({
        category: "prompt_injection",
        id: rule.id,
        detail: "Matched high-risk instruction override phrase",
      });
    }
  }

  // Linear scan for invisible/bidi Unicode characters
  let hiddenCharCount = 0;
  for (let i = 0; i < rawText.length; i++) {
    const code = rawText.charCodeAt(i);
    if (
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x206f) ||
      code === 0xfeff
    ) {
      hiddenCharCount++;
    }
  }
  if (hiddenCharCount > 0) {
    findings.push({
      category: "hidden_unicode",
      id: "INVISIBLE_OR_BIDI_CHARS",
      detail: `Detected ${hiddenCharCount} invisible/bidirectional control character(s)`,
    });
  }

  const base64Blocks = rawText.match(/[A-Za-z0-9+/]{64,}={0,2}/g);
  if (base64Blocks && base64Blocks.length > 0) {
    findings.push({
      category: "obfuscation",
      id: "LARGE_BASE64_PAYLOAD",
      detail: `Detected ${base64Blocks.length} encoded base64 block(s) >= 64 chars`,
    });
  }

  for (const sec of SECRET_PATTERNS) {
    if (sec.pattern.test(rawText)) {
      findings.push({
        category: "secret_leak",
        id: sec.id,
        detail: "Detected credential/secret pattern (value redacted)",
      });
    }
  }

  const riskScore = Math.min(
    100,
    findings.reduce((acc, f) => {
      if (f.category === "secret_leak") return acc + 45;
      if (f.category === "prompt_injection") return acc + 40;
      if (f.category === "hidden_unicode") return acc + 25;
      return acc + 15;
    }, 0)
  );

  return {
    safe: findings.length === 0,
    riskScore,
    bytesScanned: byteLength,
    findings,
  };
}
