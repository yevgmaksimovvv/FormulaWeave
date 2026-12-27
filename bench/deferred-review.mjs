import { preview as checked } from '../src/docx/review.js';

// Experimental alternative only. The serializer itself can warn, so the
// first pass is mandatory. Discard its MathML and regenerate visible rows.
export function preview(item, core, budget) {
  const { omml, text, warnings } = checked(item, core, budget);
  return Object.freeze({
    omml, text, warnings,
    get mathml() { return checked({ omml, text }, core, { units: 0 }).mathml; },
  });
}
