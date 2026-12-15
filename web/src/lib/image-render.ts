/** Escape text for use in an HTML attribute or text node. */
export function escapeHtml(value: string): string {
  return (value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Wrap a rendered <img> in a figure with a download link.
 * The src is escaped, so a data URL or a model-provided URL cannot inject HTML.
 */
export function renderImageFigure(imgHtml: string, src: string, filename = 'hysa-image'): string {
  const safeSrc = escapeHtml(src);
  const safeName = escapeHtml(filename);
  return [
    '<figure class="msg-image-figure" dir="auto">',
    imgHtml,
    '<figcaption class="msg-image-actions">',
    `<a class="msg-image-download" href="${safeSrc}" download="${safeName}">تحميل الصورة</a>`,
    '<span class="msg-image-hint">اضغط على الصورة للتكبير</span>',
    '</figcaption>',
    '</figure>',
  ].join('');
}
