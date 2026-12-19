/**
 * jsdom implements Range but not its layout APIs. CodeMirror measures text ranges
 * while drawing selections, so tests that mount the editor stub these out.
 */
export function stubRangeLayout(): void {
  const proto = Range.prototype as Range & {
    getClientRects?: () => DOMRectList;
    getBoundingClientRect?: () => DOMRect;
  };
  if (typeof proto.getClientRects !== 'function') {
    proto.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (typeof proto.getBoundingClientRect !== 'function') {
    proto.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
}
