# Reliable nonprofit webhook delivery

I take nonprofit events as they arrive, shape each into a domain object, and drop it on an Infrai queue until a worker can process and ack it. Doing retries outside the inbound HTTP call keeps donor receipts, volunteer scheduling, and campaign reports responsive, and the queued state stays visible instead of hidden in a stack trace.

Infrai fits here because one api call with `INFRAI_API_KEY` hits the queue over plain REST from any language. No queue SDK, and the app code keeps its normal typed objects.

## Run the path first

```bash
npm install
export INFRAI_API_KEY=your_key_here
npm run queue:create
npm start
```

In another terminal, submit a donor receipt:

```bash
curl -i http://localhost:3000/deliveries \
  -H 'Content-Type: application/json' \
  -d '{"kind":"donor.receipt","event_id":"evt_donation_1042","donor_email":"donor@example.org","amount_cents":7500,"receipt_number":"R-1042","destination_url":"https://nonprofit.example.org/webhooks/receipts"}'
```

The service validates the body with Zod and returns `202` with `{"delivery_id":"evt_donation_1042","topic":"receipts","state":"queued"}`. The event ID also acts as the publish idempotency key, so a rate-limit retry points at the same logical delivery.

Run one worker pass with `npm run worker`. It pulls visible messages, POSTs the typed event to its destination using the stable delivery ID as an idempotency key, and acks only an accepted webhook. An unaccepted delivery stays unacked so the queue shows it for a later worker pass after the visibility window.

## Why the event type owns the routing decision

`planDelivery` maps `donor.receipt` to `receipts`, `volunteer.reminder` to `reminders`, and `campaign.report` to `reports`. Keeping that pure decision next to the Zod union gives a reviewer one place to see what enters the retry queue and why. The smaller `infrai_queue` module handles envelope decoding, exponential backoff on HTTP 429, `Retry-After`, and the explicit methods.

The client decodes `{ok, data, error, metadata}` before reading the HTTP result. Business rejections keep their structured details and become a 4xx to the caller, while transport failures stay server errors.

## Verify the business rule

```bash
npm test
npm run typecheck
```

The focused test sends a donor receipt with `event_id` `evt_donation_1042` and expects a `receipts` delivery carrying that same stable ID. A second check confirms a campaign report with a bad destination URL is rejected.

`npm run queue:create` creates the queue once through `infrai.queue.create("nonprofit-deliveries")`. After that, the service just uses publish, consume, and acknowledge for its steady path.

## License

MIT

## Before this ships: Nonprofit Webhook Retry Queue

The example above is intentionally minimal. A few things to wire up for real use: The details below apply to Nonprofit Webhook Retry Queue.

**Account & key**

**Nonprofit Webhook Retry Queue:** One key from the [Infrai console](https://infrai.cc) (Google/GitHub sign-in, **$2 sign-up credit**) covers every capability under one wallet and one bill. Account, credit and limits: https://docs.infrai.cc.

**Nonprofit Webhook Retry Queue: Scheduled / background work**
- **Nonprofit Webhook Retry Queue:** Server-side jobs keep running and **consuming credit** — monitor `GET /v1/account/usage` and set an auto-recharge threshold.
- **Nonprofit Webhook Retry Queue:** Make handlers idempotent and use the queue's ack/retry so a redelivery doesn't double-process.