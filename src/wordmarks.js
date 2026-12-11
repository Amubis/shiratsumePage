/** Custom SVG vector wordmarks for canonical primary-theme headings.
 * Customized admin copy or the placeholder second model automatically falls
 * back to the bundled text/display fonts without losing accessibility text.
 */
export const WORDMARKS = Object.freeze({
  shiratsumeHero: Object.freeze({ key: 'shiratsume-hero', text: 'しらつめ', url: './assets/titles/shiratsume-hero.svg', width: 616, height: 169.6, inkLeft: 0.091 }),
  shiratsume: Object.freeze({ key: 'shiratsume', text: 'しらつめ', url: './assets/titles/shiratsume.svg', width: 656, height: 214.4, inkLeft: 0.116 }),
  albumZh: Object.freeze({ key: 'album-zh', text: '超级相册', url: './assets/titles/album-zh.svg', width: 692, height: 223.3, inkLeft: 0.106 }),
  albumJa: Object.freeze({ key: 'album-ja', text: '超アルバム', url: './assets/titles/album-ja.svg', width: 692, height: 198.1, inkLeft: 0.104 }),
  amubis: Object.freeze({ key: 'amubis', text: 'Amubis', url: './assets/titles/amubis.svg', width: 376, height: 126.4, inkLeft: 0.017 }),
});

export function matchWordmark(text, allowed = Object.keys(WORDMARKS)) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  for (const id of allowed) {
    const spec = WORDMARKS[id];
    if (spec && spec.text === value) return spec;
  }
  return null;
}

export function applyWordmark(node, text, { allowed = Object.keys(WORDMARKS), enabled = true } = {}) {
  if (!node) return null;
  const value = String(text ?? '');
  node.textContent = value;
  const spec = enabled ? matchWordmark(value, allowed) : null;
  node.classList?.toggle('has-wordmark', Boolean(spec));
  if (spec) {
    node.setAttribute?.('data-wordmark', spec.key);
    node.style?.setProperty('--wordmark-aspect', (spec.width / spec.height).toFixed(4));
    node.style?.setProperty('--wordmark-ink-left', String(spec.inkLeft ?? 0));
  } else {
    node.removeAttribute?.('data-wordmark');
    node.style?.removeProperty?.('--wordmark-aspect');
    node.style?.removeProperty?.('--wordmark-ink-left');
  }
  return spec;
}
