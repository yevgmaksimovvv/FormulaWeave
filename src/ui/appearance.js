export { appearanceSnapshot, decorate, retainSingleStyle, withAppearance } from '../session/appearance.js';
export { fromField, toField } from '../session/dialect.js';

export function installFieldAppearance(field) {
  // MathLive's public content part contains glyphs with their own font and
  // color declarations. Scope this override to the one editor shadow tree.
  // Leave the size fonts of radical signs, stretchy delimiters and sums alone.
  // Match actual atoms. Composite signs such as ≠ use private glyphs under
  // a parent atom and require the original math font for those components.
  const glyphs = '.ML__mathit,.ML__cmr,.ML__mathbf,.ML__mathbfit,.ML__bb,.ML__cal,.ML__script,.ML__frak,.ML__sans,.ML__tt';
  const sheet = document.createElement('style');
  sheet.textContent = `
    :host([data-fw-color]) .ML__base, :host([data-fw-color]) .ML__base span {
      color:var(--fw-color)!important;
    }
    :host([data-fw-face]) .ML__base [data-atom-id]:is(${glyphs},.ML__text,.ML__ams) {
      font-weight:var(--fw-weight)!important;
      font-style:var(--fw-slant)!important;
    }
    :host([data-fw-face]) .ML__base [data-atom-id]:is(${glyphs}) {
      font-family:KaTeX_Main,"Cambria Math",serif!important;
    }
    @media (forced-colors:active) {
      :host .ML__container {
        --_caret-color:CanvasText;
        --_placeholder-color:CanvasText;
        --_selection-color:HighlightText;
        --_selection-background-color:Highlight;
      }
      :host .ML__base {--fw-color:CanvasText}
      :host .ML__base, :host .ML__base span {color:CanvasText!important}
      :host .ML__frac-line::after, :host .ML__sqrt-line::before, :host .ML__sqrt-line::after {
        background:currentColor!important;
      }
      :host(:focus) .ML__selection {forced-color-adjust:none;background:Highlight!important}
      :host(:focus) .ML__base .ML__selected, :host(:focus) .ML__base .ML__selected span {
        color:HighlightText!important;
      }
    }
  `;
  field.shadowRoot.append(sheet);
  return appearance => {
    const {variant, color} = appearance ?? {};
    field.toggleAttribute('data-fw-face', !!variant);
    field.toggleAttribute('data-fw-color', !!color);
    field.style.setProperty('--fw-color', color ?? '');
    field.style.setProperty('--fw-slant', variant?.includes('italic') ? 'italic' : 'normal');
    field.style.setProperty('--fw-weight', variant?.includes('bold') ? '700' : '400');
  };
}
