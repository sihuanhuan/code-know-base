// Normalize only local line anchors. External links must never inherit a snapshot.
export function codeLink(url: string) {
  if (url.startsWith("/code?")) return url;
  const match = /^([^:/?#][^:?#]*)#L(\d+)(?:-L?(\d+))?$/.exec(url);
  if (!match) return;
  try {
    return (
      "/code?" +
      new URLSearchParams({
        path: decodeURIComponent(match[1]).replace(/^\.\//, ""),
        line: match[2],
        endLine: match[3] ?? match[2],
      })
    );
  } catch {
    return;
  }
}
