export function populateOptions(element, mapping) {
  for(const [key,name] of Object.entries(mapping)) element.add(new Option(name,key));
}

export function createShell() {
  const navigation=document.getElementById('navigation');
  const workspace=document.getElementById('workspace');
  const actions=document.getElementById('extensionActions');
  const notification=document.getElementById('notification');
  const panels=new Map();
  let active='editor', timer;
  function positionNotification() {
    notification.style.removeProperty('left');
    if(!notification.hidden && !navigation.hidden && innerWidth>950) {
      // Prefer the gap in the header when panels are present.
      const left=navigation.getBoundingClientRect().right;
      const right=document.querySelector('.meta').getBoundingClientRect().left;
      if(right-left>notification.offsetWidth+10) notification.style.left=(left+right-innerWidth)+'px';
    }
  }
  window.addEventListener('resize',positionNotification);
  new ResizeObserver(positionNotification).observe(navigation);
  function notify(message,kind='info') {
    clearTimeout(timer);
    notification.className=kind;
    notification.textContent=message;
    notification.hidden=!message;
    positionNotification();
    if(message) timer=setTimeout(()=>{notification.hidden=true;},kind==='success'?2600:7500);
  }
  function openPanel(id='editor') {
    if(!panels.has(id)) throw Error('Этот раздел редактора недоступен.');
    active=id;
    document.body.classList.remove('expanded');
    for(const [key,{panel,button}] of panels) {
      panel.hidden=key!==id;
      if(key===id) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    }
    if(id==='editor') window.dispatchEvent(new Event('resize'));
  }
  function attach(id,label,panel) {
    const button=document.createElement('button');
    button.textContent=label;
    button.setAttribute('aria-controls',panel.id);
    button.onclick=()=>openPanel(id);
    navigation.append(button);
    panels.set(id,{panel,button});
  }
  function checkID(id) {
    if(!/^[a-z][a-z0-9_-]*$/i.test(id) || panels.has(id) || document.getElementById(id)) {
      throw Error('Разделу или команде нужен уникальный идентификатор.');
    }
  }
  function addPanel({id,label}) {
    checkID(id);
    const panel=document.createElement('section');
    panel.id=id;
    panel.hidden=true;
    panel.setAttribute('aria-label',label);
    workspace.append(panel);
    attach(id,label,panel);
    navigation.hidden=false;
    return panel;
  }
  function addAction({id,label,title,primary=false,onClick}) {
    checkID(id);
    const button=document.createElement('button');
    button.id=id;
    button.textContent=label;
    if(title) button.title=title;
    if(primary) button.className='primary';
    button.onclick=async event=>{
      try {await onClick(event);}
      catch(error) {notify(error.message,'error');}
    };
    actions.append(button);
    actions.hidden=false;
    return button;
  }
  attach('editor','Редактор',document.getElementById('editorPanel'));
  openPanel();
  return {notify,addPanel,addAction,openPanel,getPanel:()=>active};
}
