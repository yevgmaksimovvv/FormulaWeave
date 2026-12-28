import { serializeFormula } from '../core/index.js';
import { unitTree } from '../session/units.js';

const $=id=>document.getElementById(id);
export function showUnit({session,binding,source,dialogs,update}) {
  const current=binding.checkpoint();
  const {view}=session.current;
  const {value,selectionStart:start,selectionEnd:end}=source;
  dialogs.open('Единица измерения','<p>'+(start===end ? 'Вставка у курсора' : 'Замена выделения')+
    ' в строке «Быстрый ввод». Сохраните нужные пробелы в записи.</p>'+
    '<label>Вариант<select id="unitPreset"><option value="custom">Своя запись</option></select></label>'+
    '<label>Запись единицы<textarea id="unitValue" rows="2" spellcheck="false" placeholder="Например, м/с²" aria-describedby="unitMessage"></textarea></label>'+
    '<code id="unitPreview"></code><p id="unitMessage" role="status"></p>'+
    '<p>После сохранения в Word или Writer сверьте пробелы, прямое начертание и степень. Если они изменились, верните исходник или вставьте единицу обычным текстом.</p>'+
    '<button id="applyUnit" class="primary">Применить</button>');
  const preset=$('unitPreset'), input=$('unitValue'), apply=$('applyUnit');
  const preview=$('unitPreview'), message=$('unitMessage');
  for(const unit of ['m','kg','kg·m·s⁻²','m/s²','м/с','м/с²','°C','°С','K','Па','Н']) {
    const suffix=unit==='°C' ? ' · латинская C' : unit==='°С' ? ' · кириллическая С' : '';
    preset.add(new Option(unit+suffix,unit));
  }
  let custom=value.slice(start,end);
  input.value=custom;
  function refresh() {
    apply.disabled=true;
    preview.textContent='';
    try {
      preview.textContent=serializeFormula(unitTree(input.value),'latex').text;
      message.textContent=[input.value.includes('C') && 'Латинская C (U+0043)',
        input.value.includes('С') && 'Кириллическая С (U+0421)'].filter(Boolean).join(' · ');
      apply.disabled=false;
    } catch(error) {message.textContent=error.message;}
  }
  preset.onchange=()=>{input.value=preset.value==='custom' ? custom : preset.value;refresh();};
  input.oninput=()=>{preset.value='custom';custom=input.value;refresh();};
  apply.onclick=()=>{
    if(!apply.isConnected || !$('dialog').open) return;
    if(!current() || session.current.view!==view || source.value!==value) {
      message.textContent='Формула изменилась. Выделите единицу ещё раз.';
      apply.disabled=true;
      return;
    }
    let caret;
    try {caret=session.applyUnit(value,start,end,input.value);}
    catch(error) {message.textContent=error.message;return;}
    $('dialog').close();
    update();
    source.focus();
    source.setSelectionRange(caret,caret);
  };
  refresh();
  preset.focus();
}
