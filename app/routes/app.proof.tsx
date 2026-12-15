import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useEffect } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { getProof, rebuildProofFeed, saveProofSettings } from "../lib/proof.server";
import { ensureOrdersWebhook } from "../lib/journey.server";

/**
 * Proof: real recent-order popups ("Someone in Delhi ordered …").
 * Settings and the order list are kept in shop metafields that the theme reads directly,
 * so the storefront never waits on this server.
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const p = await getProof(admin);
  return { settings: p.settings, feed: p.feed.slice(0, 12), total: p.feed.length };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const fd = await request.formData();
  const intent = String(fd.get("intent") || "");
  try {
    if (intent === "rebuild") {
      const feed = await rebuildProofFeed(admin);
      return { ok: true, message: `Loaded ${feed.length} real order${feed.length === 1 ? "" : "s"}` };
    }
    const pages = ["product", "collection", "home", "search", "cart", "other"].filter((p) => fd.get("page_" + p) === "on");
    const s = await saveProofSettings(admin, {
      enabled: fd.get("enabled") === "on",
      pages,
      position: (["top", "left", "right"].includes(String(fd.get("position"))) ? String(fd.get("position")) : "top") as any,
      first_delay: Number(fd.get("first_delay")),
      show_secs: Number(fd.get("show_secs")),
      gap: Number(fd.get("gap")),
      per_page: Number(fd.get("per_page")),
      max_days: Number(fd.get("max_days")),
      language: String(fd.get("language") || "auto") as any,
      devices: String(fd.get("devices") || "both") as any,
      show_variant: fd.get("show_variant") === "on",
      show_image: fd.get("show_image") === "on",
      show_name: fd.get("show_name") === "on",
    });
    if (s.enabled) {
      ensureOrdersWebhook(admin).catch((e) => console.error("[proof] orders webhook", e));
      const p = await getProof(admin);
      if (!p.feed.length) await rebuildProofFeed(admin);
    }
    return { ok: true, message: s.enabled ? "Proof saved and turned on" : "Proof saved (turned off)" };
  } catch (e: any) {
    return { ok: false, message: e?.message || "Could not save" };
  }
};

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
};

export default function Proof() {
  const data = useLoaderData<typeof loader>();
  const save = useFetcher<typeof action>();
  const rebuild = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const s = data.settings;
  useEffect(() => {
    if (save.data?.message) shopify.toast.show(save.data.message, { isError: !save.data.ok });
  }, [save.data, shopify]);
  useEffect(() => {
    if (rebuild.data?.message) shopify.toast.show(rebuild.data.message, { isError: !rebuild.data.ok });
  }, [rebuild.data, shopify]);
  const pageNames: [string, string][] = [["product", "Product pages"], ["collection", "Collection pages"], ["home", "Home page"], ["search", "Search page"], ["cart", "Cart page"], ["other", "Other pages"]];

  return (
    <s-page heading="Proof (recent order popups)">
      <save.Form method="post">
        <input type="hidden" name="intent" value="save" />
        <s-section heading="Popup">
          <s-stack gap="base">
            <s-paragraph>
              Shows popups like “Rahul from Pratapgarh purchased Men’s Jacket · 2 hours ago”. Only real orders are used
              (cancelled and test orders are skipped). Only the buyer’s first name (optional) and city are shown, never surnames, phone numbers or addresses.
              The theme reads everything straight from Shopify, so the popups keep working even when this app is asleep.
            </s-paragraph>
            <s-checkbox name="enabled" label="Show Proof popups on the store" defaultChecked={s.enabled} />
            <s-grid gridTemplateColumns="1fr 1fr" gap="base">
              <s-select label="Language" name="language" value={s.language}>
                <s-option value="auto">Automatic (Hinglish in India, English elsewhere)</s-option>
                <s-option value="hinglish">Always Hinglish</s-option>
                <s-option value="english">Always English</s-option>
              </s-select>
              <s-select label="Devices" name="devices" value={s.devices}>
                <s-option value="both">Phones and computers</s-option>
                <s-option value="mobile">Phones only</s-option>
                <s-option value="desktop">Computers only</s-option>
              </s-select>
              <s-select label="Position" name="position" value={s.position}>
                <s-option value="top">Top strip (full width, slides down)</s-option>
                <s-option value="left">Bottom left</s-option>
                <s-option value="right">Bottom right</s-option>
              </s-select>
              <s-number-field label="Show orders from the last (days)" name="max_days" min={1} max={60} step={1} defaultValue={String(s.max_days)} />
              <s-number-field label="First popup after (seconds)" name="first_delay" min={0} max={120} step={1} defaultValue={String(s.first_delay)} />
              <s-number-field label="Each popup stays (seconds)" name="show_secs" min={2} max={20} step={1} defaultValue={String(s.show_secs)} />
              <s-number-field label="Gap between popups (seconds)" name="gap" min={0} max={300} step={1} defaultValue={String(s.gap)} />
              <s-number-field label="Most popups per page view" name="per_page" min={1} max={100} step={1} defaultValue={String(s.per_page)} />
            </s-grid>
            <s-stack direction="inline" gap="base">
              <s-checkbox name="show_name" label="Show buyer's first name" defaultChecked={s.show_name} />
              <s-checkbox name="show_image" label="Show product photo" defaultChecked={s.show_image} />
              <s-checkbox name="show_variant" label="Show colour / size" defaultChecked={s.show_variant} />
            </s-stack>
            <s-text type="strong">Show on</s-text>
            <s-stack direction="inline" gap="base">
              {pageNames.map(([k, label]) => (
                <s-checkbox key={k} name={"page_" + k} label={label} defaultChecked={s.pages.includes(k)} />
              ))}
            </s-stack>
            <s-stack direction="inline" gap="small-200" justifyContent="end">
              <s-button type="submit" variant="primary" {...(save.state !== "idle" ? { loading: true } : {})}>Save</s-button>
            </s-stack>
          </s-stack>
        </s-section>
      </save.Form>

      <s-section heading={`Orders used in popups (${data.total})`}>
        <s-stack gap="base">
          <s-paragraph>New orders are added automatically. Use the button to load your latest past orders again (for example after cancelling an order).</s-paragraph>
          <rebuild.Form method="post">
            <input type="hidden" name="intent" value="rebuild" />
            <s-button type="submit" {...(rebuild.state !== "idle" ? { loading: true } : {})}>Load past orders</s-button>
          </rebuild.Form>
          {data.feed.length ? (
            <s-table>
              <s-table-header-row>
                <s-table-header>Buyer</s-table-header>
                <s-table-header>Product</s-table-header>
                <s-table-header>When</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {data.feed.map((e) => (
                  <s-table-row key={e.id + e.h}>
                    <s-table-cell>{[e.n || "Someone", [e.city, e.state].filter(Boolean).join(", ") || "India"].join(" · ")}</s-table-cell>
                    <s-table-cell>{e.t}{e.v ? ` · ${e.v}` : ""}</s-table-cell>
                    <s-table-cell>{ago(e.at)}</s-table-cell>
                  </s-table-row>
                ))}
              </s-table-body>
            </s-table>
          ) : (
            <s-banner tone="info">No orders loaded yet. Turn Proof on and save, or press “Load past orders”.</s-banner>
          )}
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
