import assert from 'node:assert/strict';
import {parseFormula} from '../../src/core/index.js';

export async function paletteSearch(browser,browserPage,audit) {
  for(const width of [320,180]) {
    const {page,id,press,click,value,focused,source,finish}=await browserPage(browser,width,640,1,false,null,'palette-search');
    const cdp=await page.context().newCDPSession(page);
    const query=id('paletteQuery'),list=id('paletteResults'),options=list.getByRole('option');
    const selection=()=>id('editor').evaluate(f=>f.getValue(f.selection,'latex'));
    const range=()=>id('source').evaluate(s=>[s.selectionStart,s.selectionEnd,s.selectionDirection]);
    async function open(text) {
      await press('Alt+5');
      assert.equal(await focused(),'paletteQuery');
      await press('Control+a');
      await page.keyboard.insertText(text);
    }
    async function active(index) {
      assert.equal(await focused(),'paletteQuery');
      assert.equal(await list.locator('[aria-selected=true]').count(),1);
      const option=options.nth(index);
      assert.equal(await option.getAttribute('aria-selected'),'true');
      const key=await option.getAttribute('id');
      assert.ok(key);
      assert.equal(await query.getAttribute('aria-activedescendant'),key);
      const label=await option.locator('.palette-name').evaluate(el=>el.firstChild.textContent);
      assert.ok((await option.getAttribute('aria-label')).includes(label));
      return label;
    }
    async function checkFormula(expected) {
      assert.equal(await focused(),'editor');
      const tree=parseFormula(expected,'latex').tree;
      assert.ok(tree,expected);
      assert.deepEqual(parseFormula(await value(),'mathlive').tree,tree);
      assert.deepEqual(parseFormula(await source(),'latex').tree,tree);
      assert.deepEqual(await id('editor').evaluate(f=>f.errors),[]);
    }
    await press('Alt+3','Tab','Enter','x','Tab','y','2','ArrowLeft');
    const original='\\frac{x}{y2}';
    await checkFormula(original);
    await open('принадлежит');
    assert.equal(await active(0),'Принадлежит');
    assert.match(await options.first().innerText(),/∈/);
    const {nodes}=await cdp.send('Accessibility.getFullAXTree');
    const ax=(role,name)=>nodes.find(n=>!n.ignored && n.role?.value===role && (!name||n.name?.value===name));
    assert.ok(ax('combobox')?.name.value);
    assert.ok(ax('listbox'));
    assert.ok(ax('option','∈ Принадлежит \\in')?.properties.some(p=>p.name==='selected' && p.value.value));
    await audit(page,'palette-search-'+width);
    await press('Enter');
    await checkFormula('\\frac{x}{y\\in 2}');
    await press('Backspace');
    await checkFormula(original);
    await press('ArrowLeft');
    await open('интеграл по контуру');
    assert.equal(await active(0),'Интеграл по контуру');
    assert.match(await options.first().innerText(),/∮/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth &&
      [...document.querySelectorAll('#dialog,#dialogBody,#paletteResults,[role=option]')].every(e=>e.scrollWidth<=e.clientWidth+1)));
    await press('Enter');
    await checkFormula('\\frac{x}{\\oint y2}');
    await press('Backspace');
    await checkFormula(original);
    await press('Shift+ArrowRight');
    assert.equal(await selection(),'y');
    await open('интеграл');
    const first=await active(0);
    await press('ArrowDown');
    assert.notEqual(await active(1),first);
    await press('ArrowUp');
    assert.equal(await active(0),first);
    await query.fill('≃');
    assert.equal(await options.count(),0);
    assert.ok(!await query.getAttribute('aria-activedescendant'));
    assert.equal(await id('paletteStatus').getAttribute('role'),'status');
    assert.match(await id('paletteStatus').innerText(),/[а-яё]/i);
    await press('Enter');
    assert.equal(await focused(),'paletteQuery');
    await press('Escape');
    await id('dialog').waitFor({state:'hidden'});
    await checkFormula(original);
    assert.equal(await selection(),'y');
    await open('Корень');
    await press('Enter');
    await checkFormula('\\frac{x}{\\sqrt{y}2}');
    await press('Alt+2','Control+End','Shift+ArrowLeft','Shift+ArrowLeft');
    const before=await range();
    assert.equal(before[1]-before[0],2);
    await open('примерно равно');
    assert.equal(await active(0),'Приблизительно равно');
    await press('Escape');
    await id('dialog').waitFor({state:'hidden'});
    assert.equal(await focused(),'source');
    assert.deepEqual(await range(),before);
    await click('clear');
    await click('paletteSearch');
    await query.fill('≈');
    await list.getByRole('option',{name:/Приблизительно равно/}).click();
    await checkFormula('\\approx');
    await click('clear');
    await id('format').selectOption('latex');
    await id('source').fill('a+b');
    await id('source').evaluate(el=>el.setSelectionRange(0,1));
    await open('корень');
    await press('Enter');
    assert.equal(await source(),'\\sqrt{a}+b');
    await press('Control+z');
    assert.equal(await source(),'a+b');
    for (const [name,op] of [['степень','^'],['индекс','_']]) {
      await id('source').fill('x');
      await press('End');
      await open(name);
      await press('Enter','2');
      assert.equal(await source(),'x'+op+'{2}');
      await id('source').fill('a+b');
      await press('Control+a');
      await open(name);
      await press('Enter','2');
      assert.equal(await source(),'\\left(a+b\\right)'+op+'{2}');
      await press('Control+z','Control+z');
      assert.equal(await source(),'a+b');
    }
    await id('source').fill('\\frac{x}{}');
    await press('Control+a');
    await open('степень');
    await press('Enter','2');
    assert.equal(await source(),'\\left(\\frac{x}{}\\right)^{2}');
    await id('source').fill('\\frac{x');
    await open('≈');
    await press('Enter');
    assert.equal(await source(),'\\frac{x\\approx');
    await press('Control+z');
    assert.equal(await source(),'\\frac{x');
    await page.locator('.ff-trigger').click();
    await page.locator('.ff-macros').click();
    const area=page.locator('.ff-project'), project='\\newcommand{\\R}{x}\n\\R^n';
    await area.fill(project);
    await press('Alt+5');
    assert.ok(await page.locator('.ff-dialog[open]').isVisible());
    assert.equal(await area.inputValue(),project);
    assert.ok(await id('dialog').isHidden());
    await press('Escape');
    await finish();
  }
}
