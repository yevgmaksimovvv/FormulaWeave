const strokes = {
  search:'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0Zm-2 6 6 6',
  outline:'M4 5h4v4H4zM16 3h4v4h-4zM16 10h4v4h-4zM16 17h4v4h-4zM8 7h3V5h5m-5 2v12h5m-5-7h5',
  undo:'M9 4 3 10l6 6m-5.5-6H15a5.5 5.5 0 0 1 0 11',
  redo:'m15 4 6 6-6 6m5.5-6H9a5.5 5.5 0 0 0 0 11',
  clear:'m11 20-1.6-.1L3 13.5A2 2 0 0 1 3 11l8-8a2 2 0 0 1 3 0l6.5 6.5a2 2 0 0 1 0 2.8L13 20Zm-4-13 9.5 9.5M11 20h10.5',
  copy:'M10 8.5h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM15.5 5V4.5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2V13a2 2 0 0 0 2 2h.1',
  menu:'m6 9 6 6 6-6',
  book:'M12 6C9 4.1 5.6 3.8 2 4.7v14c3.9-1 7.4-.5 10 1.1 2.6-1.6 6.1-2 10-1.1v-14c-3.6-.9-7-.6-10 1.3Zm0 0v13.8',
  shield:'M12 2C9 4 6 5 3.8 5.3v6C4 16.5 7 19.8 12 22c5-2.2 8-5.5 8.2-10.7v-6C18 5 15 4 12 2Zm-4 9.8 2.9 2.9L16 9.6',
  keyboard:'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm1.8 3.8h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15.4h8',
  help:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM9.1 9a3 3 0 0 1 5.9 1c0 1.8-3 2-3 4m0 3h.1',
  close:'m6 6 12 12M18 6 6 18',
  plus:'M5 12h14M12 5v14',
  minus:'M5 12h14',
  expand:'M9 4H4v5m11-5h5v5M9 20H4v-5m11 5h5v-5',
  collapse:'M4 9h5V4m11 5h-5V4M4 15h5v5m11-5h-5v5',
  code:'M7 6.5 1.5 12 7 17.5m10-11 5.5 5.5-5.5 5.5M14.4 3l-4.8 18',
  ready:'M20 6 9.5 17 4 11.5',
  checked:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM7.9 12l2.8 2.8L16.6 9',
  alert:'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM12 7v6m0 3.2h.1',
};
export function icon(name){
  return `<svg class="icon ${name}" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${strokes[name]}"/></svg>`;
}
export const mark = `<svg width="40" height="40" class="mark" aria-hidden="true" viewBox="0 0 40 40" fill="none">
<path d="M4 17h3.4c3 0 4.8 1.6 5.8 4.3L17 32" stroke="#1CA5A6" stroke-width="5.8" stroke-linecap="round"/>
<path d="M5 27c3.4 5 8.6 8.1 12 4.5C22.8 25.4 17.9 7 29.8 7c2.4 0 4.4 1 5.5 2.4" stroke="#5146D8" stroke-width="6.1" stroke-linecap="round"/>
<path d="M13.5 17.5H30" stroke="#5146D8" stroke-width="5.8" stroke-linecap="round"/>
</svg>`;
const slot = (x,y,w=11,h=11)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.6" class="slot"/>`;
const path = d=>`<path d="${d}"/>`;
const glyph = (g,x,y,size,style='')=>`<text x="${x}" y="${y}" font-size="${size}" class="${style}">${g}</text>`;
const base=glyph('x',7,28,29,'var');
const structures = {
  fraction: slot(16,3,12,10)+path('M10 17h24')+slot(16,21,12,10),
  root: path('M4 18l4-2.5L13 27 19 6h21')+slot(22,12,14,14),
  power: base+slot(24.5,3),
  index: glyph('x',7,22,29,'var')+slot(24.5,20),
  brackets: path('M13 3C6 10 6 24 13 31M31 3c7 7 7 21 0 28')+slot(15.7,10.5,12.6,13),
  absolute: path('M10 4v26M34 4v26')+slot(15.7,10.5,12.6,13),
  sum: path('M25 10V7.5H9L18 17 9 26.5H25V24')+slot(29,12,10,10),
  integral: path('M22.8 4.2C21.2 1.3 17.8 1.9 17.2 6.6l-3.9 20.7c-.8 4.8-4 5.3-5.4 2.2')+slot(23,11,12,12),
  limit: glyph('lim',2,20,19)+slot(31,8,10,11)+path('M6 27h15m-4-3 4 3-4 3'),
  matrix: path('M9 3H5v28h4M35 3h4v28h-4')+slot(11.5,6.5,8,8)+slot(24.5,6.5,8,8)+slot(11.5,19.5,8,8)+slot(24.5,19.5,8,8),
};
export function templateIcon(name) {
  return `<svg class="structure" aria-hidden="true" viewBox="0 0 44 34" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round" fill="none">${structures[name]}</svg>`;
}
