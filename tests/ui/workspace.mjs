import assert from 'node:assert/strict';
import { parseFormula } from '../../src/core/index.js';

export async function workspace(browser,browserPage,audit) {
  const key='formulaweave.workspace.v1';
  const tree=text=>parseFormula(text,'latex').tree;
  for(const [width,height,dpr,host] of [[1280,760,1,false],[320,640,2,true]]) {
    const {page,id,press,click,fill,focused,source,shot,finish,mode}=
      await browserPage(browser,width,height,dpr,host,null,'workspace');
    const tools=id('contextTools'), field=id('editor');
    const action=name=>tools.locator('[data-action="'+name+'"]');
    const pin=id('workspacePins').locator('input[type=checkbox][value=fraction]');
    async function context(name,...expected) {
      await page.locator('#contextTools[data-context="'+name+'"]').waitFor({state:'attached'});
      assert.equal(await focused(),'editor',name);
      const actual=await tools.locator('button[data-action]:visible').evaluateAll(nodes=>nodes.map(b=>b.dataset.action));
      assert.deepEqual(actual.sort(),expected.sort(),name);
      assert.ok(await field.evaluate(f=>{
        const a=f.getBoundingClientRect(), b=document.querySelector('.controls').getBoundingClientRect();
        return a.width>0 && a.height>0 && (b.bottom<=a.top+1 || b.top>=a.bottom-1)
          && document.documentElement.scrollWidth<=innerWidth;
      }),name+' geometry');
    }
    async function afterOne(text) {
      await fill(text);
      await press('Alt+1');
      assert.ok(await field.evaluate(f=>{
        for(let i=0;i<f.lastOffset;i++) if(f.getValue([i,i+1],'latex')==='1') {
          f.position=i+1;
          return true;
        }
      }));
    }
    if(host) {
      await id('zoomIn').focus();
      await press('Enter','Enter','Enter','Enter','Alt+1');
      assert.match(await id('zoomReset').getAttribute('aria-label'),/^200%/);
    }
    await context('empty');
    await page.keyboard.type('x+1');
    await context('plain');
    const top=async()=>Math.round((await field.boundingBox()).y);
    const before=await top();
    await press('Control+a');
    await context('selection','brackets','power');
    assert.equal(await top(),before);
    await shot('selection');
    await press('Alt+6');
    assert.ok(await action('brackets').evaluate(b=>b===document.activeElement));
    await press('ArrowRight','Enter','2');
    assert.equal(await focused(),'editor');
    assert.deepEqual(tree(await source()),tree('(x+1)^2'));

    await fill('\\int_{a+b+c}^{2}x');
    await press('Alt+1');
    assert.ok(await field.evaluate(f=>{
      for(let i=0;i<f.lastOffset-2;i++) if(f.getValue([i,i+3],'latex')==='a+b') {
        f.selection={ranges:[[i,i+3]],direction:'forward'};
        return true;
      }
    }));
    await context('selection','brackets','power');
    await press('Alt+6','ArrowRight','Enter','2');
    assert.deepEqual(tree(await source()),tree('\\int_{(a+b)^2+c}^{2}x'));
    await afterOne('\\int_{1}^{2}x');
    await context('integral','lower','upper');
    await action('upper').click();
    await press('7');
    await action('lower').click();
    await press('3');
    assert.deepEqual(tree(await source()),tree('\\int_{3}^{7}x'));
    for(const [command,dims] of [['addRowAfter',[2,2,2]],['addColumnAfter',[3,3]]]) {
      await afterOne('\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}');
      await context('matrix','addRowAfter','addColumnAfter');
      await shot(command);
      await action(command).click();
      assert.equal(await focused(),'editor');
      assert.deepEqual(await field.evaluate(f=>{
        const xml=new DOMParser().parseFromString('<math>'+f.getValue('math-ml')+'</math>','application/xml');
        return [...xml.querySelectorAll('mtable > mtr')].map(row=>row.children.length);
      }),dims);
    }

    await click('clear');
    await context('empty');
    await click('shortcuts');
    await click('workspaceSettings');
    await id('workspaceMode').selectOption('extended');
    await pin.check();
    await audit(page,mode+'-settings');
    await id('latexSnippets').fill('zz = \\sqrt{}');
    await click('workspaceSave');
    assert.ok(await id('dialog').isVisible());
    assert.equal(await id('latexSnippets').inputValue(),'zz = \\sqrt{}');
    await click('latexSave');
    assert.ok(await id('dialog').isHidden());
    assert.deepEqual(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key),
      {mode:'extended',pins:['fraction']});
    await page.reload();
    assert.equal(await tools.getAttribute('data-mode'),'extended');
    await context('empty','fraction','integral','matrix','sum','limit');
    await action('fraction').click();
    await press('x','Tab','2');
    assert.equal(await source(),'\\frac{x}{2}');
    await click('clear');
    await press('Alt+7');
    assert.equal(await focused(),'workspaceMode');
    assert.ok(await pin.isChecked());
    await pin.uncheck();
    await id('latexSnippets').fill('abc = \\sqrt{}');
    await click('latexSave');
    assert.ok(await id('dialog').isVisible());
    assert.ok(!await pin.isChecked());
    await click('workspaceReset');
    assert.ok(await id('dialog').isHidden());
    assert.equal(await tools.getAttribute('data-mode'),'compact');
    await page.reload();
    await context('empty');

    await page.evaluate(k=>{
      const set=Storage.prototype.setItem;
      Storage.prototype.setItem=function(name,value) {
        if(name===k) throw new DOMException('Denied','QuotaExceededError');
        return set.call(this,name,value);
      };
    },key);
    await press('Alt+7');
    await id('workspaceMode').selectOption('extended');
    await pin.check();
    await click('workspaceSave');
    assert.equal(await tools.getAttribute('data-mode'),'compact');
    await press('Alt+1','a');
    await context('plain');
    assert.equal(await source(),'a');
    await finish();
  }
}
