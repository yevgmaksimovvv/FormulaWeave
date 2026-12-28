import test from 'node:test';
import assert from 'node:assert/strict';
import {searchPalette} from '../../src/ui/palette.js';

test('palette matches names, aliases, glyphs and exact case-sensitive TeX first',()=>{
  for(const [name,glyph,latex,queries] of [
    ['Принадлежит','∈','\\in',[' ПРИНАДЛЕЖИТ ','element of','in']],
    ['Приблизительно равно','≈','\\approx',['примерно равно','approx']],
    ['Интеграл по контуру','∮','\\oint',['contour integral','oint']],
    ['Дельта прописная','Δ','\\Delta',[]],['Дельта','δ','\\delta',[]],
  ]) for(const query of [name,glyph,latex,...queries]) {
    const hit=searchPalette(query)[0];
    assert.ok(hit,query);
    assert.deepEqual([hit.name,hit.glyph,hit.latex,hit.template],[name,glyph,latex,null],query);
  }
  assert.deepEqual(searchPalette('≃'),[]);
});

test('palette retains template and function insertion arguments',()=>{
  for(const query of ['Дробь','fraction','\\frac']) {
    const hit=searchPalette(query)[0];
    assert.equal(hit.template,'fraction');
    assert.equal(hit.latex,'\\frac{#0}{#?}');
  }
  const sine=searchPalette('sin')[0];
  assert.equal(sine.template,null);
  assert.equal(sine.latex,'\\sin\\left(#0\\right)');
});
