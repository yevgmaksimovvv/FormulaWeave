export function preview(item, core, budget) {
  const { omml, text } = item;
  let mathml = null;
  const warnings = [];
  try {
    if (core?.parseFormula && core?.serializeFormula) {
      const input = core.parseFormula(omml, 'omml');
      warnings.push(...input.warnings);
      const output = core.serializeFormula(input.tree, 'mathml');
      warnings.push(...output.warnings);
      mathml = output.text;
    } else warnings.push('Для предварительного просмотра MathML нужен редактор формул.');
  } catch {
    warnings.push('Предпросмотр недоступен. Проверьте исходную разметку формулы.');
  }
  budget.units += omml.length + text.length + (mathml?.length ?? 0);
  for (const warning of warnings) budget.units += warning.length;
  return Object.freeze({ omml, mathml, text, warnings: Object.freeze(warnings) });
}

// Formula ordinals are stable across a checked transaction and its redo.
// Keep only the two immutable views per ordinal. The applied review should
// never retain search hits, patches, a plan or the previous XML tree.
export function reviewPlan(plan) {
  const views = [];
  for (const { item, before, after } of plan.changes) {
    const at = item.ordinal * 2;
    views[at] = before;
    views[at + 1] = after;
  }
  return {
    total: plan.total, styled: !!plan.changes[0]?.after.color,
    has: hit => !!views[hit.ordinal * 2],
    comparison({ ordinal, objectId }) {
      const before = views[ordinal * 2];
      if (before) return Object.freeze({ objectId, before, after: views[ordinal * 2 + 1] });
    },
  };
}
