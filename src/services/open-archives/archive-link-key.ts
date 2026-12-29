/** @fileoverview Recognize Open Archives record links without following the supplied URL. */
const hosts = new Set(['openarch.nl', 'openarchieven.nl', 'openarchieven.be', 'openarchieven.eu']);

/** Shared by biography citation detection and direct reads. Identifier case matters to the API. */
export function archiveLinkKey(url: URL): string | undefined {
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username ||
    url.password ||
    !hosts.has(url.hostname.replace(/^www\./u, ''))
  )
    return;
  const parts = url.pathname.split('/');
  while (parts.at(-1) === '') parts.pop();
  const [, path, language] = parts;
  if (!path || parts.length > 3) return;
  if (path.toLowerCase() === 'show.php') {
    if (language !== undefined) return;
    const archives = url.searchParams.getAll('archive');
    const ids = url.searchParams.getAll('identifier');
    if (archives.length !== 1 || ids.length !== 1) return;
    const archive = archives[0]?.trim();
    const id = ids[0]?.trim();
    if (archive && id && /^[a-z0-9_-]+$/iu.test(archive) && /^[a-z0-9._~-]+$/iu.test(id))
      return `${archive}:${id}`;
    return;
  }
  if (language !== undefined && !['nl', 'en', 'de', 'fr'].includes(language.toLowerCase())) return;
  // The publisher also percent-encodes the separator. Decode exactly one segment once.
  try {
    const key = decodeURIComponent(path);
    return /^[a-z0-9_-]+:[a-z0-9._~-]+$/iu.test(key) ? key : undefined;
  } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
}
