import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { openDocx } from '../../src/docx/index.js';
import { maxVisualMatrixCells } from '../../src/ui/model.js';
import { fromField } from '../../src/ui/appearance.js';

const grid = (height,width) => Array.from({length:height},(_,i)=>
  Array.from({length:width},(_,j)=>String(i*width+j+1)));
const latex = (rows,name='matrix') =>
  `\\begin{${name}}${rows.map(line=>line.join('&')).join('\\\\')}\\end{${name}}`;
const tree = (text,format='latex') => parseFormula(text,format).tree;

export async function wideMatrices(browser,browserPage) {
  const {page,id,click,button,press,source,fill,writes,setTarget,focused,shot,paste,finish} =
    await browserPage(browser,1120,760,1,false,null,'matrix');
  const field=id('editor');
  const disabled=()=>field.evaluate(f=>f.disabled);
  await id('format').selectOption('latex');
  await setTarget('mathml');
  assert.equal(await field.evaluate(f=>f.maxMatrixCols),maxVisualMatrixCells);

  // The field's cached value can still look correct after a line wrap. Read
  // both the rendered rows and the model that will receive the next key.
  async function rendered() {
    const actual=await field.evaluate(f=>{
      const xml=new DOMParser().parseFromString('<math>'+f.getValue('math-ml')+'</math>','application/xml');
      return {expanded:f.getValue('latex-expanded'),disabled:f.disabled,errors:f.errors,
        rows:[...xml.querySelectorAll('mtable')].map(table=>[...table.children].map(
          row=>[...row.children].map(cell=>cell.textContent)))};
    });
    assert.equal(actual.disabled,false);
    assert.deepEqual(actual.errors,[]);
    assert.doesNotMatch(actual.expanded,/\\placeholder/);
    return actual;
  }
  async function checkField(text,plainRows) {
    const actual=await rendered();
    if(plainRows) assert.deepEqual(actual.rows,[plainRows]);
    assert.deepEqual(tree(fromField(actual.expanded),'mathlive'),tree(text));
  }
  async function checkCopy(text,confirm=false) {
    const count=(await writes()).length;
    await click('copyAs');
    assert.equal(await id('dialog').isVisible(),confirm);
    if(confirm) await button('Скопировать');
    const data=await writes();
    assert.equal(data.length,count+1);
    const xml=data.at(-1);
    assert.deepEqual(tree(xml,'mathml'),tree(text));
    if(text.includes('\\begin{cases}')) {
      assert.equal(xml.match(/>\{<\/mo>/g)?.length,1);
      assert.doesNotMatch(xml,/>\}<\/mo>/);
    }
  }
  async function append(text,rows,view='latex',confirm=false) {
    await checkField(text,rows);
    await press('Control+Enter','End');
    assert.equal(await focused(),'editor');
    await page.keyboard.type('+7');
    await checkField(text+'+7',rows);
    assert.deepEqual(tree(await source(),view),tree(text+'+7'));
    await checkCopy(text+'+7',confirm);
  }

  // Cross the renderer's former ten-column limit in both directions. Use
  // distinct cell values so that moving or duplicating a cell also fails.
  for(const [height,width] of [[2,10],[2,11],[1,20],[2,3],[2,9],[2,12],[3,15],
    [15,15],[16,16],[1,33],[2,52],[1,64],[1,96],[1,100],[1,128],[1,255],[1,256],[32,8]]) {
    const rows=grid(height,width), text=latex(rows);
    await fill(text);
    assert.equal(await source(),text);
    await append(text,rows);
    if(width===20) {
      await shot('one-row');
      await press('Alt+1','Control+z','Control+z');
      assert.equal(await source(),text);
      await checkField(text,rows);
      await press('Control+y','Control+y');
      await checkField(text+'+7',rows);
    }
  }

  for(const name of ['pmatrix','bmatrix','Bmatrix','vmatrix','Vmatrix','cases']) {
    const rows=grid(2,11);
    rows[0][2]='';
    rows[0][10]='\\frac{\\text{узел}}{r_{2}}';
    rows[1][8]='u_{\\text{конец}}';
    rows[1][10]='';
    const text=latex(rows,name);
    await fill(text);
    await append(text,null,'latex',true);
  }
  const nested=latex([['p',latex(grid(2,11),'bmatrix'),'q']]);
  await fill(nested);
  await append(nested);

  // MathLive serializes both euro labels identically and collapses visible
  // whitespace. Compare every displayed coordinate, then the exact text of
  // every branch in the source and copied MathML, even after Undo/Redo.
  for(const [width,name,left,old,edited] of [
    [11,'matrix',3,'AB','AvB'],[12,'bmatrix',7,'CD','CvD'],[20,'cases',11,'EF','EvF'],
  ]) {
    const rows=grid(2,width), visible=grid(2,width);
    for(let i=0;i<rows.length;i++) {
      for(let j=0;j<width;j++) {
        const label=`Р${i}К${j}`;
        const pair=[
          ['\\text{A€ B}','A€ B'],['\\text{A€B}','A€B'],['\\text{слова  рядом}','слова рядом'],
          [`\\frac{\\text{длина${i}}}{x}`,`длина${i}x`],
          [`p_{\\text{низ${i}}}^{\\text{верх${i}}}`,`pниз${i}верх${i}`],
        ][j] ?? (j===width-1
          ? ['\\overset{\\text{AB}}{\\underset{\\text{CD}}{\\text{EF}}}','EFCDAB']
          : [`\\text{${label}}`,label]);
        [rows[i][j],visible[i][j]]=pair;
      }
    }
    const initial=latex(rows,name);
    await fill(initial);
    assert.deepEqual((await rendered()).rows,[visible]);
    await press('Control+Enter','End',...Array(left).fill('ArrowLeft'));
    assert.equal(await field.evaluate(f=>f.mode),'text');
    await page.keyboard.type('v');
    rows[1][width-1]=rows[1][width-1].replace(old,edited);
    visible[1][width-1]=visible[1][width-1].replace(old,edited);
    const changed=latex(rows,name);
    assert.deepEqual((await rendered()).rows,[visible]);
    assert.deepEqual(tree(await source()),tree(changed));
    await checkCopy(changed);
    await press('Alt+1','Control+z');
    assert.equal(await source(),initial);
    await press('Control+y','End');
    await page.keyboard.type('+7');
    assert.deepEqual((await rendered()).rows,[visible]);
    assert.deepEqual(tree(await source()),tree(changed+'+7'));
    await checkCopy(changed+'+7');
  }

  for(const view of ['mathml','omml']) {
    await click('clear');
    await id('format').selectOption(view);
    const rows=grid(2,11);
    rows[1][10]='\\text{сумма}';
    const text=latex(rows,'pmatrix'), xml=serializeFormula(tree(text),view).text;
    await fill(xml);
    assert.equal(await source(),xml);
    await append(text,null,view);
  }

  await click('clear');
  await id('format').selectOption('latex');
  const saved=latex(grid(1,20));
  await fill(saved);
  await page.locator('.fw-save').click();
  await page.locator('.fw-name input').fill('Двадцать столбцов');
  await press('Enter');
  await page.locator('.fw-dialog').waitFor({state:'hidden'});
  await click('clear');
  await page.locator('[aria-controls="library"]').click();
  await page.locator('.fw-insert').first().click();
  assert.equal(await source(),saved);
  await id('source').focus();
  await append(saved,grid(1,20));

  await fill('x+');
  await press('Control+Enter','End');
  await paste({'text/plain':saved});
  await checkField('x+'+saved,grid(1,20));
  await checkCopy('x+'+saved);

  // Exercise actual add-column bindings, including the offset introduced by
  // the explicit brace after expanding a two-column cases environment.
  await fill(latex(grid(2,2),'cases'));
  await press('Control+Enter','End','ArrowLeft','Alt+Tab');
  const wider=[['1','2',''],['3','4','']];
  await checkField(latex(wider,'cases'));
  await press('Control+z');
  await checkField(latex(grid(2,2),'cases'));
  await press('Control+y');
  await page.keyboard.type('x');
  wider[1][2]='x';
  await checkField(latex(wider,'cases'));
  assert.match(await source(),/^\\begin\{cases\}/);
  await checkCopy(latex(wider,'cases'),true);
  await press('Alt+1');
  await field.evaluate(f=>f.executeCommand('removeColumn'));
  await checkField(latex(grid(2,2),'cases'));
  await page.keyboard.type('q');
  await checkField(latex([['1','2'],['3','4q']],'cases'));

  for(const name of ['matrix','cases']) {
    const rows=grid(1,255);
    rows[0][10]='\\text{ряд}';
    await fill(latex(rows,name));
    await press('Control+Enter','End','ArrowLeft');
    if(name==='cases') await press('ArrowLeft');
    await press('Alt+Tab');
    await page.keyboard.type('x');
    rows[0].push('x');
    const text=latex(rows,name);
    await checkField(text);
    const full=await source();
    assert.deepEqual(tree(full),tree(text));
    await press('Alt+Tab');
    assert.match(await id('notification').textContent(),/предел столбцов.*256/);
    assert.equal(await source(),full);
    await checkField(text);
    await checkCopy(text);
  }

  const full=grid(2,128), grown=full.map(row=>[...row,'']);
  await fill(latex(full));
  await press('Control+Enter','End','ArrowLeft','Alt+Tab');
  assert.equal(await disabled(),true);
  assert.equal(await focused(),'source');
  assert.match(await id('warning').textContent(),/256 ячеек/);
  assert.deepEqual(tree(await source()),tree(latex(grown)));
  await press('Control+z');
  await checkField(latex(full),full);
  await press('Control+y');
  assert.equal(await disabled(),true);
  assert.deepEqual(tree(await source()),tree(latex(grown)));

  // Deliberate template holes remain editable even in a one-column grid.
  for(const columns of [1,11]) {
    const rows=grid(2,columns);
    rows[1][columns-1]='\\placeholder{}';
    await fill(latex(rows));
    assert.equal(await disabled(),false);
    assert.equal(await id('copy').isDisabled(),true);
    await press('Control+Enter');
    await page.keyboard.type('q');
    rows[1][columns-1]='q';
    await checkField(latex(rows),rows);
    await checkCopy(latex(rows));
  }
  const oversized=grid(1,257);
  oversized[0][256]='\\placeholder{}';
  for(const text of [latex(grid(1,257)),latex(oversized),latex(grid(1,128))+'+'+latex(grid(1,129)),
    latex([['1','2'],['3']]),latex([['x'],['{}']])]) {
    await fill(text);
    assert.equal(await disabled(),true);
    assert.equal(await source(),text);
    assert.match(await id('warning').textContent(),/256 ячеек|Выровняйте строки|пустую строку/);
  }

  // Simulate a renderer reverting to its own default. The original source
  // and outgoing grid survive even when its cached value conceals a split.
  await field.evaluate(f=>f.maxMatrixCols=10);
  await fill(saved);
  assert.equal(await disabled(),true);
  assert.equal(await source(),saved);
  assert.match(await id('warning').textContent(),/меняет ячейки матрицы/);
  await checkCopy(saved);
  await field.evaluate((f,limit)=>f.maxMatrixCols=limit,maxVisualMatrixCells);
  await fill(latex(grid(2,3)));
  await append(latex(grid(2,3)),grid(2,3));

  // A zero-length text run is a different node from an empty expression.
  // Use the checked original for DOCX when the canvas elides the text run.
  const emptyText=grid(2,11);
  emptyText[0][3]=emptyText[1][10]='\\text{}';
  const original=latex(emptyText);
  await fill(original);
  assert.equal(await disabled(),true);
  assert.equal(await source(),original);
  assert.match(await id('warning').textContent(),/подписи ячеек|меняет ячейки/);
  await page.locator('#navigation [aria-controls="docx"]').click();
  await click('dw-single');
  const pending=page.waitForEvent('download');
  await click('dw-confirm');
  const copy=openDocx(await readFile(await (await pending).path()));
  assert.equal(copy.objects.length,1);
  assert.deepEqual(tree(copy.objects[0].omml,'omml'),tree(original));
  await finish();
  await matrixEdits(browser,browserPage);
}

async function matrixEdits(browser,browserPage) {
  const {page,id,fill,click,press,source,setTarget,writes,button,shot,finish} =
    await browserPage(browser,320,680,1,false,null,'matrix-edits');
  const cell=(r,c)=>page.locator('#matrixEditor [data-row="'+r+'"][data-column="'+c+'"]');
  const action=(axis,name)=>page.locator('#matrixEditor [data-axis="'+axis+'"][data-action="'+name+'"]');
  const open=async()=>{ await press('Alt+4'); await click('openMatrix'); };
  async function cursor(r,c) {
    assert.ok((await id('matrixPosition').innerText()).includes('Строка '+(r+1)+', столбец '+(c+1)));
    assert.ok(await cell(r,c).evaluate(el=>{
      const {x,y,width,height}=el.getBoundingClientRect();
      return el===document.activeElement && el.contains(document.elementFromPoint(x+width/2,y+height/2));
    }));
    assert.ok(await id('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      document.documentElement.scrollWidth<=innerWidth+1));
  }
  await id('format').selectOption('latex');
  await fill(latex([['1','2','3'],['4','5','6']])+'+z');
  await open();
  await cell(1,0).click();
  await action('column','after').click();
  await cursor(1,1);
  await click('applyMatrix');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'editor');
  await press('x');
  assert.deepEqual(tree(await source()),tree(latex([['1','','2','3'],['4','x','5','6']])+'+z'));
  await open();
  await cursor(1,1);
  await press('Escape');
  await id('dialog').waitFor({state:'hidden'});
  const pair=latex([['x']])+'+'+latex([['a','b'],['c','d']]);
  await fill(pair);
  await open();
  await id('matrixIndex').selectOption('1');
  await cell(1,1).click();
  await action('row','remove').click();
  assert.ok(await id('confirmMatrix').isVisible());
  assert.equal(await cell(1,1).count(),1);
  await id('confirmMatrix').press('Enter');
  await cursor(0,1);
  await press('Escape');
  await id('dialog').waitFor({state:'hidden'});
  assert.equal(await source(),pair);
  await open();
  await id('matrixIndex').selectOption('1');
  await cell(1,1).click();
  await action('column','remove').click();
  await click('confirmMatrix');
  await cursor(1,0);
  await click('applyMatrix');
  assert.deepEqual(tree(await source()),tree(latex([['x']])+'+'+latex([['a'],['c']])));

  let expected;
  for(const [h,w] of [[2,3],[1,20],[2,128],[2,11]]) {
    const rows=grid(h,w), c=w-2;
    rows[0][c]='';
    const original=latex(rows);
    await fill(original);
    await open();
    await cell(0,c-1).click();
    await press('ArrowRight');
    await cursor(0,c);
    if(h===2) {
      if(w===3) await action('row','next').click();
      else await press('Shift+ArrowDown');
      rows.reverse();
    } else {
      assert.ok(await action('row','remove').isDisabled());
      await press('Shift+ArrowLeft');
      [rows[0][c-1],rows[0][c]]=[rows[0][c],rows[0][c-1]];
    }
    const selected=h===2?c:c-1;
    await cursor(h-1,selected);
    await action('column','after').click();
    await cursor(h-1,selected+1);
    rows.forEach(line=>line.splice(selected+1,0,''));
    expected=tree(latex(rows));
    assert.equal(await source(),original);
    if(w===11) await shot('narrow');
    await click('applyMatrix');
    assert.deepEqual(tree(await source()),expected);
    if(w===128) {
      assert.ok(await id('editor').evaluate(f=>f.disabled));
      assert.ok(await id('source').isEditable());
      assert.match(await id('warning').innerText(),/256/);
    }
    await click('undo');
    assert.equal(await source(),original);
    await click('redo');
    assert.deepEqual(tree(await source()),expected);
  }

  await page.locator('.fw-save').click();
  await page.locator('.fw-name input').fill('Матрица после перестановки');
  await press('Enter');
  await page.locator('.fw-dialog').waitFor({state:'hidden'});
  await click('clear');
  await page.locator('[aria-controls="library"]').click();
  await page.locator('.fw-insert').first().click();
  assert.deepEqual(tree(await source()),expected);
  await setTarget('mathml');
  await click('copyAs');
  // More than one empty cell can require scrolling the warning list.
  const confirm=page.getByRole('button',{name:'Скопировать',exact:true});
  if (await confirm.isDisabled()) {
    const warnings=id('copy-warnings');
    assert.ok(await warnings.evaluate(el=>el.scrollHeight>el.clientHeight));
    await warnings.focus();
    await press('End');
  }
  await button('Скопировать');
  const xml=(await writes()).at(-1);
  assert.deepEqual(tree(xml,'mathml'),expected);
  await click('clear');
  await id('format').selectOption('mathml');
  await fill(xml);
  await open();
  await cell(1,10).click();
  await cursor(1,10);
  await press('Escape');
  await id('dialog').waitFor({state:'hidden'});
  await page.locator('#navigation [aria-controls="docx"]').click();
  await click('dw-single');
  const pending=page.waitForEvent('download');
  await click('dw-confirm');
  const doc=openDocx(await readFile(await (await pending).path()));
  assert.equal(doc.objects.length,1);
  assert.deepEqual(tree(doc.objects[0].omml,'omml'),expected);
  await finish();
}
