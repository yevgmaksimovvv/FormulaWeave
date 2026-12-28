import {button, element} from '../library/components.js';
import {searchProject} from '../files/search.js';

function field(container,css,title,type='text') {
  const label = element('label','ff-search-field',title);
  const input = element(type === 'select' ? 'select' : 'input',css);
  if (type !== 'select') input.type = type;
  if (type === 'file') input.accept = '.tex';
  if (type === 'text') {
    input.maxLength = 128;
    input.spellcheck = false;
    input.autocomplete = 'off';
  }
  label.append(input);
  container.append(label);
  return input;
}

const caption = hit => hit.name + ' · ' + hit.environment + ' · строка ' + hit.line;

export function projectSearch(output,say,run) {
  const panel = element('div','ff-search-panel');
  const files = field(panel,'ff-search-files','До 16 файлов .tex в UTF-8','file');
  files.multiple = true;
  const mode = field(panel,'ff-search-mode','Искать в формулах','select');
  mode.append(new Option('Знаменатель по структуре','denominator'),new Option('Точный текст · только чтение','text'));
  const query = field(panel,'ff-query','Что найти');
  query.placeholder = 'x+1';
  const find = button('Найти','ff-find primary');
  const results = element('div','ff-search-results');
  panel.append(element('p','ff-muted','Окружения equation, align, gather и cases. Для замены нужна дробь \\frac с обеими группами в фигурных скобках.'),find,results);
  output.append(panel);
  function clear() {
    results.replaceChildren();
    say();
  }
  files.onchange = mode.onchange = query.oninput = clear;
  query.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      find.click();
    }
  };
  find.onclick = async () => {
    clear();
    const editable = mode.value === 'denominator';
    const data = await run(() => searchProject(files.files,query.value,mode.value));
    if (!data) return find.focus();
    const message = 'Совпадений — ' + data.hits.length + '.';
    say(message);
    if (data.skipped.length) {
      const skips = element('details','ff-skips');
      skips.append(element('summary','','Пропуски'));
      for (const s of data.skipped) skips.append(element('p','',s.name + ' · строка ' + s.line + '. ' + s.message));
      results.append(skips);
    }
    for (const hit of data.hits) {
      const link = button('','ff-hit');
      const context = element('code');
      context.append(hit.source.slice(Math.max(0,hit.start-16),hit.start),element('mark','',hit.value),hit.source.slice(hit.end,hit.end+16));
      link.append(element('span','',caption(hit)),context);
      results.append(link);
      link.onclick = () => {
        const detail = element('div','ff-search-panel');
        const back = button('К результатам','ff-back');
        const area = element('textarea','ff-text ff-location');
        area.readOnly = true;
        area.wrap = 'off';
        area.rows = 5;
        area.setAttribute('aria-label',caption(hit));
        area.value = hit.source;
        detail.append(back,element('strong','',caption(hit)),area);
        back.onclick = () => {
          output.replaceChildren(panel);
          say(message);
          link.focus();
        };
        say();
        if (editable) edit(detail,hit,data.copy,run);
        output.replaceChildren(detail);
        const start = hit.source.slice(0,hit.start).replace(/\r\n/g,'\n').length;
        area.focus();
        area.setSelectionRange(start,start+hit.value.replace(/\r\n/g,'\n').length);
        area.scrollTop = Math.max(0,hit.line-2)*parseFloat(getComputedStyle(area).lineHeight);
      };
    }
    (results.querySelector('.ff-hit') || find).focus();
  };
}

function edit(detail,hit,copy,run) {
  const value = field(detail,'ff-replacement','Новый знаменатель вместо «' + hit.value + '»');
  const label = element('label','ff-consent');
  const confirm = element('input','ff-confirm');
  confirm.type = 'checkbox';
  label.append(confirm,'Подтверждаю одну замену в отдельной копии');
  detail.append(label);
  const verify = field(detail,'ff-verify','Чтобы сверить и сохранить копию, снова выберите ' + hit.name,'file');
  confirm.onchange = () => { verify.disabled = !confirm.checked || confirm.disabled; };
  value.oninput = () => {
    confirm.disabled = !value.value.trim() || value.value === hit.value;
    confirm.checked = false;
    verify.value = '';
    confirm.onchange();
  };
  value.oninput();
  verify.onchange = async () => {
    const file = verify.files[0];
    if (!file || verify.disabled || !confirm.checked) return;
    value.oninput();
    await run(() => copy(hit,value.value,file),true);
    if (detail.isConnected) value.focus();
  };
}
