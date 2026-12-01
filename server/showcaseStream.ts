export interface StreamEnvironment {
  STREAM_ACCOUNT_ID?: string;
  STREAM_API_TOKEN?: string;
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
