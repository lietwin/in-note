// Page-side helper, injected on demand (activeTab) after anchor.js.
// Publishes globalThis.__inNoteAgent in the extension's isolated world.
(() => {
  if (globalThis.__inNoteAgent) return;

  const HIGHLIGHT_NAME = 'in-note';
  const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'TEMPLATE']);
  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', '']);

  // Flat text of the page's light DOM, with each text node's start offset.
  function buildIndex() {
    const nodes = [];
    const starts = [];
    let text = '';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement && SKIPPED_TAGS.has(node.parentElement.tagName)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      nodes.push(node);
      starts.push(text.length);
      text += node.data;
    }
    return { nodes, starts, text };
  }

  function rangeToOffsets(index, range) {
    let start = -1;
    let end = -1;
    index.nodes.forEach((node, i) => {
      if (!range.intersectsNode(node)) return;
      const nodeStart = index.starts[i] + (node === range.startContainer ? range.startOffset : 0);
      if (start < 0) start = nodeStart;
      end = index.starts[i] + (node === range.endContainer ? range.endOffset : node.data.length);
    });
    return start < 0 || end <= start ? null : { start, end };
  }

  function pointAt(index, offset, isEnd) {
    for (let i = 0; i < index.nodes.length; i++) {
      const s = index.starts[i];
      const e = s + index.nodes[i].data.length;
      if (isEnd ? offset > s && offset <= e : offset >= s && offset < e) return [index.nodes[i], offset - s];
    }
    throw new RangeError(`pointAt: offset ${offset} is outside the page text`);
  }

  function offsetsToRange(index, start, end) {
    const range = document.createRange();
    range.setStart(...pointAt(index, start, false));
    range.setEnd(...pointAt(index, end, true));
    return range;
  }

  function getSelectionInfo() {
    const base = { href: location.href, title: document.title };
    const el = document.activeElement;
    const isTextField =
      el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && TEXT_INPUT_TYPES.has(el.type)));
    if (isTextField && el.selectionStart !== el.selectionEnd) {
      return { ...base, text: el.value.slice(el.selectionStart, el.selectionEnd), inField: true };
    }
    const selection = getSelection();
    return { ...base, text: selection ? selection.toString() : '', inField: false };
  }

  function captureQuote() {
    const selection = getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return { error: 'no-selection' };
    const index = buildIndex();
    const offsets = rangeToOffsets(index, selection.getRangeAt(0));
    if (!offsets) return { error: 'not-in-page-text' };
    return { quote: globalThis.InNoteAnchor.buildQuote(index.text, offsets.start, offsets.end) };
  }

  function paint(quotes) {
    if (!('highlights' in CSS)) return { error: 'css-highlight-api-missing' };
    const index = buildIndex();
    const ranges = [];
    let missed = 0;
    for (const quote of quotes) {
      const hit = globalThis.InNoteAnchor.locate(index.text, quote);
      if (hit) ranges.push(offsetsToRange(index, hit.start, hit.end));
      else missed++;
    }
    CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(...ranges));
    return { placed: ranges.length, missed };
  }

  // For the test harness: what is currently painted.
  function describePainted() {
    const highlight = CSS.highlights.get(HIGHLIGHT_NAME);
    if (!highlight) return [];
    return [...highlight].map((range) => ({
      text: range.toString(),
      collapsed: range.collapsed,
      parentId: range.startContainer.parentElement?.id ?? null,
    }));
  }

  globalThis.__inNoteAgent = Object.freeze({ getSelectionInfo, captureQuote, paint, describePainted });
})();
