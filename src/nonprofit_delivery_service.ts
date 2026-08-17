import { createServer, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { InfraiError, infrai } from "./infrai_queue.js";

const QUEUE_NAME = "nonprofit-deliveries";

export const deliveryRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("donor.receipt"),
    event_id: z.string().min(1),
    donor_email: z.string().email(),
    amount_cents: z.number().int().positive(),
    receipt_number: z.string().min(1),
    destination_url: z.string().url(),
  }),
  z.object({
    kind: z.literal("volunteer.reminder"),
    event_id: z.string().min(1),
    volunteer_email: z.string().email(),
    shift_starts_at: z.string().datetime(),
    destination_url: z.string().url(),
  }),
  z.object({
    kind: z.literal("campaign.report"),
    event_id: z.string().min(1),
    campaign_id: z.string().min(1),
    reporting_period: z.string().min(1),
    destination_url: z.string().url(),
  }),
]);

export type DeliveryRequest = z.infer<typeof deliveryRequestSchema>;

export type QueuedDelivery = {
  delivery_id: string;
  topic: "receipts" | "reminders" | "reports";
  destination_url: string;
  event: DeliveryRequest;
};

export function planDelivery(event: DeliveryRequest): QueuedDelivery {
  const topic = event.kind === "donor.receipt"
    ? "receipts"
    : event.kind === "volunteer.reminder"
      ? "reminders"
      : "reports";
  return {
    delivery_id: event.event_id,
    topic,
    destination_url: event.destination_url,
    event,
  };
}

async function readJson(request: import("node:http").IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

export async function consumeOnce(): Promise<number> {
  const data = await infrai.queue.consume<QueuedDelivery>(QUEUE_NAME, 10, 30);
  const messages = data.messages ?? [];
  for (const message of messages) {
    const webhookResponse = await fetch(message.payload.destination_url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": message.payload.delivery_id,
      },
      body: JSON.stringify(message.payload.event),
    });
    if (!webhookResponse.ok) {
      console.error(JSON.stringify({
        state: "retry_pending",
        delivery_id: message.payload.delivery_id,
        topic: message.payload.topic,
        http_status: webhookResponse.status,
      }));
      continue;
    }
    await infrai.queue.ack(QUEUE_NAME, message.message_id);
    console.log(JSON.stringify({
      state: "delivered",
      delivery_id: message.payload.delivery_id,
      topic: message.payload.topic,
    }));
  }
  return messages.length;
}

export function startService(port = Number(process.env.PORT ?? 3000)) {
  return createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/deliveries") {
      reply(response, 404, { error: "route_not_found" });
      return;
    }
    try {
      const event = deliveryRequestSchema.parse(await readJson(request));
      const delivery = planDelivery(event);
      await infrai.queue.publish(QUEUE_NAME, delivery, delivery.delivery_id);
      reply(response, 202, {
        delivery_id: delivery.delivery_id,
        topic: delivery.topic,
        state: "queued",
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        reply(response, 400, { error: "invalid_delivery", issues: error.issues });
      } else if (error instanceof InfraiError && error.status >= 400 && error.status < 500) {
        reply(response, error.status, { error: error.detail });
      } else {
        console.error(error);
        reply(response, 502, { error: "delivery_enqueue_failed" });
      }
    }
  }).listen(port, () => console.log(`nonprofit delivery service listening on ${port}`));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--create-queue")) {
    infrai.queue.create(QUEUE_NAME)
      .then(() => console.log("nonprofit delivery queue created"));
  } else if (process.argv.includes("--consume-once")) {
    consumeOnce().then((count) => console.log(`acknowledged ${count} deliveries`));
  } else {
    startService();
  }
}
