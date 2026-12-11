import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORDMARKS, matchWordmark, applyWordmark } from '../src/wordmarks.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fakeNode() {
  const classes = new Set();
  const attrs = new Map();
  const styles = new Map();
  return {
    textContent: '',
    classes, attrs, styles,
    classList: {
      toggle(name, on) { if (on ?? !classes.has(name)) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    removeAttribute(name) { attrs.delete(name); },
    style: {
      setProperty(name, value) { styles.set(name, String(value)); },
      removeProperty(name) { styles.delete(name); },
      getPropertyValue(name) { return styles.get(name) || ''; },
    },
  };
}

test('wordmark matcher activates only on canonical titles and falls back cleanly for edited copy', () => {
  assert.equal(matchWordmark('しらつめ', ['shiratsumeHero']).key, 'shiratsume-hero');
  assert.equal(matchWordmark('しらつめ', ['shiratsume']).key, 'shiratsume');
  assert.equal(matchWordmark(' 超级相册 ', ['albumZh', 'albumJa']).key, 'album-zh');
  assert.equal(matchWordmark('超アルバム', ['albumZh', 'albumJa']).key, 'album-ja');
  assert.equal(matchWordmark('Amubis', ['amubis']).key, 'amubis');
  assert.equal(matchWordmark('新的相册标题', ['albumZh', 'albumJa']), null);
  assert.equal(matchWordmark('第二模型', ['shiratsumeHero', 'shiratsume']), null);
  assert.equal(matchWordmark('名前', ['amubis']), null);
});

test('applyWordmark preserves real textContent while toggling vector styling and disabled fallback', () => {
  const node = fakeNode();
  const first = applyWordmark(node, '超级相册', { allowed: ['albumZh', 'albumJa'] });
  assert.equal(first.key, 'album-zh');
  assert.equal(node.textContent, '超级相册');
  assert.equal(node.classList.contains('has-wordmark'), true);
  assert.equal(node.getAttribute('data-wordmark'), 'album-zh');
  assert.ok(Number(node.style.getPropertyValue('--wordmark-aspect')) > 2);

  // Disabled state (e.g. second placeholder model) clears wordmark attributes while keeping text.
  const disabled = applyWordmark(node, 'しらつめ', { allowed: ['shiratsume'], enabled: false });
  assert.equal(disabled, null);
  assert.equal(node.textContent, 'しらつめ');
  assert.equal(node.classList.contains('has-wordmark'), false);
  assert.equal(node.getAttribute('data-wordmark'), null);
  assert.equal(node.style.getPropertyValue('--wordmark-aspect'), '');
});

test('every declared SVG wordmark asset exists, is well-formed SVG, and contains real vector paths', async () => {
  for (const spec of Object.values(WORDMARKS)) {
    const svg = await readFile(resolve(root, spec.url.replace(/^\.\//, '')), 'utf8');
    assert.ok(svg.startsWith('<svg '), `${spec.key} should be an SVG document`);
    assert.ok(svg.includes('viewBox='), `${spec.key} should declare a viewBox`);
    assert.ok(svg.includes('<path '), `${spec.key} should contain vector paths`);
    assert.ok(!/<script\b|<image\b|foreignObject/i.test(svg), `${spec.key} must stay pure static vector SVG`);
  }
});
