/**
 * Edge cache helper using Cloudflare's `caches.default` when available,
 * with a clean no-op fallback for Node.js test environments.
 */
export async function withEdgeJsonCache<T>(
  cacheKeyUrl: string,
  ttlSeconds: number,
  loader: () => Promise<T>
): Promise<{ data: T; cached: boolean }> {
  const edgeCache =
    typeof caches !== "undefined" && "default" in caches
      ? (caches as unknown as { default: Cache }).default
      : null;

  if (!edgeCache) {
    return { data: await loader(), cached: false };
  }

  const req = new Request(cacheKeyUrl, { method: "GET" });
  const hit = await edgeCache.match(req);
  if (hit) {
    const data = (await hit.json()) as T;
    return { data, cached: true };
  }

  const data = await loader();
  const res = new Response(JSON.stringify(data), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${ttlSeconds}`,
    },
  });
  await edgeCache.put(req, res);
  return { data, cached: false };
}
