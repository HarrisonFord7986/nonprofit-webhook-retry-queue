type InfraiErrorBody = {
  code?: string;
  message?: string;
  hint?: string;
};

type InfraiEnvelope<T> = {
  ok: boolean;
  data?: T;
  error?: InfraiErrorBody;
  metadata?: unknown;
};

export type QueueMessage<T> = {
  message_id: string;
  payload: T;
};

export class InfraiError extends Error {
  readonly status: number;
  readonly detail: InfraiErrorBody;

  constructor(
    status: number,
    detail: InfraiErrorBody,
  ) {
    super(detail.message ?? detail.hint ?? detail.code ?? "Infrai request rejected");
    this.status = status;
    this.detail = detail;
  }
}

const BASE_URL = "https://api.infrai.cc";
const MAX_ATTEMPTS = 4;

function retryDelay(response: Response, attempt: number): number {
  const header = response.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);
    const dateDelay = Date.parse(header) - Date.now();
    if (Number.isFinite(dateDelay)) return Math.max(0, dateDelay);
  }
  return 250 * 2 ** attempt;
}

const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

async function request<T>(
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const apiKey = process.env.INFRAI_API_KEY;
  if (!apiKey) throw new Error("Set INFRAI_API_KEY before starting the service");

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const response = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    let envelope: InfraiEnvelope<T>;
    try {
      envelope = (await response.json()) as InfraiEnvelope<T>;
    } catch {
      throw new Error(`Infrai returned an unreadable response (${response.status})`);
    }

    if (response.status === 429 && attempt + 1 < MAX_ATTEMPTS) {
      await sleep(retryDelay(response, attempt));
      continue;
    }
    if (!envelope.ok) throw new InfraiError(response.status, envelope.error ?? {});
    if (response.status >= 500) throw new Error(`Infrai transport failure (${response.status})`);
    if (envelope.data === undefined) throw new Error("Infrai response did not contain data");
    return envelope.data;
  }
  throw new Error("Infrai retry budget exhausted");
}

// Namespaced call sites keep the REST mapping visible: infrai.queue.publish(...).
export const infrai = {
  queue: {
    create: (name: string) =>
      request<Record<string, unknown>>("/v1/queue/create", { name }),
    publish: <T>(queue: string, payload: T, idempotencyKey: string) =>
      request<Record<string, unknown>>("/v1/queue/publish", {
        queue,
        payload,
        idempotency_key: idempotencyKey,
      }),
    consume: <T>(queue: string, maxMessages: number, visibilityTimeout: number) =>
      request<{ messages?: QueueMessage<T>[] }>("/v1/queue/consume", {
        queue,
        max_messages: maxMessages,
        visibility_timeout: visibilityTimeout,
      }),
    ack: (queue: string, messageId: string) =>
      request<Record<string, unknown>>("/v1/queue/ack", {
        queue,
        message_id: messageId,
      }),
  },
};
