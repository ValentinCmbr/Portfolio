// Cloudflare Worker — routes requests to the VPS, and falls back to the
// Vercel deployment when the VPS doesn't answer in time.
//
// Setup (Cloudflare dashboard, free plan):
//   1. Workers & Pages -> Create -> paste this file.
//   2. Settings -> Triggers -> Add route: valentincombier.com/* (and
//      www.valentincombier.com/*), zone = your domain.
//   3. DNS: keep the A record for valentincombier.com pointing at the VPS IP,
//      proxied (orange cloud) — the Worker runs in front of it, it does not
//      replace the DNS record.
//
// Adjust ORIGIN_TIMEOUT_MS if the VPS is legitimately slow sometimes and you
// see false failovers; 4s is generous for a static file server.

const VERCEL_FALLBACK = "https://valentincombier.vercel.app";
const ORIGIN_TIMEOUT_MS = 4000;

export default {
  async fetch(request) {
    // Requests with a body (the contact form POST) go straight to the origin,
    // with no timeout and no fallback: the body can only be read once, so it
    // can't be replayed to Vercel, and Vercel has no /api/contact anyway. If
    // the VPS is down, Cloudflare answers with a 52x and the form shows the
    // plain email address instead.
    if (request.method !== "GET" && request.method !== "HEAD") {
      return fetch(request);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), ORIGIN_TIMEOUT_MS);

    try {
      const originResponse = await fetch(request, { signal: controller.signal });
      clearTimeout(timeout);
      if (originResponse.status < 500) return originResponse;
      // VPS answered but is erroring (e.g. Nginx down, bad config) — fall through.
    } catch (err) {
      clearTimeout(timeout);
      // VPS unreachable or timed out — fall through to Vercel.
    }

    const fallbackUrl = new URL(request.url);
    fallbackUrl.protocol = "https:";
    fallbackUrl.hostname = new URL(VERCEL_FALLBACK).hostname;
    fallbackUrl.port = "";
    // Seuls les en-têtes utiles à un site statique partent vers un tiers.
    const headers = new Headers();
    for (const name of ["accept", "accept-encoding", "accept-language", "if-none-match", "if-modified-since", "range", "user-agent"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    try {
      return await fetch(fallbackUrl, {
        method: request.method,
        headers,
        // Comme avant : une redirection de Vercel (/pdf -> /pdf/) remonte au navigateur.
        redirect: "manual",
        signal: AbortSignal.timeout(ORIGIN_TIMEOUT_MS * 2),
      });
    } catch {
      return new Response("Site momentanément indisponible.", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "60" },
      });
    }
  },
};
