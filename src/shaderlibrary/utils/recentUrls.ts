export function createRecentUrls(storageKey: string, limit = 25) {
  let urls: string[] = [];
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(stored)) urls = stored.filter((url): url is string => typeof url === "string" && /^https?:\/\//i.test(url)).slice(0, limit);
  } catch { }
  const save = () => { try { localStorage.setItem(storageKey, JSON.stringify(urls)); } catch { } };
  return {
    get: (): readonly string[] => urls,
    remember(url: string) {
      if (!/^https?:\/\//i.test(url)) return;
      urls = [url, ...urls.filter(recent => recent !== url)].slice(0, limit);
      save();
    },
    forget(url: string) {
      urls = urls.filter(recent => recent !== url);
      save();
    },
  };
}
