export function sketchFrameSize(width: number, height: number, aspect: number | null, pixelRatio: number): { width: number; height: number } {
  const availableWidth = Math.max(1, Math.round(width * pixelRatio));
  const availableHeight = Math.max(1, Math.round(height * pixelRatio));
  if (!aspect || !Number.isFinite(aspect) || aspect <= 0) return { width: availableWidth, height: availableHeight };
  const frameWidth = Math.max(1, Math.min(availableWidth, Math.round(availableHeight * aspect)));
  return { width: frameWidth, height: Math.max(1, Math.round(frameWidth / aspect)) };
}
