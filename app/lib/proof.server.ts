/**
 * Proof: "someone in <city> ordered <product>" popups on the storefront, built only from real orders.
 *
 * Serverless on the storefront: everything the popup needs lives in two shop metafields that the
 * theme reads with Liquid (snippet vw-proof), so the storefront never calls this server.
 *   vesture.proof_settings  json  the settings from the Proof page in the app
 *   vesture.proof_feed      json  the latest real orders: city, state, product handle, variant, time
 * The feed is filled from past orders with a button on the Proof page, and kept fresh by the
 * orders/create webhook. Nothing happens on a shop until Proof is turned on there.
 * Only the buyer's first name (can be turned off), city and state are kept: never surnames, phone numbers, emails or addresses.
 */

type Admin = { graphql: (q: string, o?: { variables?: Record<string, unknown> }) => Promise<Response> };

const NS = "vesture";
const FEED = "proof_feed";
const SETTINGS = "proof_settings";
const MAX_FEED = 30;

export type ProofSettings = {
  enabled: boolean;
  pages: string[];          // product, collection, home, search, cart, other
  position: "top" | "left" | "right";
  first_delay: number;      // seconds before the first popup
  show_secs: number;        // seconds a popup stays
  gap: number;              // seconds between popups
  per_page: number;         // most popups in one page view
  max_days: number;         // only orders newer than this
  language: "auto" | "hinglish" | "english";
  devices: "both" | "mobile" | "desktop";
  show_variant: boolean;
  show_image: boolean;
  show_name: boolean;       // buyer's first name, e.g. "Rahul from Pratapgarh purchased"
};

export const PROOF_DEFAULTS: ProofSettings = {
  enabled: false,
  pages: ["product", "collection", "home", "search"],
  position: "top",
  first_delay: 1,
  show_secs: 5,
  gap: 4,
  per_page: 20,
  max_days: 30,
  language: "english",
  devices: "both",
  show_variant: true,
  show_image: true,
  show_name: true,
};

export type ProofEntry = {
  id: string;     // order id (for de-duplication only)
  at: string;     // ISO time the order was placed
  city: string;
  state: string;
  h: string;      // product handle
  t: string;      // product title at the time of the order
  v: string;      // variant title, e.g. "Black / L"
  q: number;      // quantity of that line
  n: string;      // buyer's first name only ("" when unknown)
};

async function gql(admin: Admin, query: string, variables?: Record<string, unknown>) {
  const res = await admin.graphql(query, variables ? { variables } : undefined);
  const body: any = await res.json();
  if (body.errors) throw new Error(JSON.stringify(body.errors).slice(0, 400));
  return body.data;
}

const clean = (s: unknown, max: number) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max);
const titleCase = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
/** first word of the first name, letters only: "rahul kumar" → "Rahul" */
const NAME_TITLES = new Set(["mr", "ms", "mrs", "miss", "dr", "smt", "shri", "sri", "er", "adv", "prof"]);
/** first real name: skips titles ("MS Prakash", "Dr.Manikant") and 1–2 letter parts */
const firstName = (s: unknown) =>
  titleCase((String(s ?? "").split(/[^\p{L}]+/u).find((p) => p.length >= 3 && !NAME_TITLES.has(p.toLowerCase())) || "").slice(0, 20));
const int = (v: unknown, lo: number, hi: number, d: number) => {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

export function normalizeSettings(raw: any): ProofSettings {
  const s = { ...PROOF_DEFAULTS, ...(raw && typeof raw === "object" ? raw : {}) };
  const pages = Array.isArray(s.pages) ? s.pages.filter((p: string) => ["product", "collection", "home", "search", "cart", "other"].includes(p)) : PROOF_DEFAULTS.pages;
  return {
    enabled: s.enabled === true,
    pages,
    position: s.position === "right" ? "right" : s.position === "left" ? "left" : "top",
    first_delay: int(s.first_delay, 0, 120, PROOF_DEFAULTS.first_delay),
    show_secs: int(s.show_secs, 2, 20, PROOF_DEFAULTS.show_secs),
    gap: int(s.gap, 0, 300, PROOF_DEFAULTS.gap),
    per_page: int(s.per_page, 1, 100, PROOF_DEFAULTS.per_page),
    max_days: int(s.max_days, 1, 60, PROOF_DEFAULTS.max_days),
    language: ["hinglish", "english"].includes(s.language) ? s.language : "auto",
    devices: ["mobile", "desktop"].includes(s.devices) ? s.devices : "both",
    show_variant: s.show_variant !== false,
    show_image: s.show_image !== false,
    show_name: s.show_name !== false,
  };
}

async function shopState(admin: Admin) {
  const d = await gql(admin, `{ shop { id
    settings: metafield(namespace: "${NS}", key: "${SETTINGS}") { value }
    feed: metafield(namespace: "${NS}", key: "${FEED}") { value } } }`);
  let settings: any = null, feed: ProofEntry[] = [];
  try { settings = d.shop.settings?.value ? JSON.parse(d.shop.settings.value) : null; } catch { settings = null; }
  try { feed = d.shop.feed?.value ? JSON.parse(d.shop.feed.value) : []; } catch { feed = []; }
  return { shopId: d.shop.id as string, settings: normalizeSettings(settings), saved: !!settings, feed: Array.isArray(feed) ? feed : [] };
}

async function setJson(admin: Admin, ownerId: string, key: string, value: unknown) {
  const r = await gql(admin, `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { field message } } }`,
    { m: [{ ownerId, namespace: NS, key, type: "json", value: JSON.stringify(value) }] });
  const errs = r.metafieldsSet.userErrors;
  if (errs?.length) throw new Error(JSON.stringify(errs).slice(0, 300));
}

export async function getProof(admin: Admin) {
  const s = await shopState(admin);
  return { settings: s.settings, feed: s.feed };
}

export async function saveProofSettings(admin: Admin, input: Partial<ProofSettings>) {
  const s = await shopState(admin);
  const next = normalizeSettings({ ...s.settings, ...input });
  await setJson(admin, s.shopId, SETTINGS, next);
  return next;
}

function sortTrim(list: ProofEntry[]) {
  const seen = new Set<string>();
  return list
    .filter((e) => e && e.id && e.h && !seen.has(e.id + "|" + e.h) && seen.add(e.id + "|" + e.h))
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, MAX_FEED);
}

/** one entry per order: its first real product line */
function entryFromWebhook(order: any): { e: ProofEntry; pid: string } | null {
  if (!order || order.test || order.cancelled_at) return null;
  const line = (order.line_items || []).find((l: any) => l?.product_id && !l?.gift_card) || null;
  if (!line) return null;
  const a = order.shipping_address || order.billing_address || {};
  const e: ProofEntry = {
    id: String(order.admin_graphql_api_id || `gid://shopify/Order/${order.id}`),
    at: String(order.created_at || new Date().toISOString()),
    city: titleCase(clean(a.city, 40)),
    state: clean(a.province, 40),
    h: "",                      // filled from product_id below
    t: clean(line.title, 80),
    v: clean(line.variant_title, 40),
    q: int(line.quantity, 1, 99, 1),
    n: firstName(order.customer?.first_name || a.first_name || order.billing_address?.first_name),
  };
  return { e, pid: String(line.product_id) };
}

/** orders/create → add the order to the feed (only when Proof is turned on for this shop) */
export async function addOrderToProof(admin: Admin, order: any) {
  const s = await shopState(admin);
  if (!s.saved || !s.settings.enabled) return { added: false, reason: "proof off" };
  const got = entryFromWebhook(order);
  if (!got) return { added: false, reason: "test, cancelled or no product" };
  const { e, pid } = got;
  const d = await gql(admin, `query($id: ID!) { product(id: $id) { handle title } }`, { id: `gid://shopify/Product/${pid}` });
  if (!d.product?.handle) return { added: false, reason: "product not found" };
  e.h = d.product.handle;
  e.t = clean(d.product.title, 80) || e.t;
  await setJson(admin, s.shopId, FEED, sortTrim([e, ...s.feed]));
  return { added: true };
}

/** fill the feed from the latest orders (cancelled and test orders are skipped) */
export async function rebuildProofFeed(admin: Admin) {
  const s = await shopState(admin);
  const d = await gql(admin, `{ orders(first: 50, sortKey: CREATED_AT, reverse: true) { nodes {
    id createdAt cancelledAt test
    shippingAddress { city province firstName } billingAddress { city province firstName } customer { firstName }
    lineItems(first: 5) { nodes { title variantTitle quantity product { handle title } } } } } }`);
  const list: ProofEntry[] = [];
  for (const o of d.orders.nodes) {
    if (o.cancelledAt || o.test) continue;
    const line = (o.lineItems.nodes || []).find((l: any) => l.product?.handle);
    if (!line) continue;
    const a = o.shippingAddress || o.billingAddress || {};
    list.push({
      id: o.id, at: o.createdAt,
      city: titleCase(clean(a.city, 40)), state: clean(a.province, 40),
      h: line.product.handle, t: clean(line.product.title || line.title, 80), v: clean(line.variantTitle, 40),
      q: int(line.quantity, 1, 99, 1),
      n: firstName(o.customer?.firstName || a.firstName),
    });
  }
  const feed = sortTrim(list);
  await setJson(admin, s.shopId, FEED, feed);
  return feed;
}
