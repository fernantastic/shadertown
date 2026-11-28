const videoExportEndpoint = "/api/admin/showcase/video-export";

async function checkUploadResponse(response: Response): Promise<Response> {
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    throw new Error(details?.error ?? `R2 request failed (${response.status})`);
  }
  return response;
}

export async function checkVideoExportStorage(signal: AbortSignal): Promise<void> {
  const response = await fetch(videoExportEndpoint, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  await checkUploadResponse(response);
  if (response.status !== 204) throw new Error("Video export storage is unavailable");
}

export async function uploadVideoExport(
  blob: Blob,
  filename: string,
  batch: string,
  progress: (bytes: number, total: number) => void,
  signal: AbortSignal,
): Promise<void> {
  if (!blob.size) throw new Error("Video export is empty");
  const query = new URLSearchParams({ filename, batch });
  const send = async (method: string, body?: BodyInit, requestSignal = signal) => {
    const response = await fetch(`${videoExportEndpoint}?${query}`, {
      method,
      body,
      signal: AbortSignal.any([requestSignal, AbortSignal.timeout(120_000)]),
    });
    return checkUploadResponse(response);
  };
  signal.throwIfAborted();
  const { uploadId } = await (await send("POST", undefined, AbortSignal.timeout(15_000))).json();
  query.set("uploadId", uploadId);
  try {
    const parts: Array<{ partNumber: number; etag: string }> = [];
    const partSize = 8 * 1024 * 1024;
    for (let offset = 0; offset < blob.size; offset += partSize) {
      const end = Math.min(offset + partSize, blob.size);
      query.set("part", String(parts.length + 1));
      const response = await send("PUT", blob.slice(offset, end));
      parts.push(await response.json());
      progress(end, blob.size);
    }
    query.delete("part");
    await send("POST", JSON.stringify(parts));
  } catch (cause) {
    await send("DELETE", undefined, AbortSignal.timeout(15_000)).catch(() => {});
    throw cause;
  }
}
