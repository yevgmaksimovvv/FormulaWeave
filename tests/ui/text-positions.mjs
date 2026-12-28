import assert from 'node:assert/strict';
import {parseFormula} from '../../src/core/index.js';

const tex=String.raw;
const tree=input=>parseFormula(input,'latex').tree;
const same=tex`\text{AB}`;
const changed=tex`\text{AvB}`;

export async function textPositions(browser,browserPage) {
  const ui=await browserPage(browser,1170,860,1,false,null,'text-positions');
  const {page,id,click,press,source,value,fill,writes,setTarget,shot,finish}=ui;
  await id('format').selectOption('latex');
  await setTarget('mathml');
  async function checkCopy(input) {
    const n=(await writes()).length;
    await click('copyAs');
    const copies=await writes();
    assert.equal(copies.length,n+1,input+' · '+await id('warning').innerText());
    assert.deepEqual(parseFormula(copies.at(-1),'mathml').tree,tree(input));
  }

  // The caret visits the outer label first, then the inner label, then
  // the base. Make sure a keypress cannot migrate to a different argument.
  async function edit(input,left,expected,image) {
    await fill(input);
    await press('Control+Enter','End',...Array(left).fill('ArrowLeft'));
    assert.equal(await id('editor').evaluate(field=>field.mode),'text',input);
    await page.keyboard.type('v');
    assert.deepEqual(tree(await value()),tree(expected),input+' in field');
    assert.deepEqual(tree(await source()),tree(expected),input+' in source');
    if(image) await shot(image);
    await checkCopy(expected);
    await press('Alt+1','Control+z');
    assert.deepEqual(tree(await source()),tree(input));
    await press('Control+y');
    assert.deepEqual(tree(await value()),tree(expected));
    await checkCopy(expected);
  }

  for(const [outer,inner] of [['overset','underset'],['underset','overset']]) {
    const pair=(a,b,c)=>`\\${outer}{${a}}{\\${inner}{${b}}{${c}}}`;
    const input=pair(same,same,'Z');
    await edit(input,2,pair(changed,same,'Z'),outer+'-outer');
    await edit(input,6,pair(same,changed,'Z'),outer+'-inner');
    await edit(pair(same,same,same),2,pair(changed,same,same));
    await edit(pair(same,same,same),6,pair(same,changed,same));
    await edit(pair(same,same,same),9,pair(same,same,changed),outer+'-base');
    await edit(pair(same,tex`\text{CD}`,'Z'),2,pair(changed,tex`\text{CD}`,'Z'));
    await edit(pair(same,'i',same),8,pair(same,'i',changed));
  }
  for(const [make,first,second] of [
    [(a,b)=>`Z_{${a}}^{${b}}`,5,2],[(a,b)=>`Z^{${a}}_{${b}}`,2,5],
    [(a,b)=>`\\sum_{${a}}^{${b}}Z`,6,3],[(a,b)=>`\\int_{${a}}^{${b}}Z`,6,3],
    [(a,b)=>`\\sqrt[${a}]{${b}}`,5,2],[(a,b)=>`\\frac{${a}}{${b}}`,5,2],
  ]) {
    const input=make(same,same);
    await edit(input,first,make(changed,same));
    await edit(input,second,make(same,changed));
  }

  async function requiresReview() {
    const n=(await writes()).length;
    await click('copyAs');
    assert.ok(await id('dialog').isVisible());
    assert.equal((await writes()).length,n);
    await press('Escape');
  }
  await fill(tex`\text{A€}\text{B}`);
  await press('Control+Enter','End');
  await page.keyboard.type('+z');
  const merged=await source();
  await requiresReview();
  await press('Alt+2','Control+a');
  await page.keyboard.insertText(merged);
  await requiresReview();
  // This is a partial replacement even though no text node survives.
  await press('Alt+2','Home');
  await id('source').evaluate(el=>el.setSelectionRange(0,el.value.lastIndexOf('+')));
  await page.keyboard.insertText('u');
  assert.equal(await source(),'u+z');
  await requiresReview();
  await press('Alt+2','Control+z');
  assert.equal(await source(),merged);
  await press('Control+a');
  await page.keyboard.insertText('x+2');
  await checkCopy('x+2');
  await press('Alt+2','Control+z');
  assert.equal(await source(),merged);
  await requiresReview();
  await press('Alt+2','Control+y');
  await checkCopy('x+2');
  await finish();
}
