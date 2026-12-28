import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseFormula} from '../../src/core/index.js';
import {freshProfile, run} from '../library/driver.mjs';
import {installHost} from '../library/word.mjs';

const evidence = process.env.FORMULAWEAVE_EVIDENCE;
const viewport = {width:320,height:740};
const formula = n => '\\frac{\\sqrt{x+3}}{' + n + '}';
const results = [];

async function flow({page,find,press,source,message}, report) {
  const word = report.mode === 'word-model';
  const cdp = await page.context().newCDPSession(page);
  const focus = () => page.evaluate(() => document.activeElement.id || document.activeElement.tagName);
  const button = async name => {
    const current = page.getByRole('button',{name,exact:true}).and(find(':focus'));
    assert.equal(await current.count(),1,name + ' · ' + await focus());
    assert.ok(await current.evaluate(el => parseFloat(getComputedStyle(el).outlineWidth)>0),name);
    report.buttons.push(name);
  };
  const writes = () => page.evaluate(word => word ?
    window.chrome.webview.calls.filter(c=>c.action!=='selection') : navigator.clipboard.writes,word);
  async function check(n) {
    assert.equal(await source(),formula(n));
    const {nodes} = await cdp.send('Accessibility.getFullAXTree');
    const description = nodes.find(a=>a.role?.value==='textbox' && a.name?.value==='Формула')?.description?.value;
    report.descriptions.push(description);
    assert.match(description,/Числитель.*Под корнем.*икс плюс 3.*Конец корня.*Конец числителя.*Знаменатель/);
    assert.ok(description.includes('Знаменатель. '+n+'. Конец знаменателя. Конец дроби.'));
  }

  assert.equal(await focus(),'editor');
  assert.equal(await source(),'');
  assert.ok(await page.evaluate(()=>innerWidth===320 && matchMedia('(forced-colors:active)').matches));
  await press('Alt+2','Shift+Tab','Shift+Tab','Shift+Tab','Shift+Tab');
  await button('Увеличить');
  await press('Enter','Enter','Enter','Enter');
  assert.equal(await focus(),'zoomReset');
  await press('Alt+3','Tab');
  await button('Дробь');
  await press('Enter','Alt+3','Tab','ArrowRight');
  await button('Корень');
  await press('Enter');
  await page.keyboard.type('x+3');
  await press('Tab','4','Backspace');
  assert.equal(await focus(),'editor');
  const alert = find('#warning[role=alert]');
  await alert.filter({hasText:/знаменател/i}).waitFor();
  await page.waitForFunction(()=>{
    const r=document.querySelector('#warning').getBoundingClientRect();
    return r.top>=0 && r.bottom<=innerHeight+1 && r.left>=0 && r.right<=innerWidth+1;
  });
  report.alert = await alert.innerText();
  const reading=async()=>{
    const {nodes}=await cdp.send('Accessibility.getFullAXTree');
    return nodes.find(n=>n.role?.value==='textbox' && n.name?.value==='Формула')?.description?.value ?? '';
  };
  assert.ok((await reading()).includes(report.alert));
  const link=()=>find('#editor').evaluate(field=>{
    const sink=field.shadowRoot.querySelector('[part~="keyboard-sink"]');
    const id=sink.getAttribute('aria-errormessage');
    const error=id && field.shadowRoot.getElementById(id);
    return [sink.getAttribute('aria-invalid'),id,error?.textContent??null,!!error?.getClientRects().length];
  });
  assert.deepEqual(await link(),['true','expression-error',report.alert,true]);
  await page.waitForFunction(msg=>document.querySelector('#editorAlert').textContent===msg,report.alert);
  assert.ok(await find(word?'#word-insert':'#copy').isDisabled());
  if(evidence) await page.screenshot({path:join(evidence,report.mode+'-alert.png')});
  await press('Alt+4');
  assert.ok((await find('#structureDescription').textContent()).includes(report.alert));
  await button('Закрыть');
  await press('Escape');
  assert.equal(await focus(),'editor');
  await press('4');
  assert.ok(await find('#warning').isHidden());
  await press('Backspace','Alt+4');
  await page.waitForTimeout(800);
  assert.equal(await find('#editorAlert').textContent(),'');
  await press('Escape');
  await page.waitForFunction(msg=>document.querySelector('#editorAlert').textContent===msg,report.alert);
  await press('4');
  assert.ok(await find('#warning').isHidden());
  await press('Backspace','4');
  await page.waitForTimeout(800);
  await check(4);
  assert.ok(!(await reading()).includes(report.alert));
  assert.deepEqual(await link(),[null,null,null,false]);
  assert.equal(await find('#editorAlert').textContent(),'');
  report.zoom = await find('#editor').evaluate(el=>{
    const css=getComputedStyle(el);
    return parseFloat(css.fontSize)/parseFloat(css.getPropertyValue('--size'));
  });
  assert.equal(report.zoom,2);
  await press('Shift+ArrowLeft','7');
  for(const [i,n] of [7,4].entries()) {
    if(i) await press('Alt+1','Control+z');
    await check(n);
    assert.equal((await writes()).length,i);
    await press('ArrowRight','Alt+3','Shift+Tab');
    assert.equal(await focus(),'target');
    await press('Shift+Tab');
    await button('Копировать как…');
    await press('Shift+Tab');
    await button('Копировать');
    if(word) {
      await press('Shift+Tab');
      await button('Применить в Word');
      if(i) {
        await press('Enter');
        await message(/открыт отдельно.*Подтвердить замену/);
        await button('Подтвердить замену');
        assert.equal((await writes()).length,1);
      }
    }
    await press('Enter');
    await message(word ? i ? /Замена в Word выполнена/ : /Уравнение вставлено/ : /Формула скопирована/);
    report.after.push(await focus());
    const sent = await writes();
    assert.equal(sent.length,i+1);
    if(word) assert.equal(sent[i].action,i?'replace':'insert');
    assert.deepEqual(parseFormula(word?sent[i].omml:sent[i],word?'omml':'latex').tree,
      parseFormula(formula(n),'latex').tree);
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.ok(report.after.every(id=>[word?'word-insert':'copy','editor'].includes(id)),JSON.stringify(report.after));
  // Check visibility across panel changes independently of the input sequence.
  await press('Alt+1','Control+a','Backspace','Alt+3','Tab','Home','Enter','x','Tab','2','Backspace');
  await page.waitForFunction(msg=>document.querySelector('#editorAlert').textContent===msg,report.alert);
  await find('[aria-controls="library"]').click();
  assert.equal(await find('#editorAlert').textContent(),'');
  await find('[aria-controls="editorPanel"]').click();
  await page.waitForFunction(msg=>document.querySelector('#editorAlert').textContent===msg,report.alert);
}

try {
  for(const virtual of [false,true]) {
    const report={mode:virtual?'word-model':'portable',buttons:[],descriptions:[],after:[]};
    results.push(report);
    await freshProfile(profile=>run(profile,ui=>flow(ui,report),
      {virtual,init:virtual?installHost:undefined,viewport,forcedColors:'active'}));
  }
} finally {
  const json=JSON.stringify(results,null,2);
  console.log(json);
  if(evidence) await writeFile(join(evidence,'a11y-flow.json'),json+'\n');
}
