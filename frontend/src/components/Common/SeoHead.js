import { useEffect } from 'react';
import { trackPageView } from '../../utils/analytics';

const SITE_ORIGIN = 'https://staytrack-nine.vercel.app';
const DEFAULT_IMAGE = `${SITE_ORIGIN}/og-preview.png`;

const upsertMeta = (attrName, attrValue, content) => {
  let tag = document.querySelector(`meta[${attrName}="${attrValue}"]`);
  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute(attrName, attrValue);
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', content);
};

/**
 * Updates per-page SEO metadata (<title> under 60 chars, unique description,
 * Open Graph preview tags, canonical URL, robots directive) and syncs GA4 page_view.
 */
function SeoHead({ title, description, path = '/', noindex = false }) {
  useEffect(() => {
    const safeTitle = String(title || 'StayTrack Hostel Portal').slice(0, 60);
    const fullUrl = `${SITE_ORIGIN}${path}`;

    document.title = safeTitle;
    upsertMeta('name', 'description', description);
    upsertMeta('name', 'robots', noindex ? 'noindex, nofollow' : 'index, follow');

    upsertMeta('property', 'og:title', safeTitle);
    upsertMeta('property', 'og:description', description);
    upsertMeta('property', 'og:url', fullUrl);
    upsertMeta('property', 'og:image', DEFAULT_IMAGE);

    upsertMeta('name', 'twitter:title', safeTitle);
    upsertMeta('name', 'twitter:description', description);
    upsertMeta('name', 'twitter:image', DEFAULT_IMAGE);

    let canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.setAttribute('rel', 'canonical');
      document.head.appendChild(canonical);
    }
    canonical.setAttribute('href', fullUrl);

    trackPageView(path, safeTitle);
  }, [title, description, path, noindex]);

  return null;
}

export default SeoHead;
