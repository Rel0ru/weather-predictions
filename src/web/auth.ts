// Single-user access: ?key=<ADMIN_TOKEN> once sets an HttpOnly cookie; every page and API needs it.

const COOKIE = "wp_key";

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function authorized(req: Request, env: Env): { ok: boolean; setCookie?: string } {
  if (!env.ADMIN_TOKEN) return { ok: false };
  const url = new URL(req.url);
  const q = url.searchParams.get("key");
  if (q && timingSafeEqual(q, env.ADMIN_TOKEN)) {
    return { ok: true, setCookie: `${COOKIE}=${q}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=31536000` };
  }
  const bearer = req.headers.get("Authorization")?.replace(/^Bearer\s+/, "");
  if (bearer && timingSafeEqual(bearer, env.ADMIN_TOKEN)) return { ok: true };
  const cookie = req.headers.get("Cookie") ?? "";
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (m && timingSafeEqual(m[1], env.ADMIN_TOKEN)) return { ok: true };
  return { ok: false };
}
