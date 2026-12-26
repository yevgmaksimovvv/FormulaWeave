export function observeOverflow(editor,field) {
  // MathLive scrolls its exposed 'content' part when Home, End or the arrow keys move the caret.
  const content=editor.shadowRoot?.querySelector('[part~="content"]');
  if(!content) return ()=>{};
  let frame=0;
  function refresh() {
    frame=0;
    const left=content.scrollLeft;
    const right=content.scrollWidth-content.clientWidth-left;
    field.classList.toggle('more-left', left>1);
    field.classList.toggle('more-right', right>1);
  }
  function schedule() {
    if(!frame) frame=requestAnimationFrame(refresh);
  }
  content.addEventListener('scroll',schedule,{passive:true});
  new ResizeObserver(schedule).observe(content);
  new MutationObserver(schedule).observe(content,{childList:true});
  document.fonts.addEventListener('loadingdone',schedule);
  return schedule;
}
