// Finds a saved highlight again in a page's text. Injected into pages as a classic
// script, so no import/export: it publishes globalThis.InNoteAnchor.
(() => {
  if (globalThis.InNoteAnchor) return;

  const CONTEXT = 32;

  function buildQuote(text, start, end, context = CONTEXT) {
    if (!(start >= 0 && end > start && end <= text.length)) {
      throw new RangeError(`buildQuote: bad offsets ${start}..${end} for length ${text.length}`);
    }
    return {
      exact: text.slice(start, end),
      prefix: text.slice(Math.max(0, start - context), start),
      suffix: text.slice(end, end + context),
      startHint: start,
    };
  }

  function commonPrefixLength(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i;
  }

  function commonSuffixLength(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
    return i;
  }

  /** Exact match only. Ties between repeats are broken by surrounding text, then by the position hint. */
  function locate(text, quote) {
    const { exact, prefix = '', suffix = '', startHint } = quote;
    if (!exact) return null;
    let best = null;
    for (let i = text.indexOf(exact); i !== -1; i = text.indexOf(exact, i + 1)) {
      const before = text.slice(Math.max(0, i - prefix.length), i);
      const after = text.slice(i + exact.length, i + exact.length + suffix.length);
      const score = commonSuffixLength(before, prefix) + commonPrefixLength(after, suffix);
      const distance = typeof startHint === 'number' ? Math.abs(i - startHint) : 0;
      if (!best || score > best.score || (score === best.score && distance < best.distance)) {
        best = { start: i, end: i + exact.length, score, distance };
      }
    }
    return best && { start: best.start, end: best.end };
  }

  globalThis.InNoteAnchor = Object.freeze({ buildQuote, locate });
})();
