import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';

export async function transformations(browser,browserPage) {
  const {page,id,click,press,source,fill,shot,finish}=await browserPage(browser,1140,820,1,false,null,'transformations');
  const lines=id('transformLines'), sign=id('transformSign'), format=id('format');
  const before='q_i=(a+b)^2';
  const rows=['x_i=(a+b)^2+c','y=\\frac{a}{b}+d','z_i^2=e+'+'f_j+'.repeat(42)+'g'];
  const tree=(text,kind='latex')=>parseFormula(text,kind).tree;
  const expected=mark=>tree('\\begin{aligned}'+rows.map((s,i)=>i===0 && mark==='+'?s.replace('+c','&+c'):s.replace(mark,'&'+mark)).join('\\\\')+'\\end{aligned}');
  const open=()=>click('transformations');
  const apply=()=>click('transformApply');
  await format.selectOption('latex');
  await fill(before);
  await open();
  await sign.selectOption('=');
  await lines.fill('x=y\nu');
  await apply();
  assert.ok((await id('transformError').innerText()).trim());
  assert.equal(await source(),before);
  await press('Escape');
  await open();
  await sign.selectOption('=');
  await lines.fill(rows[0]);
  await press('Control+End');
  for(const s of rows.slice(1)) {
    await press('Enter');
    await page.keyboard.insertText(s);
  }
  assert.equal(await lines.inputValue(),rows.join('\n'));
  await apply();
  const saved=await source();
  assert.deepEqual(tree(saved),expected('='));
  await page.waitForFunction(()=>{
    const root=document.querySelector('#editor').shadowRoot;
    const boxes=[...root.querySelectorAll('.ML__base *')]
      .filter(el=>!el.children.length && el.textContent.trim()==='=')
      .map(el=>el.getBoundingClientRect()).filter(r=>r.width && r.height);
    return boxes.length===3 && boxes.every(b=>Math.abs(b.x-boxes[0].x)<2) &&
      new Set(boxes.map(b=>Math.round(b.y))).size===3;
  });
  await shot('aligned');
  await press('Alt+2','Control+z');
  assert.equal(await source(),before);
  await press('Control+y');
  assert.equal(await source(),saved);
  await open();
  assert.equal(await sign.inputValue(),'manual');
  assert.equal((await lines.inputValue()).match(/&/g)?.length,3);
  await sign.selectOption('+');
  await apply();
  const changed=await source();
  assert.deepEqual(tree(changed),expected('+'));
  await format.selectOption('mathml');
  assert.match(await id('warning').textContent(),/выравниван/i);
  await format.selectOption('latex');
  assert.equal(await source(),changed);
  await format.selectOption('omml');
  const xml=await source();
  assert.deepEqual(tree(xml,'omml'),expected('+'));
  await click('clear');
  await format.selectOption('omml');
  await fill(xml);
  await format.selectOption('latex');
  assert.deepEqual(tree(await source()),expected('+'));
  await open();
  assert.equal(await sign.inputValue(),'manual');
  await sign.selectOption('=');
  await apply();
  assert.deepEqual(tree(await source()),expected('='));
  await fill('\\begin{aligned}x&=a+b\n+c\\\\y&=d+e\\end{aligned}');
  await open();
  assert.equal((await lines.inputValue()).split('\n').length,2);
  await sign.selectOption('+');
  await apply();
  assert.deepEqual(tree(await source()),tree('\\begin{aligned}x=a&+b +c\\\\y=d&+e\\end{aligned}'));
  await fill('\\begin{aligned}x&=50\\%\\\\y&=40\\%\\end{aligned}');
  await open();
  assert.ok(await id('transformApply').isEnabled());
  assert.equal(await lines.inputValue(),'x&=50\\%\ny&=40\\%');
  await press('Escape');
  await finish();
}
