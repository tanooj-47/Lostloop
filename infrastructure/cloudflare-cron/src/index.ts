export interface CronEnv {
  API_BASE_URL: string;
  INTERNAL_CRON_SECRET: string;
  DRAIN_TIMEOUT_MS?: string;
}

export interface ScheduledEventLike {
  cron: string;
  scheduledTime: number;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export async function triggerApiDrain(
  event: ScheduledEventLike,
  env: CronEnv,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; body?: unknown }> {
  const baseUrl = env.API_BASE_URL?.trim().replace(/\/$/, "");
  const secret = env.INTERNAL_CRON_SECRET?.trim();

  if (!baseUrl) {
    throw new Error("API_BASE_URL is not configured");
  }
  if (!secret) {
    throw new Error("INTERNAL_CRON_SECRET is not configured");
  }

  const timeoutMs = Math.max(5_000, Math.min(55_000, Number(env.DRAIN_TIMEOUT_MS ?? 25_000) || 25_000));
  const endpoint = `${baseUrl}/api/v1/internal/cron/drain`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
        "X-Cron-Schedule": event.cron,
        "X-Cron-Scheduled-Time": new Date(event.scheduledTime).toISOString(),
      },
      signal: controller.signal,
    });

    const text = await res.text().catch(() => "");
    let parsed: unknown = undefined;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = text.slice(0, 200);
    }

    if (!res.ok) {
      throw new Error(`Cron drain failed with HTTP ${res.status}`);
    }

    console.log(
      JSON.stringify({
        msg: "LostLoop cron drain succeeded",
        cron: event.cron,
        status: res.status,
        data: (parsed as { data?: unknown })?.data ?? null,
      }),
    );
    return { ok: true, status: res.status, body: parsed };
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Unknown cron error";
    console.error(
      JSON.stringify({
        msg: "LostLoop cron drain failed",
        cron: event.cron,
        error: detail,
      }),
    );
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async scheduled(
    event: ScheduledEventLike,
    env: CronEnv,
    ctx: ExecutionContextLike,
  ): Promise<void> {
    ctx.waitUntil(triggerApiDrain(event, env));
  },
};
