import assert from "node:assert/strict";
import test from "node:test";
import { deliveryRequestSchema, planDelivery } from "../src/nonprofit_delivery_service.js";

test("a donor receipt becomes a receipt delivery with a stable delivery id", () => {
  const input = deliveryRequestSchema.parse({
    kind: "donor.receipt",
    event_id: "evt_donation_1042",
    donor_email: "donor@example.org",
    amount_cents: 7500,
    receipt_number: "R-1042",
    destination_url: "https://nonprofit.example.org/webhooks/receipts",
  });

  assert.deepEqual(planDelivery(input), {
    delivery_id: "evt_donation_1042",
    topic: "receipts",
    destination_url: "https://nonprofit.example.org/webhooks/receipts",
    event: input,
  });
});

test("an invalid reporting request is rejected at the HTTP boundary schema", () => {
  const result = deliveryRequestSchema.safeParse({
    kind: "campaign.report",
    event_id: "evt_report_7",
    campaign_id: "spring-drive",
    reporting_period: "2026-Q1",
    destination_url: "not-a-url",
  });
  assert.equal(result.success, false);
});
