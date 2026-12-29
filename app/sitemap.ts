import type { MetadataRoute } from 'next'

export default function sitemap(): MetadataRoute.Sitemap {
  return ['', '/hearth', '/report', '/demo', '/terms', '/risk'].map((path) => ({
    url: `https://ashem.xyz${path}`,
  }))
}
