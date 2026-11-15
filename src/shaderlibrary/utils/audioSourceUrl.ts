export function audioSourceUrl(source: string): string {
  return source.replace(/^(https?:\/\/)drive\.google\.com\/file\/d\/([^/?#]+).*$/i, "$1drive.google.com/uc?export=download&id=$2");
}
