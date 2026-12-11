// Secrets set with `wrangler secret put` (not in wrangler.jsonc, so `wrangler types` does not see them).
interface Env {
  KALSHI_API_KEY_ID: string;
  KALSHI_PRIVATE_KEY_B64: string;
  ADMIN_TOKEN: string;
}
