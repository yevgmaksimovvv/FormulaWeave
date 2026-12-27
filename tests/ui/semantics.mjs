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
  async function replaceGlyph(from,to) {
    await press('Alt+1');
    const selected=await id('editor').evaluate((f,from)=>{
      for(let i=0;i<f.lastOffset;i++) if(f.getValue([i,i+1],'latex')===from) {
        f.selection={ranges:[[i,i+1]],direction:'forward'};
        return f.getValue(f.selection,'latex');
      }
    },from);
    assert.equal(selected,from);
    await press(to);
    assert.deepEqual(await id('editor').evaluate(f=>f.errors),[]);
    assert.doesNotMatch(await id('warning').innerText(),/не удалось повторно|неоднозначный перенос/i);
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

  await click('moreTemplates');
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

  await clear();
  await setTarget('omml');
  const stacked=String.raw`\sum_{\substack{r=4\\r\ne h}}^p r^3+9`;
  await fill(stacked);
  assert.equal(await source(),stacked);
  assert.ok(await id('copy').isEnabled());
  assert.match(await value(),/\\begin\{gathered\}/);
  assert.deepEqual(expected(await value()),expected(stacked));
  assert.match(await id('warning').innerText(),/между строками/);
  await speech(/Нижний индекс.*Строка 1.*Строка 2.*Конец нижнего индекса/);
  // Inspect the rendered rows, not just the value retained by the field.
  await page.waitForFunction(()=>{
    const f=document.getElementById('editor');
    const glyphs=[...f.shadowRoot.querySelectorAll('.ML__base *')].filter(n=>!n.children.length);
    const top=text=>glyphs.find(n=>n.textContent===text)?.getBoundingClientRect().top;
    return !f.errors.length && top('p')<top('∑') && top('∑')<top('4') && top('4')<top('h');
  });
  await shot('stacked-limit');
  await click('copy');
  assert.deepEqual(parseFormula((await writes()).at(-1),'omml').tree,expected(stacked));
  await replaceGlyph('h','z');
  const corrected=expected(stacked.replace('ne h','ne z'));
  assert.deepEqual(expected(await source()),corrected);
  await press('Control+z');
  assert.equal(await source(),stacked);
  await press('Control+y');
  assert.deepEqual(expected(await value()),corrected);
  await id('format').selectOption('omml');
  assert.deepEqual(parseFormula(await source(),'omml').tree,corrected);
  await id('format').selectOption('mathml');
  assert.match(await id('warning').innerText(),/структура/);
  const table=structuredClone(corrected);
  table.children[0].sub.layout='matrix';
  assert.deepEqual(read(await source()),table);
  await clear();
  await fill(String.raw`\sum_{\substack{r=4\\}}^p r`);
  assert.ok(await id('copy').isDisabled());
  assert.match(await id('warning').innerText(),/строку 2/);
  await replaceGlyph('4','6');
  assert.ok(await id('copy').isDisabled());
  assert.match(await id('warning').innerText(),/строку 2/);
  assert.deepEqual(expected(await value()),expected(String.raw`\sum_{\substack{r=6\\{}}}^p r`));
  await clear();
  await fill(String.raw`\sum_{\begin{gathered}u\\v\\\end{gathered}}^m j`);
  assert.ok(await id('copy').isEnabled());
  await replaceGlyph('u','q');
  assert.deepEqual(expected(await source()),expected(String.raw`\sum_{\substack{q\\v}}^m j`));

  await clear();
  await fill(String.raw`\sum_{\substack{u\\{*b}\\{[r,s]}}}^m j`);
  for(const [from,to,after] of [
    ['u','q',String.raw`\sum_{\substack{q\\{*b}\\{[r,s]}}}^m j`],
    ['b','d',String.raw`\sum_{\substack{q\\{*d}\\{[r,s]}}}^m j`],
    ['s','z',String.raw`\sum_{\substack{q\\{*d}\\{[r,z]}}}^m j`],
  ]) {
    await replaceGlyph(from,to);
    assert.ok(await id('copy').isEnabled());
    assert.deepEqual(expected(await value()),expected(after));
    assert.deepEqual(expected(await source()),expected(after));
  }

  async function checkBlankLine(number,count) {
    const linear=expected(await source());
    const fieldTree=parseFormula(await value(),'mathlive').tree;
    assert.deepEqual(fieldTree,linear);
    const lines=[linear,linear.sub,linear.sup].find(n=>n?.layout==='equations').rows;
    assert.equal(lines.length,count);
    assert.deepEqual(lines[number-1], [{type:'row',children:[]}]);
    assert.ok(await id('copy').isDisabled());
    assert.match(await id('warning').innerText(),new RegExp('строку '+number));
    await speech(new RegExp('Строк '+count+'.*Строка '+number+'[.] пусто'));
  }
  await clear();
  const removable=String.raw`\sum_{\substack{t\\w}}^m a`;
  await fill(removable);
  await press('Alt+1');
  await id('editor').scrollIntoViewIfNeeded();
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const glyph=id('editor').locator('.ML__mathit').filter({hasText:/^w$/});
  const box=await glyph.boundingBox();
  await page.mouse.click(box.x+box.width-1,box.y+box.height/2);
  await press('Shift+ArrowLeft');
  assert.equal(await id('editor').evaluate(f=>f.getValue(f.selection,'latex')),'w');
  await press('Backspace');
  await checkBlankLine(2,2);
  await shot('deleted-last-limit');
  const beforeDeletionCopy=await writes();
  await press('Control+c');
  assert.deepEqual(await writes(),beforeDeletionCopy);
  assert.ok(!await id('dialog').isVisible());
  await press('h');
  assert.deepEqual(expected(await source()),expected(removable.replace('w','h')));
  await press('Control+z');
  await checkBlankLine(2,2);
  await press('Control+z');
  assert.equal(await source(),removable);
  await press('Control+y');
  await checkBlankLine(2,2);
  await press('Control+y');
  assert.deepEqual(expected(await source()),expected(removable.replace('w','h')));
  await press('Control+z','g');
  const repaired=expected(removable.replace('w','g'));
  assert.deepEqual(expected(await source()),repaired);
  await speech(/Строк 2.*Строка 2[.] g/);
  await click('copy');
  if(await id('dialog').isVisible()) await button('Скопировать');
  const sent=await writes();
  assert.equal(sent.length,beforeDeletionCopy.length+1);
  assert.deepEqual(parseFormula(sent.at(-1),'omml').tree,repaired);

  // Empty first, intermediate and final rows keep their position on both
  // sides of an operator, in a script, and in an independent equation array.
  for(const [input,number,count] of [
    [String.raw`\prod^{\substack{v\\w}}_k t`,2,2],
    [String.raw`x^{\substack{r\\w}}_j`,2,2],
    [String.raw`\sum_{\substack{w\\v}}^m t`,1,2],
    [String.raw`\sum_{\substack{v\\w\\y}}^m t`,2,3],
    [String.raw`\sum_{\begin{gathered}v\\w\\\end{gathered}}^m t`,2,2],
    [String.raw`\begin{gathered}v\\w\\\end{gathered}`,2,2],
  ]) {
    await clear();
    await fill(input);
    assert.ok(await id('copy').isEnabled(),input);
    await replaceGlyph('w','Backspace');
    await checkBlankLine(number,count);
    await press('h');
    assert.ok(await id('copy').isEnabled(),input);
    assert.deepEqual(expected(await source()),expected(input.replace('w','h')));
  }
  await finish();
}
