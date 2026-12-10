const PRIVATE_IPV4_PATTERNS = [
  /^127\./,
  /^10\./,
  /^169\.254\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
];

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "metadata.google.internal",
  "metadata",
]);

export class UpstreamHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "UpstreamHttpError";
    this.status = status;
  }
}

/**
 * Validates and normalizes an untrusted public HTTP/HTTPS URL, blocking SSRF targets.
 */
export function assertSafePublicUrl(rawUrl: string): URL {
  let candidate = rawUrl.trim();
  if (!candidate) {
    throw new UpstreamHttpError("URL must not be empty.", 400);
  }
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new UpstreamHttpError("Invalid URL format.", 400);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UpstreamHttpError("Only http and https URLs are supported.", 400);
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new UpstreamHttpError("Target host is not publicly routable.", 400);
  }

  if (host === "[::1]" || host === "::1" || host.startsWith("[fc") || host.startsWith("[fd") || host.startsWith("[fe80")) {
    throw new UpstreamHttpError("Private IPv6 target blocked.", 400);
  }

  if (PRIVATE_IPV4_PATTERNS.some((re) => re.test(host))) {
    throw new UpstreamHttpError("Private IPv4 target blocked.", 400);
  }

  return parsed;
}

/**
 * Reads a response body up to `maxBytes`, cancelling the stream immediately past the cap.
 */
export async function readBoundedText(
  response: Response,
  maxBytes: number
): Promise<{ text: string; truncated: boolean; bytesRead: number }> {
  if (!response.body) {
    const text = await response.text();
    const encoded = new TextEncoder().encode(text);
    if (encoded.byteLength > maxBytes) {
      return {
        text: new TextDecoder().decode(encoded.slice(0, maxBytes)),
        truncated: true,
        bytesRead: maxBytes,
      };
    }
    return { text, truncated: false, bytesRead: encoded.byteLength };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  let truncated = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;

    if (bytesRead + value.byteLength > maxBytes) {
      const remaining = maxBytes - bytesRead;
      if (remaining > 0) {
        chunks.push(value.slice(0, remaining));
        bytesRead += remaining;
      }
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }

    chunks.push(value);
    bytesRead += value.byteLength;
  }

  const merged = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    text: new TextDecoder("utf-8", { fatal: false }).decode(merged),
    truncated,
    bytesRead,
  };
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 5500,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  return fetcher(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export function extractRegistrableDomain(hostname: string): string {
  const clean = hostname.toLowerCase().replace(/^www\./, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const sldTwoPart = new Set(["co.uk", "org.uk", "com.au", "co.jp", "com.br", "co.in", "com.ua"]);
  const tailTwo = parts.slice(-2).join(".");
  if (sldTwoPart.has(tailTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return tailTwo;
}
