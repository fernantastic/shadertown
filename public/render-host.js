async function renderDemo(job) {
  const frame = document.createElement("iframe");
  const blob = await new Promise((resolve, reject) => {
    const listener = event => {
      if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
      const data = event.data;
      if (data.type === "showcase-export-ready" && data.run === job.lease) {
        const override = Number(job.aspect);
        const aspect = Number.isFinite(override) && override > 0 ? override : Number.isFinite(data.aspect) && data.aspect > 0 ? data.aspect : 16 / 9;
        const width = Math.max(2, Math.min(1920, Math.round(1080 * aspect / 2) * 2));
        const height = Math.max(2, Math.min(1080, Math.round(width / aspect / 2) * 2));
        frame.contentWindow.postMessage({
          type: "showcase-export-video", requestId: job.lease,
          settings: { width, height, fps: 60, length: data.length,
            bitrate: 40000000, audioBitrate: 192000, audioFormat: "aac", fullRes: true,
            videoFormat: "mp4", format: "mp4", overrideAspect: true, crop: "cover", referenceAspect: aspect }
        }, location.origin);
      }
      if (data.type === "showcase-export-load-error" || data.type === "showcase-export-error") reject(new Error(data.message));
      if (data.requestId !== job.lease) return;
      if (data.type === "showcase-export-progress") window.renderProgress = { frame: data.frame, total: data.total };
      if (data.type === "showcase-export-result") resolve(data.blob);
    };
    window.addEventListener("message", listener);
    frame.src = "/demo/" + encodeURIComponent(job.demo_id) + "?" + new URLSearchParams({
      kiosk: "", public: "render." + job.lease, showcaseExport: job.lease, ...(job.quality != null ? { quality: job.quality } : {})
    });
    document.body.append(frame);
  });
  if (!blob.size || await blob.slice(4, 8).text() !== "ftyp") throw new Error("Invalid MP4");
  const query = new URLSearchParams();
  const send = async (method, body) => {
    const response = await fetch("/api/showcase-render-upload?" + query, {
      method, body, headers: { Authorization: "Bearer " + job.lease }
    });
    if (!response.ok) throw new Error("Export upload failed (" + response.status + ")");
    return response;
  };
  const { uploadId } = await (await send("POST")).json();
  query.set("uploadId", uploadId);
  try {
    const parts = [];
    const size = 8 * 1024 * 1024;
    for (let offset = 0; offset < blob.size; offset += size) {
      query.set("part", String(parts.length + 1));
      parts.push(await (await send("PUT", blob.slice(offset, offset + size))).json());
    }
    await send("POST", JSON.stringify(parts));
  } catch (error) {
    await send("DELETE").catch(() => {});
    throw error;
  }
}
