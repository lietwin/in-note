// Address cleaning for cites and highlight storage (SPEC §5.2 URL rules, §5.3).

const TRACKING_KEYS = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid', 'igshid']);

function isTrackingKey(key) {
  const lower = key.toLowerCase();
  return lower.startsWith('utm_') || TRACKING_KEYS.has(lower);
}

function decodeKey(segment) {
  const raw = segment.split('=')[0].replace(/\+/g, ' ');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The address to cite: tracking parameters and text-fragment directives removed, other
 * parameters kept byte for byte, "(" and ")" percent-encoded so the cite's closing
 * parenthesis is unambiguous.
 */
export function cleanUrl(href) {
  if (typeof href !== 'string' || !href) throw new TypeError('cleanUrl: expected a non-empty string');
  let rest = href;
  let hash = '';
  const hashAt = rest.indexOf('#');
  if (hashAt !== -1) {
    hash = rest.slice(hashAt);
    rest = rest.slice(0, hashAt);
  }
  const directiveAt = hash.indexOf(':~:');
  if (directiveAt !== -1) hash = hash.slice(0, directiveAt);
  if (hash === '#') hash = '';

  let query = '';
  const queryAt = rest.indexOf('?');
  if (queryAt !== -1) {
    const kept = rest
      .slice(queryAt + 1)
      .split('&')
      .filter((segment) => segment && !isTrackingKey(decodeKey(segment)));
    query = kept.length ? `?${kept.join('&')}` : '';
    rest = rest.slice(0, queryAt);
  }
  return `${rest}${query}${hash}`.replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/** Storage key for a page's highlights: the cleaned address without its #anchor. */
export function pageKey(href) {
  const clean = cleanUrl(href);
  const hashAt = clean.indexOf('#');
  return hashAt === -1 ? clean : clean.slice(0, hashAt);
}

/** Hostname for titles of pages without one; the whole address if it has no host. */
export function hostnameOf(href) {
  try {
    return new URL(href).hostname || href;
  } catch {
    return href;
  }
}
