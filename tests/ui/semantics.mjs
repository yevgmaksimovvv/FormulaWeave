import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';

const expected = source => parseFormula(source,'latex').tree;
const read = text => parseFormula(text,'mathml').tree;

export async function semantics(browser,browserPage,width,height) {
  const {page,id,click,button,press,source,value,fill,writes,setTarget,shot,finish} =
    await browserPage(browser,width,height,1,false,null,'semantics');
  const cdp=await page.context().newCDPSession(page);
  await setTarget('mathml');
  async function copyTree() {
    const before=(await writes()).length;
    await press('Control+c');
    const after=await writes();
    assert.equal(after.length,before+1,await id('warning').innerText());
    return read(after.at(-1));
  }
  async function clear() {
    if(await id('clear').isEnabled()) await click('clear');
    await id('format').selectOption('auto');
    await press('Alt+1');
  }
  async function speech(pattern,old=null) {
    const nodes=(await cdp.send('Accessibility.getFullAXTree')).nodes;
    const textbox=nodes.find(n=>n.role?.value==='textbox' && n.name?.value==='Формула');
    assert.match(textbox.description.value,pattern);
    const sink=await id('editor').evaluate(field=>field.shadowRoot.querySelector('[part="keyboard-sink"]').textContent);
    if(old!==null) {
      assert.ok(!sink.includes(old),'stale selection in keyboard input: '+sink);
      assert.ok(!String(textbox.value?.value??'').includes(old),'stale AX selection');
    }
    return textbox.value?.value??'';
  }

  await press('Alt+1');
  await page.keyboard.type('x+1');
  await press('Control+a');
  await click('clear');
  assert.equal(await speech(/Формула пуста/,'x+1'),'');
  await press('Control+z');
  await speech(/икс плюс 1/);
  assert.deepEqual(await copyTree(),expected('x+1'));
  await press('Control+y');
  assert.equal(await speech(/Формула пуста/,'x+1'),'');
  await page.keyboard.type('x+1');
  await press('Control+a');
  await click('examples');
  await button('Теорема Пифагора');
  await speech(/Верхний индекс/,'x+1');
  await press('Control+z');
  await speech(/икс плюс 1/);
  await press('Control+y');
  await speech(/Верхний индекс/,'x+1');
  await clear();
  await page.keyboard.type('x+1');
  await press('Control+a','Alt+2','Control+a');
  await page.keyboard.type('y-2');
  await press('Control+Enter');
  await speech(/игрек минус 2/,'x+1');
  await press('Shift+ArrowLeft');
  assert.deepEqual(await copyTree(),expected('2'));
  await press('7');
  assert.deepEqual(await copyTree(),expected('y-7'));

  // Compare parsed, selected MathML with the intended tree, not just displayed text.
  for(const [name,body,expression] of [
    ['Степень','a+b','(a+b)^2'],['Индекс','xy','(xy)_2'],
    ['Сумма','a+b','\\sum_1^2(a+b)'],['Интеграл','a+b','\\int_1^2(a+b)'],
    ['Предел','a+b','\\lim_{1\\to2}(a+b)'],
  ]) {
    for(const selected of [true,false]) {
      await clear();
      if(selected) {await page.keyboard.type(body);await press('Control+a');}
      await button(name);
      if(name==='Степень' || name==='Индекс') {
        if(!selected) {await page.keyboard.type(body);await press('Tab');}
        await press('2');
      } else {
        await press('1','Tab','2');
        if(!selected) {await press('Tab');await page.keyboard.type(body);}
      }
      assert.doesNotMatch(await source(),/\\m(?:left|right)\./);
      assert.match(await value(),/\\left\(.+\\right\)/);
      if(!selected && name==='Степень') await shot('grouped-base');
      assert.deepEqual(await copyTree(),expected(expression),name+' selection='+selected);
      if(!selected) {
        await press('Control+z','Control+y');
        assert.deepEqual(await copyTree(),expected(expression),name+' history');
      }
    }
  }

  for(const [name,operator] of [['Степень','^'],['Индекс','_']]) {
    await clear();
    await button(name);
    await press('x','Tab','2','ArrowRight','3');
    const expression='x'+operator+'{2}3';
    assert.equal(await source(),expression);
    assert.deepEqual(await copyTree(),expected(expression));
    await press('Alt+2','End');
    await page.keyboard.type('+1');
    await press('Alt+1');
    assert.deepEqual(await copyTree(),expected(expression+'+1'));
    await press('Control+z','Control+z');
    assert.deepEqual(await copyTree(),expected(expression));
    await press('Control+y','Control+y');
    assert.deepEqual(await copyTree(),expected(expression+'+1'));
  }
  await clear();
  await press('p','ArrowRight','i');
  assert.deepEqual(await copyTree(),expected('p i'));
  await press('Alt+2','End');
  await page.keyboard.type('+1');
  await press('Alt+1');
  assert.deepEqual(await copyTree(),expected('p i+1'));

  await clear();
  const original='<math><mi>AB</mi><mo>+</mo><mi>x</mi></math>';
  await fill(original);
  await press('Alt+1');
  assert.deepEqual(await copyTree(),read(original));
  await press('Home','Shift+ArrowRight','Shift+ArrowRight');
  const before=await writes();
  await press('Control+c');
  assert.deepEqual(await writes(),before);
  assert.match(await id('dialogBody').innerText(),/структур/);
  assert.deepEqual(read(await page.locator('#dialog textarea').inputValue()),expected('AB'));
  await shot('fragment-warning');
  await press('Escape','Alt+1','End');
  await page.keyboard.type('+1');
  assert.match(await id('warning').innerText(),/структур/);
  await press('Control+c');
  assert.deepEqual(await writes(),before);
  assert.match(await id('dialogBody').innerText(),/структур/);
  await button('Скопировать');
  assert.deepEqual(read((await writes()).at(-1)),expected('AB+x+1'));
  await click('restore');
  assert.equal(await source(),original);
  await press('Alt+1');
  assert.deepEqual(await copyTree(),read(original));

  await clear();
  await click('functions');
  await button('Синус');
  await press('x','Backspace');
  assert.ok(await id('copy').isDisabled());
  assert.match(await id('warning').innerText(),/аргумент/);
  await press('x');
  assert.deepEqual(await copyTree(),expected('\\sin(x)'));
  await click('templates');
  await clear();
  await button('Сумма');
  await press('1','Tab','2','Tab','x','Backspace');
  assert.ok(await id('copy').isDisabled());
  assert.match(await id('warning').innerText(),/выражение/);
  await press('x');
  assert.deepEqual(await copyTree(),expected('\\sum_1^2 x'));
  await finish();
}
