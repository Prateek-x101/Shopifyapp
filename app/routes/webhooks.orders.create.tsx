import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { applyJourneyToOrder } from "../lib/journey.server";
import { addOrderToProof } from "../lib/proof.server";

/**
 * orders/create: copy the shopper's journey (what they viewed and tapped) into the order note and tags,
 * and add the order (city + product only) to the Proof popup feed when Proof is on.
 * The subscription is created through the API by ensureOrdersWebhook (journey.server.ts).
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin, payload } = await authenticate.webhook(request);
  if (!admin) return new Response();
  try {
    await applyJourneyToOrder(admin, payload);
  } catch (e) {
    console.error(`[orders/create] ${shop}`, e);
  }
  try {
    await addOrderToProof(admin, payload);
  } catch (e) {
    console.error(`[orders/create proof] ${shop}`, e);
  }
  return new Response();
};
