// Since autumn 2026 Google sends the links of its results through its own redirect
// (https://google.com/goto?url=CAES…), and DataForSEO passes that on: a result arrives with domain "google.com"
// and a link that is Google's address for one session. The site is then only in the breadcrumb
// ("https://www.forbes.com › Advisor › Retirement") or the website name. `organicSite` gives the site of a
// result whatever its shape; behind the redirect the page itself is not known (url: '').

const str = (v) => (v == null ? '' : String(v))

/** True for a link that is Google's redirect, not the page it leads to. */
export function isGoto(url) {
  const u = str(url).trim()
  return /^https?:\/\/(www\.)?google\.[a-z.]{2,12}\/goto\?/i.test(u) || /^\/goto\?/i.test(u)
}

/** The host of a link or bare host, lower case, without "www."; '' when there is none with a dot. */
function hostOf(value) {
  const v = str(value).trim().toLowerCase()
  if (!v || /\s/.test(v)) return ''
  try {
    const h = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(v) ? v : `https://${v}`).hostname.replace(/^www\./, '')
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? h : ''
  } catch {
    return ''
  }
}

/**
 * The site and page of one result (an organic item, or a reference of an AI overview).
 * @returns {{ domain: string, url: string, approx: boolean }} `approx`: the site was read from the breadcrumb
 *   or the website name, and the page is not known.
 */
export function organicSite(item) {
  const url = str(item?.url).trim()
  if (url && !isGoto(url)) {
    const own = hostOf(item?.domain)
    return { domain: own && !/^google\./.test(own) ? own : hostOf(url), url, approx: false }
  }
  // Behind the redirect: the first part of the breadcrumb is the site as Google shows it.
  const crumb = str(item?.breadcrumb).split(/\s*[›>»]\s*/)[0]
  const domain = hostOf(crumb) || hostOf(item?.website_name) || hostOf(item?.source) || ''
  return { domain, url: '', approx: true }
}
