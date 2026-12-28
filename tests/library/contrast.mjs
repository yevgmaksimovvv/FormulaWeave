import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseFormula} from '../../src/core/index.js';

const evidence = process.env.FORMULAWEAVE_EVIDENCE;
const rgb = value => value.match(/\d+/g).slice(0, 3).map(Number);
function luminance(value) {
  const [r,g,b] = rgb(value).map(v => v/255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
  return .2126*r + .7152*g + .0722*b;
}
function contrast(a, b) {
  const [lo, hi] = [luminance(a), luminance(b)].sort((x,y) => x-y);
  return (hi+.05)/(lo+.05);
}

export async function palette(page) {
  return page.evaluate(() => {
    const values = {};
    for (const name of ['Canvas','CanvasText','ButtonFace','ButtonText','Highlight','HighlightText']) {
      const probe = document.createElement('span');
      probe.style.forcedColorAdjust = 'none';
      probe.style.color = name;
      document.body.append(probe);
      values[name] = getComputedStyle(probe).color;
      probe.remove();
    }
    return values;
  });
}

// Full-page captures can lose forced colors outside the emulated viewport.
// Inspect the actual painted pixels, including glyphs inside the shadow tree.
export async function painted(ui, name, selector, foreground) {
  const {page, find} = ui;
  const target = find(selector).first();
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const box = await target.boundingBox();
  assert.ok(box && box.width && box.height, name);
  const bytes = await page.screenshot({
    ...(evidence && {path:join(evidence, name + '.png')}), animations:'disabled', caret:'hide',
  });
  const matches = await page.evaluate(async ({png,box,ink}) => {
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const {data} = ctx.getImageData(box.x, box.y, Math.ceil(box.width), Math.ceil(box.height));
    let count = 0;
    for (let i=0; i<data.length; i+=4) {
      if (data[i+3] && ink.every((v,n) => Math.abs(v-data[i+n]) < 30)) count++;
    }
    return count;
  }, {png:bytes.toString('base64'), box, ink:rgb(foreground)});
  assert.ok(matches >= 2, name + ' missing foreground pixels');
}

export async function checkContrast(ui, colorScheme, width) {
  const {page, find, press} = ui;
  const name = 'forced-' + colorScheme + '-' + width;
  const source = '\\frac{\\sqrt{x+1}}{y-2}';
  const system = {colorScheme, forcedColors:'active'};
  const style = (selector, property, pseudo) => find(selector).first().evaluate(
    (node, [prop, part]) => getComputedStyle(node, part)[prop], [property,pseudo]);
  await page.setViewportSize({width,height:720});
  await page.emulateMedia(system);
  const colors = await palette(page);
  assert.equal(luminance(colors.Canvas) < .5, colorScheme === 'dark');
  assert.ok(contrast(colors.CanvasText,colors.Canvas) >= 4.5);
  assert.ok(contrast(colors.ButtonText,colors.ButtonFace) >= 4.5);
  assert.ok(contrast(colors.HighlightText,colors.Highlight) >= 4.5);
  assert.ok(contrast(colors.Highlight,colors.Canvas) >= 3);

  await press('Alt+3','ArrowDown','ArrowRight');
  assert.equal(await style('.structure path','stroke'), colors.ButtonText);
  assert.equal(await style('.structure text','fill'), colors.ButtonText);
  assert.equal(await style('.structure .slot','stroke'), colors.Highlight);
  assert.equal(await style('.structure .slot','fill'), colors.Canvas);
  assert.equal(await style('.picker .menu path','stroke'), colors.ButtonText);
  assert.equal(await style('.tabs [aria-selected=true]', 'borderBottomColor', '::after'), colors.Highlight);
  assert.equal(await style('#navigation [aria-current=page]', 'textDecorationLine'), 'underline');
  await painted(ui, name+'-tiles', '.tile:nth-child(2) .structure path', colors.ButtonText);
  await press('Alt+2');
  await page.keyboard.insertText(source);
  assert.equal(await style('.source-line','outlineColor'), colors.Highlight);
  assert.equal(await style('.source-line','outlineWidth'), '3px');
  assert.equal(await style('.format','outlineStyle'), 'solid');
  await painted(ui, name+'-source', '#source', colors.CanvasText);
  await press('Alt+3','ArrowDown','Tab');
  assert.ok(await find('#moreTemplates').evaluate(node => node === document.activeElement));
  await press('Tab','Tab','Tab');
  assert.ok(await find('#paletteSearch').evaluate(node => node === document.activeElement));
  await press('Tab');
  assert.ok(await find('.fw-style-toggle').evaluate(node => node === document.activeElement));
  await press('Space','Tab','ArrowRight','Enter','Tab','ArrowRight','Space');
  const blue = '[data-color="#245BBC"]';
  assert.equal(await find(blue).getAttribute('aria-pressed'), 'true');
  assert.equal(await style(blue,'outlineStyle'), 'dashed');
  assert.equal(await style('[data-variant=bold]', 'backgroundColor'), colors.Highlight);
  assert.equal(await style('[data-variant=bold] span', 'color'), colors.HighlightText);
  const chip = blue+' .fw-swatch';
  assert.ok(contrast(await style(chip,'backgroundColor'),await style(chip+' path','stroke')) >= 4.5);
  assert.match(await find('.fw-contrast-note').innerText(), /Синий/);
  await press('Control+z');
  assert.equal(await find(blue).getAttribute('aria-pressed'), 'false');
  await press('Control+y');
  assert.equal(await find(blue).getAttribute('aria-pressed'), 'true');
  const field = '#editor .ML__mathit';
  assert.equal(await style(field,'color'), colors.CanvasText);
  assert.equal(await style('#editor .ML__frac-line','backgroundColor','::after'), colors.CanvasText);
  assert.equal(await style('#editor .ML__sqrt-line','backgroundColor','::before'), colors.CanvasText);
  await painted(ui,name+'-style',field,colors.CanvasText);
  await press('Alt+1','Control+a');
  await find('#editor .ML__selection').first().waitFor();
  assert.equal(await style('#editor .ML__selection','backgroundColor'),colors.Highlight);
  assert.equal(await style(field,'color'),colors.HighlightText);
  await painted(ui,name+'-selected',field,colors.HighlightText);
  await press('ArrowRight','Alt+2');
  assert.equal(await style('.source-line','outlineColor'), colors.Highlight);
  assert.ok(await find('#warning').isVisible());
  await painted(ui,name+'-warning','#source',colors.CanvasText);

  await find('#format').selectOption('omml');
  const omml = await ui.source();
  assert.equal((omml.match(/w:color w:val="245BBC"/g) ?? []).length, 6);
  assert.equal((omml.match(/m:sty m:val="b"/g) ?? []).length, 6);
  await page.emulateMedia({forcedColors:'none',colorScheme:'light'});
  assert.equal(await style(field,'color'), 'rgb(36, 91, 188)');
  assert.ok(await find('.fw-contrast-note').isHidden());
  assert.equal(await ui.source(),omml);
  await page.emulateMedia(system);
  assert.equal(await style(field,'color'),colors.CanvasText);
  assert.equal(await ui.source(),omml);
  await find('.fw-save').focus();
  await press('Enter');
  await page.keyboard.insertText('Синяя дробь');
  assert.equal(await style('.fw-name input','outlineColor'), colors.Highlight);
  assert.equal(await style('.fw-dialog .fw-preview mi','color'), colors.CanvasText);
  await press('Enter');
  await find('.fw-dialog').waitFor({state:'hidden'});
  await find('[aria-controls=library]').focus();
  await press('Enter');
  await find('.fw-query input').focus();
  assert.equal(await style('.fw-query','outlineColor'), colors.Highlight);
  assert.equal(await style('#library .fw-preview mi','color'), colors.CanvasText);
  if (evidence) await find('#notification').waitFor({state:'hidden'});
  await painted(ui,name+'-preview','#library .fw-preview mi',colors.CanvasText);
  const picker = find('.fw-transfer button').last();
  await picker.focus();
  const download = page.waitForEvent('download');
  await press('Enter');
  const data = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  assert.deepEqual(data.items, [{name:'Синяя дробь', source, format:'latex', variant:'bold', color:'#245BBC'}]);

  await find('.fw-insert').focus();
  await press('Enter');
  await find('.fw-reset').focus();
  await press('Enter');
  assert.deepEqual(parseFormula(await ui.source(),'latex').tree,parseFormula(source,'latex').tree);
  assert.equal(await find(blue).getAttribute('aria-pressed'), 'false');
  await find('#format').selectOption('latex');
  const inline = '\\textcolor[HTML]{222D42}{x}';
  await ui.set(inline);
  // MathLive can replace the glyph between locator resolution and evaluation.
  // Wait only for the new expression. Capture even an empty color as a result.
  const sample = await page.waitForFunction(() => {
    const field = document.getElementById('editor');
    const glyphs = field.shadowRoot.querySelectorAll('.ML__mathit');
    if (glyphs.length !== 1 || !glyphs[0].isConnected || glyphs[0].textContent !== 'x') return;
    return {color:getComputedStyle(glyphs[0]).color};
  });
  const {color} = await sample.jsonValue();
  await sample.dispose();
  assert.equal(color, colors.CanvasText);
  assert.equal(await ui.source(),inline);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),width);
  console.log('Принудительные цвета, клавиатура и данные OK',colorScheme,width);
}
