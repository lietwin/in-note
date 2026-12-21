import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanUrl, pageKey, hostnameOf } from '../extension/lib/url.js';

test('cleanUrl removes tracking parameters and keeps the others byte for byte', () => {
  assert.equal(
    cleanUrl('https://e.org/a?utm_source=x&id=7&UTM_Medium=y&q=a+b%20c&fbclid=1&gclid=2&mc_cid=3&mc_eid=4&igshid=5'),
    'https://e.org/a?id=7&q=a+b%20c',
  );
  assert.equal(cleanUrl('https://e.org/a?utm_source=x'), 'https://e.org/a');
});

test('cleanUrl keeps #section and drops text-fragment directives', () => {
  assert.equal(cleanUrl('https://e.org/a#results'), 'https://e.org/a#results');
  assert.equal(cleanUrl('https://e.org/a#results:~:text=sea%20level'), 'https://e.org/a#results');
  assert.equal(cleanUrl('https://e.org/a#:~:text=sea'), 'https://e.org/a');
});

test('cleanUrl percent-encodes parentheses (Wikipedia)', () => {
  assert.equal(
    cleanUrl('https://en.wikipedia.org/wiki/Mercury_(planet)'),
    'https://en.wikipedia.org/wiki/Mercury_%28planet%29',
  );
});

test('cleanUrl keeps file and other schemes', () => {
  assert.equal(cleanUrl('file:///Users/me/notes (1).html'), 'file:///Users/me/notes %281%29.html');
});

test('cleanUrl rejects empty input', () => {
  assert.throws(() => cleanUrl(''), TypeError);
  assert.throws(() => cleanUrl(undefined), TypeError);
});

test('pageKey ignores tracking parameters and anchors', () => {
  const key = pageKey('https://e.org/a?id=7');
  assert.equal(pageKey('https://e.org/a?id=7&utm_source=x#part'), key);
  assert.equal(pageKey('https://e.org/a?utm_campaign=y&id=7'), key);
});

test('hostnameOf falls back to the address', () => {
  assert.equal(hostnameOf('https://www.e.org/a'), 'www.e.org');
  assert.equal(hostnameOf('not a url'), 'not a url');
});
