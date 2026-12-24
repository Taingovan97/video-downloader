// Recognizes YouTube videos by the ID in the address of the page or frame. What the player loads does not matter.
const HOSTS = ['youtube.com', 'youtube-nocookie.com']

const siteOf = (address: string): URL | null => {
  let u: URL
  try { u = new URL(address) } catch { return null }
  return /^https?:$/.test(u.protocol) && HOSTS.some(h => u.hostname === h || u.hostname.endsWith(`.${h}`)) ? u : null
}
export const isProviderPage = (address: string): boolean => siteOf(address) !== null

/** One address per video for watch pages, Shorts and embedded players, or null for any other page. */
export function providerVideo(address: string): string | null {
  const u = siteOf(address)
  if (!u) return null
  const id = u.pathname === '/watch' ? u.searchParams.get('v') : /^\/(?:shorts|embed|live)\/([^/]+)\/?$/.exec(u.pathname)?.[1]
  return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null
}

/** Page titles end with the site's name and may start with a count of notifications. */
export const cleanTitle = (title: string): string =>
  title === 'YouTube' ? '' : title.endsWith(' - YouTube') ? title.slice(0, -10).replace(/^\(\d+\+?\) /, '') : title
