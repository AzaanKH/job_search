// Greenhouse (and some custom boards) send markup entity-escaped:
// "&lt;p&gt;Hello&lt;/p&gt;". Unescape it first so the tags get stripped
// instead of surviving as literal text.
const ESCAPED_TAG = /&lt;\/?[a-z][a-z0-9]*(?:\s[^&]*?)?\/?&gt;/i;

function unescapeMarkup(html: string) {
  return html
    .replace(/&amp;(?=(?:lt|gt|quot|amp|nbsp|#\d+|#x[0-9a-f]+);)/gi, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"');
}

export function htmlToText(html: string) {
  const markup = ESCAPED_TAG.test(html) ? unescapeMarkup(html) : html;
  return markup
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/ /g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}
