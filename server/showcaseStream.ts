export interface StreamEnvironment {
  STREAM_ACCOUNT_ID?: string;
  STREAM_API_TOKEN?: string;
  STREAM_CUSTOMER_HOST?: string;
}

export function streamCustomerHost(env: StreamEnvironment): string | undefined {
  const host = env.STREAM_CUSTOMER_HOST;
  if (host && /^customer-[a-z0-9]+\.cloudflarestream\.com$/i.test(host) && env.STREAM_API_TOKEN && env.STREAM_ACCOUNT_ID) return host;
}

export async function streamRequest<T>(env: StreamEnvironment, path: string, method = "GET", data?: object): Promise<T> {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.STREAM_ACCOUNT_ID}/stream/${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.STREAM_API_TOKEN}`, "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json<{ success: boolean; result: T }>();
  if (!response.ok || !result.success) throw new Error(`Cloudflare Stream ${method} failed (${response.status})`);
  return result.result;
}
