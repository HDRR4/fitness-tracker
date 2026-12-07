import { groupExercises, workoutTitle } from './workout-title.mjs?v=21';
import { api, publishableKey } from './config.js';

const $ = selector => document.querySelector(selector);
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const message = (text = '', error = false) => {
  const status = $('#status');
  status.hidden = !text;
  status.textContent = text;
  status.dataset.error = String(error);
};
let session, refreshInFlight, catalog = [], items = [], draftId, startedAt;
let draftName = '', draftNotes = '';
let offset = 0;
let draggedExercise = null;
const pageSize = 20;
const themeSetting = $('#theme');
const themes = new Set(['auto','light','dark']);
const savedTheme = localStorage.getItem('ironlog-theme');
const initialTheme = themes.has(savedTheme) ? savedTheme : 'auto';
themeSetting.querySelector('option[value="' + initialTheme + '"]').selected = true;
document.documentElement.dataset.theme = initialTheme;
themeSetting.addEventListener('change', () => {
  document.documentElement.dataset.theme = themeSetting.value;
  localStorage.setItem('ironlog-theme', themeSetting.value);
});

const sessionKey = 'ironlog-session';

function setSession(value) {
  session = value;
  if (value) localStorage.setItem(sessionKey, JSON.stringify(value));
  else localStorage.removeItem(sessionKey);
  sessionStorage.removeItem(sessionKey);
}
async function request(path, { method = 'GET', data, token, extra = {} } = {}) {
  const response = await fetch(api + path, {
    method, cache: 'no-store',
    headers: { apikey: publishableKey, ...(token && { Authorization: 'Bearer ' + token }),
      ...(data !== undefined && { 'Content-Type': 'application/json' }), ...extra },
    body: data === undefined ? undefined : JSON.stringify(data)
  });
  const result = (response.headers.get('content-type') || '').includes('application/json')
    ? await response.json() : null;
  if (!response.ok) {
    const authErrors = {
      invalid_credentials: 'פרטי הכניסה שגויים. אם אין לך חשבון IronLog, לחץ על יצירת חשבון.',
      email_not_confirmed: 'יש לאמת את כתובת האימייל לפני הכניסה.',
      email_address_not_authorized: 'שירות האימייל של IronLog לא מורשה לשלוח אימות לכתובת הזו.',
      email_address_invalid: 'כתובת האימייל אינה תקינה.',
      weak_password: 'יש לבחור סיסמה חזקה יותר.',
      signup_disabled: 'הרשמה לחשבונות חדשים אינה זמינה כרגע.',
      over_email_send_rate_limit: 'נשלחו יותר מדי הודעות אימות. אפשר לנסות שוב מאוחר יותר.'
    };
    const explanation = Object.hasOwn(authErrors, result?.error_code) && authErrors[result.error_code];
    const error = new Error(explanation || 'הפעולה נכשלה (' + response.status + ').');
    error.status = response.status;
    throw error;
  }
  return result;
}
async function token() {
  if (!session) throw new Error('יש להיכנס לחשבון.');
  if (session.expires_at > Date.now() / 1000 + 60) return session.access_token;
  if (!refreshInFlight) {
    const current = session;
    refreshInFlight = request('/auth/v1/token?grant_type=refresh_token',
      { method: 'POST', data: { refresh_token: current.refresh_token } })
      .then(value => {
        if (session !== current) throw new Error('החשבון הוחלף.');
        setSession(value);
        return value.access_token;
      })
      .catch(error => {
        if (session === current && [400,401,403].includes(error.status)) {
          signOut();
          throw new Error('תוקף ההתחברות פג. יש להיכנס מחדש.');
        }
        throw error;
      })
      .finally(() => { refreshInFlight = null; });
  }
  return refreshInFlight;
}
async function rest(path, options = {}) {
  return request('/rest/v1/' + path, { ...options, token: await token() });
}
const accountKey = name => 'ironlog-' + name + '-' + session?.user?.id;

function saveDraft() {
  if (!session?.user?.id) return;
  localStorage.setItem(accountKey('draft'), JSON.stringify({
    draftId, startedAt, items,
    name: draftName,
    notes: draftNotes
  }));
}

function restoreDraft() {
  const draft = JSON.parse(localStorage.getItem(accountKey('draft')) || 'null');
  if (!draft) return newDraft();
  ({ draftId, startedAt, items } = draft);
  draftName = draft.name || '';
  draftNotes = draft.notes || '';
  renderItems();
}

function newDraft() {
  items = [];
  draftId = crypto.randomUUID();
  startedAt = null;
  draftName = '';
  draftNotes = '';
  $('#workout').reset();
  renderItems();
}
function signOut() {
  setSession(null);
  catalog = [];
  newDraft();
  $('#history-list').replaceChildren();
  $('#history-summary').replaceChildren();
  $('#workout-summary').replaceChildren();
  $('#workout-summary').hidden = true;
  $('#program-list').replaceChildren();
  $('#progress-phase').replaceChildren();
  $('#progress-summary').replaceChildren();
  $('#progress-trend').replaceChildren();
  clearPhotoPreviews();
  $('#body-records').open = false;
  $('#measurement-form').reset();
  $('#photo-form').reset();
  $('#restore-form').reset();
  $('#body-measures').replaceChildren();
  $('#progress-photos').replaceChildren();
  for (const id of ['photo-compare','home-week','home-next','calendar-grid','restrictions','profile-email']) $('#'+id).replaceChildren();
  $('#profile-form').reset();
  $('#profile-form [name=next_program]').replaceChildren();
  $('#activity-form').reset();
  blockedMuscles.clear();
  $('#program-editor').open = false;
  $('#catalog-list').replaceChildren();
  $('#search').value = '';
  $('#catalog-favorites').checked = false;
  $('#catalog-phase-only').checked = false;
  $('#muscle-list').replaceChildren();
  $('#phase-editor').open = false;
  $('#phase-settings').replaceChildren();
  $('#muscle-map').replaceChildren();
  $('#workspace').hidden = true;
  $('#logout').hidden = true;
  $('#auth').hidden = false;
}
function task(handler) {
  return async event => {
    try { await handler(event); }
    catch (error) { message(error instanceof TypeError ? 'אין חיבור לשרת. אפשר לנסות שוב.' : error.message, true); }
  };
}
async function enter() {
  const owner = session.user.id;
  const key = accountKey('catalog');
  try {
    const remoteCatalog = await rest('exercises?select=id,name_he,name_en,metric,equipment,cues,exercise_muscles(role,muscles(id,name_he))&order=name_he');
    if (session?.user?.id !== owner) return;
    catalog = remoteCatalog;
    localStorage.setItem(key, JSON.stringify(catalog));
  } catch (error) {
    if (session?.user?.id !== owner) return;
    const cached = localStorage.getItem(key);
    if (!(error instanceof TypeError) || !cached) throw error;
    catalog = JSON.parse(cached);
  }
  $('#auth').hidden = true;
  $('#workspace').hidden = false;
  $('#logout').hidden = false;
  blockedMuscles.clear();
  for (const id of JSON.parse(localStorage.getItem(accountKey('restricted')) || '[]')) blockedMuscles.add(id);
  renderExercisePicker(true);
  void refreshRestrictions().catch(()=>{});
  restoreDraft();
  updateRestTimer();
  await view('log');
  void syncPending();
}
async function authenticate(signup) {
  const form = $('#auth-form');
  if (!form.reportValidity()) return;
  const buttons = Array.from(form.querySelectorAll('button'));
  const data = Object.fromEntries(new FormData(form));
  if (signup && data.password.length < 8) {
    message('בחרו סיסמה בת 8 תווים לפחות.', true);
    return;
  }
  buttons.forEach(button => { button.disabled = true; });
  try {
    const result = await request(signup ? '/auth/v1/signup?redirect_to=' +
      encodeURIComponent(new URL('./', location.href).href) : '/auth/v1/token?grant_type=password',
      { method: 'POST', data });
    form.reset();
    if (!result.access_token) {
      message('פתחו את הודעת האימות באימייל ואז חזרו לכאן כדי להיכנס.');
      return;
    }
    setSession(result);
    await enter();
  } finally { buttons.forEach(button => { button.disabled = false; }); }
}
$('#auth-form').addEventListener('submit', task(async event => {
  event.preventDefault();
  await authenticate(false);
}));
$('#signup').addEventListener('click', task(() => authenticate(true)));
$('#logout').addEventListener('click', task(async () => {
  const accessToken = session?.access_token;
  signOut();
  message('יצאתם מהחשבון.');
  if (accessToken) await request('/auth/v1/logout?scope=local', { method: 'POST', token: accessToken });
}));
const copiedSet = ({ weight, reps, side }) => ({ weight: Number(weight), reps, ...(side && side !== 'both' && {side}), planned: true });
const blankSet = exercise => ({ weight: 0, reps: exercise.metric === 'seconds' ? 30 : 8 });
function renderExercisePicker(restorePosition = false) {
  const picker = $('#exercise-picker');
  const scroll = picker.scrollTop;
  picker.replaceChildren();
  for (const [label, exercises] of groupExercises(catalog.filter(exercise => !isRestricted(exercise)))) {
    const section = node('section');
    section.dataset.group = label;
    section.append(node('h3',label));
    const buttons = node('div',undefined,'exercise-buttons');
    for (const exercise of exercises) {
      buttons.append(action(exercise.name_he, () => {
        localStorage.setItem(accountKey('catalog-group'),label);
        addExercise(exercise);
      },'subtle'));
    }
    section.append(buttons);
    picker.append(section);
  }
  if (!picker.childElementCount) picker.append(node('p','אין תרגילים זמינים.'));
  const last = restorePosition && localStorage.getItem(accountKey('catalog-group'));
  const section = last && [...picker.children].find(element=>element.dataset.group===last);
  picker.scrollTop = section ? section.offsetTop-picker.children[0].offsetTop : scroll;
}

function addExercise(exercise) {
  if (!exercise || items.length >= 40) return;
  if (isRestricted(exercise)) {message('התרגיל מערב שריר שסומן בהגבלות העומס.',true);return;}
  startedAt ||= new Date().toISOString();
  localStorage.setItem(accountKey('last-picked-exercise'), exercise.id);
  const item = { exercise, sets: [blankSet(exercise)] };
  items.push(item);
  renderItems();
  saveDraft();
  void loadPrevious(item, true);
  $('#items').lastElementChild?.scrollIntoView({block:'start'});
}

const sliderRanges = {
  weight: { label: 'משקל', unit: 'ק״ג', min: 0, max: 150, increment: 8 },
  reps: { label: 'חזרות', unit: 'חזרות', min: 1, max: 30, increment: 1 },
  seconds: { label: 'משך', unit: 'שניות', min: 1, max: 120, increment: 1 }
};

const weightRanges = { legpress: { max: 245 } };

function slider(model, name, kind, item) {
  const { exercise, equipment } = item;
  const range = sliderRanges[kind];
  const { label, unit, min, max, increment } = kind === 'weight'
    ? { ...range, ...weightRanges[exercise.id], ...equipmentRange(equipment) } : range;
  const formatter = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 2 });
  const container = node('div', undefined, 'slider-field');
  const caption = node('label', undefined, 'slider-caption');
  const input = node('input');
  input.type = 'range';
  input.id = crypto.randomUUID();
  const intervals = Math.floor((max - min) / increment);
  input.min = '0';
  input.max = String(intervals);
  input.step = '1';
  input.dir = 'ltr';
  caption.htmlFor = input.id;
  caption.append(node('span', label));
  const value = node('span', undefined, 'slider-value');
  value.setAttribute('aria-hidden', 'true');
  caption.append(value);

  const precise = node('input');
  precise.type = 'number';
  precise.inputMode = kind === 'weight' ? 'decimal' : 'numeric';
  precise.min = String(min);
  precise.max = String(max);
  precise.step = String(kind === 'weight' ? Math.min(1, increment) : 1);
  precise.setAttribute('aria-label', label + ' מדויק');
  const valueAt = index => Math.min(max, min + index * increment);
  const indexAt = current => Math.min(intervals, Math.round((current - min) / increment));

  function display(next, edited = true) {
    if (edited) {
      model[name] = Math.min(max, Math.max(min, next));
      model.edited = true;
      saveDraft();
    }
    const current = model[name];
    input.value = String(indexAt(current));
    precise.value = String(current);
    value.textContent = formatter.format(current) + ' ' + unit;
    input.setAttribute('aria-valuetext', value.textContent);
    decrease.disabled = current <= min;
    increase.disabled = current >= max;
  }

  const decrease = action('−', () => display(Number(model[name]) - 1), 'slider-step');
  const increase = action('+', () => display(Number(model[name]) + 1), 'slider-step');
  decrease.setAttribute('aria-label', 'הפחתת ' + label);
  increase.setAttribute('aria-label', 'הגדלת ' + label);
  if (kind === 'weight') {
    decrease.textContent = '−1';
    increase.textContent = '+1';
    decrease.setAttribute('aria-label', 'הפחתת משקל בקילוגרם אחד');
    increase.setAttribute('aria-label', 'הגדלת משקל בקילוגרם אחד');
    caption.firstChild.textContent = 'משקל · מדרגות 8 ק״ג';
  }
  input.addEventListener('input', () => display(valueAt(Number(input.value))));
  precise.addEventListener('change', () => {
    const step = Number(precise.step);
    const next = Number(precise.value);
    if (!precise.value || !Number.isFinite(next)) return display(model[name], false);
    display(Math.round(next / step) * step);
  });
  const controls = node('div', undefined, 'slider-controls');
  controls.dir = 'ltr';
  controls.append(decrease, input, increase);
  const exact = node('details');
  exact.append(node('summary', 'הזנה מדויקת'), precise);
  container.append(caption, controls, exact);
  if (kind === 'weight') {
    const choices = node('details');
    choices.append(node('summary', 'אפשרויות משקל'));
    const recent = new Set();
    for (const row of item.previous ?? []) {
      for (const set of row.sets) {
        const weight = Number(set.weight);
        if (weight >= min && weight <= max && recent.size < 5) recent.add(weight);
      }
    }
    if (recent.size) {
      choices.append(node('p', 'משקלים אחרונים במכשיר'));
      const buttons = node('div', undefined, 'row');
      for (const weight of recent) {
        buttons.append(action(formatter.format(weight) + ' ק״ג', () => display(weight), 'subtle'));
      }
      choices.append(buttons);
    }
    const targets = item.sets.filter(set => !set.completed && set !== model);
    if (targets.length) {
      choices.append(action('החלת המשקל על שאר הסטים שטרם אושרו', () => {
        for (const set of targets) {
          set.weight = model.weight;
          set.edited = true;
        }
        saveDraft();
        renderItems();
      }, 'subtle'));
    }
    if (recent.size || targets.length) container.append(choices);
  }
  display(model[name], false);
  return container;
}
function action(text, callback, className) {
  const button = node('button', text, className);
  button.type = 'button';
  button.addEventListener('click', callback);
  return button;
}
function removeWithUndo(collection, index, label) {
  const owner = session?.user?.id;
  const workout = draftId;
  const [removed] = collection.splice(index,1);
  renderItems();
  saveDraft();
  message(label);
  const undo = action('ביטול', () => {
    if (!owner || session?.user?.id !== owner || draftId !== workout ||
        (collection !== items && !items.some(item => item.sets === collection))) return;
    collection.splice(index,0,removed);
    renderItems();
    saveDraft();
    message('הפעולה בוטלה.');
  },'subtle');
  $('#status').append(' ',undo);
}

function renderItems() {
  const finish = $('#workout button[type=submit]');
  const hasPending = items.some(item => item.sets.some(set => !set.completed));
  const hasCompleted = items.some(item => item.sets.some(set => set.completed));
  finish.textContent = hasPending && hasCompleted ? 'סיום עם הסטים שאושרו' : 'שמירת אימון';
  $('#items').replaceChildren(...items.map((item, itemIndex) => {
    const panel = node('section', undefined, 'panel');
    const title = node('div', undefined, 'row spread');
    title.append(node('h2', item.exercise.name_he),
      action('הסרת תרגיל', () => removeWithUndo(items, itemIndex, 'התרגיל הוסר.'), 'subtle'));
    const move = direction => {
      const next = itemIndex + direction;
      if (next < 0 || next >= items.length) return;
      [items[itemIndex], items[next]] = [items[next], items[itemIndex]];
      renderItems();
      saveDraft();
    };
    const controls = node('div', undefined, 'row');
    const up = action('העברה למעלה', () => move(-1), 'subtle');
    const down = action('העברה למטה', () => move(1), 'subtle');
    up.disabled = itemIndex === 0;
    down.disabled = itemIndex === items.length - 1;
    const duplicateItem = action('שכפול תרגיל', () => {
      if (items.length >= 40) return;
      items.splice(itemIndex + 1, 0, { exercise:item.exercise, equipment:item.equipment, superset:item.superset, sets:item.sets.map(copiedSet) });
      renderItems();
      saveDraft();
    }, 'subtle');
    duplicateItem.disabled = items.length >= 40;
    controls.append(up, down, duplicateItem, replaceExercise(item));
    const grip = node('span','↕');
    grip.draggable = true;
    grip.setAttribute('aria-label','גרירה לשינוי סדר תרגילים');
    grip.addEventListener('dragstart', event => {
      draggedExercise = item;
      event.dataTransfer.setData('text/plain', String(itemIndex));
    });
    grip.addEventListener('dragend', () => { draggedExercise = null; });
    panel.addEventListener('dragover', event => { if (draggedExercise) event.preventDefault(); });
    panel.addEventListener('drop', event => {
      if (!draggedExercise) return;
      event.preventDefault();
      const from = items.indexOf(draggedExercise);
      draggedExercise = null;
      if (from < 0 || from === itemIndex) return;
      const [moved] = items.splice(from, 1);
      items.splice(itemIndex, 0, moved);
      renderItems();
      saveDraft();
    });
    const group = node('select');
    group.setAttribute('aria-label','קבוצת סופרסט עבור ' + item.exercise.name_he);
    for (const label of ['','A','B','C','D']) {
      const option=node('option',label ? 'סופרסט '+label : 'ללא סופרסט');
      option.value=label;
      group.append(option);
    }
    group.value=item.superset || '';
    group.addEventListener('change',()=>{ item.superset=group.value; saveDraft(); renderItems(); });
    controls.append(group);
    grip.className='reorder-handle';
    grip.addEventListener('pointerdown',event=>{
      if(event.pointerType==='mouse')return;
      grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointerup',event=>{
      if(event.pointerType==='mouse' || !grip.hasPointerCapture(event.pointerId))return;
      const target=document.elementFromPoint(event.clientX,event.clientY)?.closest('#items > section');
      if(target)move([...$('#items').children].indexOf(target)-itemIndex);
    });
    title.prepend(grip);
    const machine = equipmentEditor(item);
    const list = node('div', undefined, 'sets');
    item.sets.forEach((set, index) => {
      const row = node('div', undefined, 'set');
      const remove = action('×', () => removeWithUndo(item.sets, index, 'הסט הוסר.'), 'remove');
      remove.disabled = item.sets.length === 1;
      remove.setAttribute('aria-label', 'הסרת סט ' + (index + 1));
      const heading = node('div', undefined, 'row spread');
      heading.append(node('strong', 'סט ' + (index + 1)), remove);
      const confirm = action(set.completed ? 'ביטול אישור' : 'אישור סט', () => {
        set.completed = !set.completed;
        const next = item.sets[index + 1];
        if (set.completed) {
          const moreInRound=item.superset && items.some(other=>other!==item && other.superset===item.superset &&
            other.sets.filter(s=>s.completed).length<item.sets.filter(s=>s.completed).length && other.sets.some(s=>!s.completed));
          item.restUntil=moreInRound ? 0 : Date.now() + 1000 * (item.equipment?.rest_seconds ?? 90);
          if (next && !next.edited && !next.planned && !next.completed) {
            next.weight = set.weight;
            next.reps = set.reps;
            next.side = set.side;
          }
        }
        renderItems();
        saveDraft();
        updateRestTimer();
        if (set.completed && item.superset) {
          const rotation=[...items.slice(itemIndex+1),...items.slice(0,itemIndex)];
          const next=rotation.find(other=>other.superset===item.superset && other.sets.some(s=>!s.completed));
          if(next)$('#items').children[items.indexOf(next)]?.scrollIntoView({block:'start'});
        }
      }, set.completed ? 'subtle' : 'primary');
      confirm.setAttribute('aria-pressed', String(Boolean(set.completed)));
      let gesture;
      heading.addEventListener('touchstart', event => {
        if (event.touches.length !== 1 || event.target.closest('button')) return;
        const point = event.touches[0];
        gesture = [point.clientX, point.clientY];
      }, {passive:true});
      heading.addEventListener('touchcancel', () => { gesture = null; });
      heading.addEventListener('touchend', event => {
        if (!gesture) return;
        const [x,y] = gesture;
        gesture = null;
        const point = event.changedTouches[0];
        if (Math.abs(point.clientY-y)>=30) return;
        if (point.clientX-x>=56) confirm.click();
        if (point.clientX-x<=-56 && !remove.disabled) remove.click();
      }, {passive:true});
      const duplicate = action('שכפול סט', () => {
        item.sets.splice(index + 1, 0, copiedSet(set));
        renderItems();
        saveDraft();
      }, 'subtle');
      duplicate.disabled = item.sets.length >= 30;
      row.append(heading, slider(set, 'weight', 'weight', item),
        slider(set, 'reps', item.exercise.metric === 'seconds' ? 'seconds' : 'reps', item),
        confirm, duplicate);
      const side = node('select');
      side.setAttribute('aria-label','צד לסט ' + (index + 1));
      for (const [value,label] of Object.entries({both:'שני הצדדים',right:'ימין',left:'שמאל'})) {
        const option = node('option',label);
        option.value = value;
        side.append(option);
      }
      if (set.side) side.value = set.side;
      side.addEventListener('change', () => {
        set.side = side.value;
        set.edited = true;
        saveDraft();
      });
      const sides = node('details');
      sides.open = Boolean(set.side && set.side !== 'both');
      sides.append(node('summary','צד ביצוע'),side);
      row.append(sides);
      list.append(row);
    });
    const add = action('הוספת סט', () => { const last = item.sets.findLast(set => set.completed);
      item.sets.push(last ? { weight: last.weight, reps: last.reps, side:last.side } : blankSet(item.exercise));
      renderItems();
      saveDraft(); });
    add.disabled = item.sets.length >= 30;
    panel.append(title, controls, machine, comparison(item), list, add);
    return panel;
  }));
}
function replaceExercise(item) {
  const details = node('details');
  details.append(node('summary','החלפת תרגיל'));
  const primary = new Set(item.exercise.exercise_muscles?.filter(link => link.role === 'primary').map(link => link.muscles?.id));
  const alternatives = catalog.filter(exercise => exercise.id !== item.exercise.id && !isRestricted(exercise) &&
    exercise.exercise_muscles?.some(link => link.role === 'primary' && primary.has(link.muscles?.id)));
  const select = node('select');
  select.setAttribute('aria-label','תרגיל חלופי');
  for (const exercise of alternatives) {
    const option = node('option', exercise.name_he);
    option.value = exercise.id;
    select.append(option);
  }
  const replace = action('החלפה', () => {
    if (item.sets.some(set => set.completed)) { message('אפשר להחליף תרגיל לפני אישור סט.', true); return; }
    const next = alternatives.find(exercise => exercise.id === select.value);
    if (!next) return;
    const prior = { ...item };
    Object.assign(item, { exercise:next, sets:[blankSet(next)], previous:[], equipment:null });
    renderItems();
    saveDraft();
    message('התרגיל הוחלף.');
    $('#status').append(' ', action('ביטול', () => {
      if (!items.includes(item) || item.sets.some(set => set.edited || set.completed)) return;
      Object.assign(item, { equipment:null, previous:[], ...prior });
      renderItems();
      saveDraft();
      message('התרגיל הקודם שוחזר.');
    }, 'subtle'));
    void loadPrevious(item, true);
  }, 'subtle');
  if (alternatives.length) details.append(select, replace);
  else details.append(node('p','לא נמצאה חלופה עם אותו שריר עיקרי.'));
  return details;
}

function equipmentRange(equipment) {
  if (!equipment) return {};
  const settings = equipment.settings ?? {};
  const range = {};
  if (Number.isFinite(settings.min) && Number.isFinite(settings.max) && settings.max > settings.min) {
    range.min = settings.min;
    range.max = settings.max;
  }
  return range;
}

async function loadPrevious(item, fill) {
  const owner = session.user.id;
  const selected = item.equipment?.id ?? null;
  const exerciseId = item.exercise.id;
  try {
    const rows = await rest('rpc/ironlog_exercise_history', { method:'POST', data:{
      selected_exercise:exerciseId, selected_equipment:selected
    } });
    if (session?.user?.id !== owner || !items.includes(item) || item.exercise.id !== exerciseId || (item.equipment?.id ?? null) !== selected) return;
    item.previous = rows;
    if (fill && rows[0] && item.sets.length === 1 && !item.sets.some(set => set.edited || set.planned || set.completed)) {
      const range = { ...sliderRanges.weight, ...weightRanges[item.exercise.id], ...equipmentRange(item.equipment) };
      item.sets = rows[0].sets.slice(0,30).map(set => ({
        weight:Math.min(range.max, Math.max(range.min, Number(set.weight))), reps:Number(set.reps), side:set.side
      }));
    }
    renderItems();
    saveDraft();
  } catch (error) {
    if (!(error instanceof TypeError)) console.error('Exercise history could not load', error);
  }
}

function comparison(item) {
  const section = node('div');
  const previous = item.previous?.[0];
  if (!previous) return section;
  const timed = item.exercise.metric === 'seconds';
  const completed = item.sets.filter(set => set.completed);
  const reps = sets => sets.reduce((sum,set) => sum + Number(set.reps), 0);
  const maxWeight = sets => Math.max(0,...sets.map(set => Number(set.weight)));
  const unweighted = !timed && !maxWeight(previous.sets) && !maxWeight(completed);
  const volume = sets => timed || unweighted ? reps(sets) :
    sets.reduce((sum,set) => sum + Number(set.weight) * Number(set.reps), 0);
  const unit = timed ? ' שניות' : unweighted ? ' חזרות' : ' ק״ג';
  const date = new Intl.DateTimeFormat('he-IL',{dateStyle:'short'}).format(new Date(previous.completed_at));
  section.append(node('p', 'אימון קודם · ' + date + ' · ' + previous.sets.length + ' סטים · ' + volume(previous.sets) + unit, 'muted'));
  if (completed.length && completed.length === item.sets.length) {
    const signed = number => new Intl.NumberFormat('he-IL',{signDisplay:'exceptZero',maximumFractionDigits:1}).format(number);
    const before = volume(previous.sets);
    const delta = volume(completed) - before;
    section.append(node('p', 'שינוי מהאימון הקודם · ' + signed(delta) + unit +
      (before ? ' (' + signed(100 * delta / before) + '%)' : '')));
    const changes = ['סטים ' + signed(completed.length - previous.sets.length)];
    if (!timed && !unweighted) changes.push('משקל מרבי ' + signed(maxWeight(completed) - maxWeight(previous.sets)) + ' ק״ג',
      'חזרות ' + signed(reps(completed) - reps(previous.sets)));
    section.append(node('p',changes.join(' · '),'muted'));
  }
  if (completed.length) {
    const breakdown = node('details');
    breakdown.append(node('summary','השוואת סטים לאימון הקודם'));
    item.sets.forEach((set,i)=>{
      if (!set.completed) return;
      const old=previous.sets[i];
      const describe=s=>timed ? s.reps+' שניות' : s.weight+' ק״ג × '+s.reps;
      breakdown.append(node('p','סט '+(i+1)+' · '+(old ? 'קודם '+describe(old) : 'סט נוסף')+' · כעת '+describe(set)));
    });
    section.append(breakdown);
  }
  const history = node('details');
  history.append(node('summary','היסטוריית התרגיל במכשיר'));
  for (const row of item.previous) {
    const date = new Intl.DateTimeFormat('he-IL', { dateStyle:'short' }).format(new Date(row.completed_at));
    history.append(node('p', date + ' · ' + row.sets.map(set =>
      timed ? set.reps + ' שנ׳' : set.weight + ' × ' + set.reps).join(' · ')));
  }
  section.append(history);
  return section;
}

function equipmentEditor(item) {
  const editor = node('details');
  editor.append(node('summary', item.equipment?.name ?? 'מכשיר והגדרות'));
  editor.addEventListener('toggle', task(async () => {
    if (!editor.open || editor.childElementCount > 1) return;
    const owner = session.user.id;
    const rows = await rest('user_equipment?select=id,name,settings,weight_step,rest_seconds&order=name&exercise_id=eq.' +
      encodeURIComponent(item.exercise.id));
    if (session?.user?.id !== owner || !editor.isConnected) return;
    const choose = equipment => {
      if (item.sets.some(set => set.completed || set.edited || set.planned)) {
        message('אפשר לבחור מכשיר לפני עריכה או אישור סט. למכשיר נוסף, הוסיפו את התרגיל שוב.');
        return;
      }
      item.equipment = equipment;
      item.previous = [];
      item.sets = [blankSet(item.exercise)];
      if (equipment) item.sets[0].weight = equipmentRange(equipment).min ?? 0;
      renderItems();
      saveDraft();
      void loadPrevious(item, true);
    };
    editor.append(action('ברירת מחדל', () => choose(null), 'subtle'));
    for (const equipment of rows) {
      editor.append(action(equipment.name, () => choose(equipment), 'subtle'));
    }
    const current = item.equipment;
    const range = { ...sliderRanges.weight, ...weightRanges[item.exercise.id], ...equipmentRange(current) };
    const fields = node('div');
    const field = (label, value, numeric = false) => {
      const wrapper = node('label', label);
      const input = node('input');
      input.type = numeric ? 'number' : 'text';
      input.step = numeric ? 'any' : '';
      input.value = String(value);
      wrapper.append(input);
      fields.append(wrapper);
      return input;
    };
    const name = field('שם מכשיר', current?.name ?? '');
    const seat = field('מיקום מושב', current?.settings?.seat ?? '');
    const posture = field('מנח גוף', current?.settings?.posture ?? '');
    const min = field('משקל מזערי', range.min, true);
    const max = field('משקל מרבי', range.max, true);
    const step = field('מדרגת המשקל הפיזית של המכשיר', current?.weight_step ?? Math.min(8, range.max-range.min), true);
    const pause = field('מנוחה בשניות', current?.rest_seconds ?? 90, true);
    const photo = node('input');
    photo.type = 'file';
    photo.accept = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
    photo.setAttribute('capture','environment');
    photo.setAttribute('aria-label','תמונת מכשיר');
    if (current?.settings?.photo) {
      const preview = node('div');
      preview.append(privatePhotoButton(current.settings.photo, preview));
      fields.append(preview);
    }
    fields.append(photo);
    const save = action(current ? 'עדכון המכשיר' : 'שמירת מכשיר', task(async () => {
      const [low,high,increment,seconds] = [min,max,step,pause].map(input => input.valueAsNumber);
      if (!name.value.trim() || ![low,high,increment,seconds].every(Number.isFinite) ||
          low < 0 || high <= low || high > 1000 || increment < .1 || increment > high - low ||
          !Number.isInteger(seconds) || seconds < 0 || seconds > 3600) {
        message('יש להזין שם, טווח ומדרגות משקל תקינים וזמן מנוחה בין 0 ל־3,600 שניות.', true);
        return;
      }
      save.disabled = true;
      try {
        const path = photo.files?.[0] ? await uploadPrivatePhoto(photo.files[0], 'equipment') : current?.settings?.photo;
        if (session?.user?.id !== owner) return;
        const details = { name:name.value.trim(), settings:{ min:low, max:high, seat:seat.value, posture:posture.value,
          ...(path && {photo:path}) },
          weight_step:increment, rest_seconds:seconds };
        const [equipment] = await rest(current ? 'user_equipment?id=eq.' + current.id : 'user_equipment', {
          method:current ? 'PATCH' : 'POST', extra:{Prefer:'return=representation'},
          data:current ? details : { ...details, user_id:owner, exercise_id:item.exercise.id }
        });
        if (session?.user?.id !== owner || !items.includes(item)) return;
        if (!current) choose(equipment);
        else {
          item.equipment = equipment;
          renderItems();
          saveDraft();
        }
        message('הגדרות המכשיר נשמרו.');
      } finally { save.disabled = false; }
    }), 'subtle');
    editor.append(fields, save);
  }));
  return editor;
}

function updateRestTimer() {
  const until = Math.max(0, ...items.map(item => item.restUntil || 0));
  const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
  const output = $('#rest-timer');
  output.hidden = seconds === 0;
  output.textContent = 'מנוחה · ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
setInterval(updateRestTimer, 1000);
let syncing = false;
async function syncPending() {
  if (syncing || !session?.user?.id) return;
  const key = accountKey('pending');
  const pending = JSON.parse(localStorage.getItem(key) || '[]');
  if (!pending.length) return;
  syncing = true;
  try {
    for (const payload of pending) {
      if (key !== accountKey('pending')) return;
      await rest('rpc/ironlog_save_workout', { method: 'POST', data: payload });
      const remaining = JSON.parse(localStorage.getItem(key) || '[]')
        .filter(workout => workout.workout_id !== payload.workout_id);
      localStorage.setItem(key, JSON.stringify(remaining));
    }
    if (key === accountKey('pending')) message('האימונים סונכרנו.');
  } catch (error) {
    if (key === accountKey('pending')) {
      message(error instanceof TypeError ? 'האימון שמור במכשיר וממתין לחיבור.' :
        'האימון שמור במכשיר. הסנכרון נכשל. ' + error.message, true);
    }
  } finally { syncing = false; }
}
window.addEventListener('online', syncPending);
$('#sync').addEventListener('click', syncPending);
$('#workout').addEventListener('submit', task(async event => {
  event.preventDefault();
  if (!items.length) { message('יש להוסיף לפחות תרגיל אחד.', true); return; }
  const trained = items.filter(item=>item.sets.some(set=>set.completed));
  const name = draftName || workoutTitle(trained.map(item=>item.exercise.exercise_muscles));
  const completed = items.map(item => ({
    exercise: item.exercise.id, superset:item.superset,
    ...(item.equipment && { equipment_id: item.equipment.id }),
    sets: item.sets.filter(set => set.completed).map(({weight, reps, side}) => ({weight, reps, ...(side && side !== 'both' && {side})}))
  })).filter(item => item.sets.length);
  if (!completed.length) { message('יש לאשר לפחות סט אחד לפני שמירת האימון.', true); return; }
  const key = accountKey('pending');
  const pending = JSON.parse(localStorage.getItem(key) || '[]');
  if (!pending.some(workout => workout.workout_id === draftId)) {
    pending.push({
      workout_id: draftId, workout_name: name, workout_started: startedAt,
      workout_notes: draftNotes, items: completed
    });
    localStorage.setItem(key, JSON.stringify(pending));
  }
  showWorkoutSummary(items);
  localStorage.removeItem(accountKey('draft'));
  newDraft();
  updateRestTimer();
  message('האימון נשמר במכשיר.');
  await syncPending();
}));

function showWorkoutSummary(exercises) {
  const panel = $('#workout-summary');
  const completedItems = exercises.filter(item => item.sets.some(set => set.completed));
  const lines = node('ul');
  let count = 0;
  let comparable = 0;
  let volume = 0;
  let previousVolume = 0;
  for (const item of completedItems) {
    const sets = item.sets.filter(set => set.completed);
    const timed = item.exercise.metric === 'seconds';
    const metric = values => values.reduce((total,set) => total +
      (timed ? Number(set.reps) : Number(set.reps) * Number(set.weight)), 0);
    const now = metric(sets);
    const before = item.previous?.[0]?.sets;
    count += sets.length;
    if (!timed && before) {
      comparable++;
      volume += now;
      previousVolume += metric(before);
    }
    const unit = timed ? ' שניות' : ' ק״ג';
    lines.append(node('li', item.exercise.name_he + ' · ' + sets.length + ' סטים · ' + formatNumber(now) + unit +
      (before ? ' · קודם ' + formatNumber(metric(before)) + unit : '')));
  }
  panel.replaceChildren(node('h2','סיכום אימון'), node('p',count + ' סטים הושלמו'), lines);
  if (comparable) panel.append(node('p', 'השוואת תרגילים עם היסטוריה · ' +
    formatNumber(volume) + ' ק״ג כעת · ' + formatNumber(previousVolume) + ' ק״ג באימון הקודם'));
  panel.hidden = false;
}

async function showPrograms() {
  const owner = session.user.id;
  const programs = await rest('workout_programs?select=id,name,plan&order=created_at.desc&limit=100');
  if (session?.user?.id !== owner) return;
  const list = $('#program-list');
  list.replaceChildren();
  if (!programs.length) list.append(node('p', 'אין תוכניות שמורות.'));
  for (const program of programs) {
    const card = node('div', undefined, 'panel');
    card.append(node('h3', program.name));
    const run = action('התחלת אימון', () => {
      if (items.length) { message('יש לסיים את האימון הפעיל תחילה.'); return; }
      if (!Array.isArray(program.plan)) return;
      const planned = program.plan.flatMap(item => {
        const exercise = catalog.find(entry => entry.id === item.exercise_id);
        return exercise && Array.isArray(item.sets) && item.sets.length
          ? [{ exercise, superset:item.superset, sets: item.sets.map(copiedSet) }] : [];
      });
      if (planned.some(item=>isRestricted(item.exercise))) {message('התוכנית כוללת תרגיל שמערב שריר מוגבל.',true);return;}
      if (!planned.length) { message('אין תרגילים זמינים בתוכנית.', true); return; }
      items = planned;
      startedAt = new Date().toISOString();
      draftName = program.name;
      saveDraft();
      renderItems();
      $('#program-editor').open = false;
      message();
    }, 'primary');
    const duplicate = action('שכפול תוכנית', task(async () => {
      duplicate.disabled = true;
      try {
        await rest('workout_programs', { method:'POST', data:{
          user_id:owner, name:program.name + ' (עותק)', plan:program.plan
        } });
        await showPrograms();
      } finally { duplicate.disabled = false; }
    }), 'subtle');
    run.dataset.program=program.id;
    card.append(run, duplicate);
    list.append(card);
  }
}
$('#program-editor').addEventListener('toggle', task(async () => {
  if ($('#program-editor').open && session) await showPrograms();
}));
$('#save-program').addEventListener('click', task(async event => {
  if (!items.length) { message('הוסיפו תרגילים לפני שמירת תוכנית.', true); return; }
  const button = event.currentTarget;
  const name = draftName || workoutTitle(items.map(item=>item.exercise.exercise_muscles));
  if (!name) { message('יש להזין שם לאימון.', true); return; }
  button.disabled = true;
  try {
    await rest('workout_programs', { method:'POST', data:{
      user_id:session.user.id, name, plan:items.map(item => ({
        exercise_id:item.exercise.id, superset:item.superset, sets:item.sets.map(({weight,reps,side}) => ({weight,reps,...(side && side !== 'both' && {side})}))
      }))
    } });
    await showPrograms();
    message('התוכנית נשמרה.');
  } finally { button.disabled = false; }
}));

function workoutVolume(workout) {
  return workout.workout_exercises.reduce((total, item) => {
    if (item.exercises?.metric === 'seconds') return total;
    return total + item.workout_sets.reduce((sum, set) =>
      set.completed ? sum + Number(set.weight) * Number(set.reps) : sum, 0);
  }, 0);
}

const projection = 'id,name,started_at,completed_at,notes,workout_exercises(muscle_snapshot,superset,position,exercise_id,exercises(name_he,metric),workout_sets(id,position,weight,reps,side,completed))';
async function history(more = false) {
  const start = more ? offset : 0;
  const owner = session.user.id;
  const sessions = await rest('rpc/ironlog_sessions?limit=' + pageSize + '&offset=' + start);
  const ids=sessions.flatMap(group=>group.members);
  const records=new Map();
  for (let i=0;i<ids.length;i+=40) {
    const batch=await rest('workouts?select='+projection+'&id=in.('+ids.slice(i,i+40).join(',')+')');
    if (session?.user?.id!==owner) return;
    for(const record of batch) records.set(record.id,record);
  }
  const rows=[];
  for(const group of sessions) {
    const parts=group.members.map(id=>records.get(id)).filter(Boolean);
    if(!parts.length)continue;
    rows.push({...parts[0],parts,notes:parts.map(p=>p.notes).filter(Boolean).join(' · '),
      workout_exercises:parts.flatMap(p=>p.workout_exercises.sort((a,b)=>a.position-b.position))});
  }
  if (session?.user?.id !== owner) return;
  const list = $('#history-list');
  if (!more) {
    list.replaceChildren();
    const summary = $('#history-summary');
    summary.replaceChildren();
    if (rows.length) {
      const recent = rows.filter(workout => workout.completed_at);
      const volume = recent.reduce((total, workout) => total + workoutVolume(workout), 0);
      if (recent.length) summary.append(node('p',
        recent.length + ' אימונים אחרונים · נפח מצטבר ' + new Intl.NumberFormat('he-IL').format(volume) + ' ק״ג', 'muted'));
    }
  }
  if (!rows.length && !more) list.append(node('p', 'עדיין אין אימונים שמורים.', 'muted'));
  for (const workout of rows) {
    const card = node('details', undefined, 'card');
    const date = new Intl.DateTimeFormat('he-IL', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(workout.started_at));
    const performed = workout.workout_exercises.filter(item => item.workout_sets.some(set => set.completed));
    const groups = performed.map(item => {
      const snapshot = item.muscle_snapshot;
      return Array.isArray(snapshot) && snapshot.some(link => link.role === 'primary') ? snapshot :
        catalog.find(e => e.id === item.exercise_id)?.exercise_muscles;
    });
    const heading = node('summary', workoutTitle(groups, workout.name));
    heading.append(node('small', date, 'history-date'));
    const names = [...new Set(performed.map(item => item.exercises?.name_he).filter(Boolean))];
    if (names.length) heading.append(node('span', names.join(' · '), 'history-exercises'));
    card.append(heading);
    card.append(node('p', 'נפח עבודה ' + new Intl.NumberFormat('he-IL').format(workoutVolume(workout)) + ' ק״ג', 'muted'));
    if (workout.notes) card.append(node('p', workout.notes));
    const exercises = node('ul');
    for (const item of workout.workout_exercises) {
      const row = node('li');
      row.append(node('h2', (item.exercises?.name_he || 'תרגיל') + (item.superset ? ' · סופרסט ' + item.superset : '')));
      const unit = item.exercises?.metric === 'seconds' ? 'שנ׳' : 'חזרות';
      row.append(node('p', item.workout_sets.sort((a,b) => a.position-b.position)
        .map(set => set.weight + ' ק״ג × ' + set.reps + ' ' + unit + (set.side === 'right' ? ' ימין' : set.side === 'left' ? ' שמאל' : '')).join(' · ')));
      exercises.append(row);
    }
    const duplicate = action('שכפול לאימון חדש', task(async () => {
      if (items.length) { message('יש לסיים את האימון הפעיל לפני שכפול.'); return; }
      const copied = workout.workout_exercises.flatMap(item => {
        const exercise = catalog.find(entry => entry.id === item.exercise_id);
        const sets = item.workout_sets.filter(set => set.completed).map(copiedSet);
        return exercise && sets.length ? [{ exercise, superset:item.superset, sets }] : [];
      });
      if (copied.some(item=>isRestricted(item.exercise))) {message('האימון מכיל תרגיל שסומן בהגבלות העומס.',true);return;}
      if (!copied.length) { message('אין תרגילים זמינים לשכפול.', true); return; }
      items = copied;
      startedAt = new Date().toISOString();
      draftName = workout.name;
      renderItems();
      saveDraft();
      await view('log');
    }), 'subtle');
    card.append(exercises, duplicate);
    if (workout.parts.length > 1) card.append(node('p',workout.parts.length + ' רשומות אוחדו בטווח של שלוש שעות'));
    for (const part of workout.parts) card.append(recordEditor(part));
    list.append(card);
  }
  offset = start + rows.length;
  $('#history-more').hidden = rows.length < pageSize;
}
const illustratedExercises = new Set(["obliquecrunch","pronehipextension","sidelyinglegcircles","abduction","adduction","bicycle","chestpress","crunch","curl","deadbug","declinecrunch","glutepress","hacksquat","hipthrust","lateralraise","legextension","legpress","lyingcurl","neckiso","plank","pulldown","pushdown","rdl","reversecrunch","rotation","row","seatedcalf","seatedcurl","sideplank","standingcalf","standingcurl","tibband","tibraise"]);
function showCatalog() {
  const query = $('#search').value.trim().toLocaleLowerCase();
  const favoritesKey = accountKey('favorite-exercises');
  const favorites = new Set(JSON.parse(localStorage.getItem(favoritesKey) || '[]'));
  const period = JSON.parse(localStorage.getItem(accountKey('catalog-period')) || 'null');
  const visible = catalog.filter(item => {
    if (isRestricted(item)) return false;
    if (!(item.name_he + ' ' + item.name_en).toLocaleLowerCase().includes(query)) return false;
    if ($('#catalog-favorites').checked && !favorites.has(item.id)) return false;
    const primary = item.exercise_muscles?.filter(link => link.role === 'primary') ?? [];
    return !$('#catalog-phase-only').checked || !period ||
      primary.some(link => ['active','priority'].includes(period[link.muscles?.id]));
  });
  const groups = groupExercises(visible);
  const list = $('#catalog-list');
  list.replaceChildren();
  for (const [group, entries] of groups) {
    const section = node('li');
    section.dataset.group = group;
    section.append(node('h2', group));
    const cards = node('ul');
    for (const item of entries) {
      const row = node('li', undefined, 'panel');
      row.addEventListener('click', () => localStorage.setItem(accountKey('catalog-group'), group));
      if (illustratedExercises.has(item.id)) {
        const image = node('img', undefined, 'exercise-pose');
        image.src = './pose-' + item.id + '.svg';
        image.alt = 'המחשת התרגיל ' + item.name_he;
        image.loading = 'lazy';
        row.append(image);
      }
      row.append(node('h3', item.name_he), node('p', item.name_en, 'muted'));
      for (const [role, label] of [['primary','עיקריים'],['secondary','משניים']]) {
        const muscles = item.exercise_muscles?.filter(link => link.role === role)
          .map(link => link.muscles?.name_he).filter(Boolean) ?? [];
        if (muscles.length) row.append(node('p', label + ' · ' + muscles.join(', '), 'muted'));
      }
      if (item.cues) row.append(node('p', item.cues));
      const technique = node('details');
      technique.append(node('summary','שלבי ביצוע'));
      if (item.metric === 'seconds') {
        technique.append(node('p','איזומטרי: שמירה על התנוחה לאורך הזמן שנבחר.'));
      } else {
        technique.append(node('p','קונצנטרי: תנועת העבודה · איזומטרי: עצירה מבוקרת במידת הצורך · אקסצנטרי: חזרה מבוקרת לנקודת ההתחלה.'));
      }
      row.append(technique);
      const favorite = action(favorites.has(item.id) ? 'הסרה מהמועדפים' : 'הוספה למועדפים', () => {
        if (favorites.has(item.id)) favorites.delete(item.id);
        else favorites.add(item.id);
        localStorage.setItem(favoritesKey, JSON.stringify([...favorites]));
        favorite.textContent = favorites.has(item.id) ? 'הסרה מהמועדפים' : 'הוספה למועדפים';
        favorite.setAttribute('aria-pressed', String(favorites.has(item.id)));
        if ($('#catalog-favorites').checked) showCatalog();
      }, 'subtle');
      favorite.setAttribute('aria-pressed', String(favorites.has(item.id)));
      row.append(favorite);
      cards.append(row);
    }
    section.append(cards);
    list.append(section);
  }
  if (!groups.length) list.append(node('li', 'אין תרגילים מתאימים.'));
}
async function refreshCatalogPeriod() {
  const owner = session.user.id;
  try {
    const [phase] = await rest('training_phases?select=phase_muscles(muscle_id,status)&active=eq.true&limit=1');
    if (session?.user?.id !== owner) return;
    const key = accountKey('catalog-period');
    if (phase) localStorage.setItem(key, JSON.stringify(Object.fromEntries(
      phase.phase_muscles.map(row => [row.muscle_id,row.status])
    )));
    else localStorage.removeItem(key);
    if ($('#catalog-phase-only').checked && !$('#catalog').hidden) showCatalog();
  } catch (error) {
    if (!(error instanceof TypeError)) console.error('Catalog period could not load', error);
  }
}
let muscleRequest = 0;
async function showMuscles() {
  const request = ++muscleRequest;
  const owner = session?.user?.id;
  const list = $('#muscle-list');
  list.replaceChildren(node('p', 'טוען שרירים…'));
  let rows;
  try {
    rows = await rest('rpc/ironlog_muscle_week', { method: 'POST', data: {
      zone_name: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jerusalem'
    } });
  } catch (error) {
    if (request === muscleRequest) list.replaceChildren();
    throw error;
  }
  if (request !== muscleRequest || !session || session.user?.id !== owner) return;
  list.replaceChildren(...rows.map(row => {
    const card = node('article', undefined, 'panel');
    const count = Number(row.workouts_this_week);
    card.append(node('h2', row.name_he),
      node('p', count === 1 ? 'אימון אחד השבוע' : count + ' אימונים השבוע', 'muscle-count'));
    const suggestions=row.suggestions.filter(e=>!isRestricted(catalog.find(c=>c.id===e.id) || {}));
    if (suggestions.length) {
      card.append(node('strong', 'תרגילים מומלצים'));
      const choices = node('div', undefined, 'muscle-choices');
      for (const exercise of suggestions) {
        choices.append(action(exercise.name_he, task(async () => {
          $('#search').value = exercise.name_he;
          $('#catalog-favorites').checked = false;
          $('#catalog-phase-only').checked = false;
          await view('catalog');
        }), 'subtle'));
      }
      card.append(choices);
    }
    return card;
  }));
  if (!rows.length) list.append(node('p', 'אין כרגע שרירים להצגה. לאחר שמירת אימון יופיעו כאן השרירים שעבדו בו, או השרירים שהוגדרו בתקופת האימון הפעילה.', 'muted'));
}
const mapPositions = {
  front: [ 'neck', 'frontdelt', 'chest', 'biceps', 'forearms',
    'abs', 'core', 'externaloblique', 'internaloblique',
    'abductors', 'adductors', 'quads', 'tibialis' ],
  back: [ 'traps', 'reardelt', 'upperback', 'lats',
    'triceps', 'lowerback', 'glutes', 'hamstrings', 'calves', 'soleus',
    'sidedelt' ]
};
// Left-side outlines in the body's coordinate system; paired regions are mirrored.
const regionShapes = {
  neck:'M54 27L59 33L58 38L53 34Z', frontdelt:'M38 38Q30 41 29 53Q37 52 42 41Z',
  chest:'M42 41Q49 38 59 44V55Q49 58 39 50Z', biceps:'M31 54Q38 50 38 56L32 70Q24 73 27 65Z',
  forearms:'M26 72L32 71L26 92L22 96L21 88Z', abs:'M53 58L59 57V80L54 84Q51 70 53 58Z',
  core:'M55 86L59 82V94L54 91Z', externaloblique:'M41 54L50 58L51 76L44 71Z',
  internaloblique:'M44 74L51 79L53 91L44 86Z', abductors:'M44 90L50 95L43 110L41 104Z',
  adductors:'M53 97L59 102L53 128L50 118Z', quads:'M48 99Q51 108 50 120L48 135Q43 133 43 122L44 111Z',
  tibialis:'M47 141L52 139L50 167L46 175Z', traps:'M54 30L59 34V52L42 40Z',
  reardelt:'M37 39L42 43L37 51L30 53Q30 44 37 39Z', sidedelt:'M32 39L36 37L29 53L26 53Z',
  upperback:'M42 44L58 55L54 62L43 55Z', lats:'M40 54L54 64L57 75L45 69Z',
  triceps:'M30 54L37 53Q37 64 31 71L26 70Z', lowerback:'M46 71L58 77L59 90L45 85Z',
  glutes:'M43 89Q49 86 59 93V104Q49 110 42 103Z', hamstrings:'M43 107Q50 112 57 106L52 132L47 137Q44 128 43 107Z',
  calves:'M47 139L53 137Q57 150 51 160L45 157Q42 150 47 139Z', soleus:'M45 159L51 162L49 174L46 178Z'
};
const muscleAnatomy = {
  neck: 'Sternocleidomastoid, scalenes, deep neck flexors and extensors',
  chest: 'Pectoralis major and minor',
  lats: 'Latissimus dorsi',
  upperback: 'Rhomboid major and minor, middle trapezius',
  lowerback: 'Lumbar erector spinae, multifidus and quadratus lumborum',
  traps: 'Upper, middle and lower trapezius fibers',
  frontdelt: 'Anterior deltoid',
  sidedelt: 'Middle deltoid',
  reardelt: 'Posterior deltoid',
  biceps: 'Biceps brachii, brachialis and brachioradialis',
  triceps: 'Long, lateral and medial heads of triceps brachii',
  forearms: 'Wrist and finger flexors and extensors',
  abs: 'Rectus abdominis',
  externaloblique: 'External abdominal oblique',
  internaloblique: 'Internal abdominal oblique',
  core: 'Transversus abdominis and other deep trunk stabilizers',
  quads: 'Rectus femoris, vastus lateralis, medialis and intermedius',
  hamstrings: 'Biceps femoris, semitendinosus and semimembranosus',
  adductors: 'Adductor longus, brevis and magnus, gracilis and pectineus',
  abductors: 'Gluteus medius, gluteus minimus and tensor fasciae latae',
  glutes: 'Gluteus maximus',
  calves: 'Medial and lateral heads of gastrocnemius',
  soleus: 'Soleus',
  tibialis: 'Tibialis anterior'
};
const bodyContours = {
  front:'M36 41Q49 39 58 45L58 56Q46 57 38 51 M84 41Q71 39 62 45V56Q74 57 82 51 M60 57V89 M49 65H71 M47 74H73 M48 83H72 M44 94Q47 113 50 135 M76 94Q73 113 70 135 M50 141L50 172 M70 141L70 172',
  back:'M60 33V92 M45 43L57 54L44 64 M75 43L63 54L76 64 M43 66L57 77 M77 66L63 77 M42 92Q46 105 57 101 M78 92Q74 105 63 101 M44 106Q51 116 50 134 M76 106Q69 116 70 134 M49 140Q43 153 50 166 M71 140Q77 153 70 166'
};
const coverageColors = { met:'#487d44', partial:'#ac741d', missing:'#b34440', paused:'#697579', untargeted:'#396f87' };

async function showCoverage() {
  const owner = session.user.id;
  const [rows, latest, load] = await Promise.all([
    rest('rpc/ironlog_muscle_coverage', { method:'POST', data:{
      zone_name:Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jerusalem'
    } }),
    rest('rpc/ironlog_muscle_last_worked', { method:'POST', data:{} }),
    rest('rpc/ironlog_recent_load',{method:'POST',data:{}})
  ]);
  const lastDirect = new Map(latest.map(row => [row.muscle_id,row.last_direct]));
  if (session?.user?.id !== owner) return;
  const loads=new Map(load.map(r=>[r.muscle_id,Number(r.weighted_sets)]));
  renderCoverage(rows, lastDirect, loads);
}

let mapMode = 'weekly';
const coverageLegends = {
  weekly:'ירוק: היעד הושג · כתום: כיסוי חלקי · אדום: טרם בוצע סט ישיר · אפור: מושהה · כחול: אין יעד',
  live:'ירוק: סט ישיר אושר · כתום: סט משני אושר · כחול: טרם סומן · אפור: מושהה',
  recovery:'עומס משוער בשבעת הימים האחרונים · אדום גבוה, כתום בינוני, ירוק נמוך. סט משני נספר כחצי והמשקל בחישוב יורד בחצי בכל יממה. זהו מדד עומס לצורכי השוואה בלבד.'
};
function renderCoverage(rows, lastDirect, loads) {
  const worked = new Map();
  for (const item of items) {
    if (!item.sets.some(set => set.completed)) continue;
    for (const link of item.exercise.exercise_muscles ?? []) {
      const id = link.muscles?.id;
      if (id && worked.get(id) !== 'primary') worked.set(id,link.role);
    }
  }
  const mode = node('select');
  mode.setAttribute('aria-label','תצוגת מפת השרירים');
  for (const [value,label] of Object.entries({weekly:'כיסוי שבועי',live:'אימון נוכחי',recovery:'אומדן התאוששות'})) {
    const option = node('option',label);
    option.value = value;
    if (value === mapMode) option.selected = true;
    mode.append(option);
  }
  mode.addEventListener('change', () => {
    mapMode = mode.value;
    renderCoverage(rows,lastDirect,loads);
    $('#muscle-map select').focus();
  });
  const panel = $('#muscle-map');
  const detail = node('div', 'בחרו קבוצת שרירים להצגת היעד והסטים.');
  detail.setAttribute('aria-live', 'polite');
  const figures = node('div', undefined, 'muscle-figures');
  const svg = (tag, attributes) => {
    const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    return element;
  };
  for (const [side, positions] of Object.entries(mapPositions)) {
    const figure = node('section');
    figure.append(node('h3', side === 'front' ? 'מבט קדמי' : 'מבט אחורי'));
    const body = svg('svg', { viewBox:'0 0 120 190', 'aria-label':figure.textContent });
    body.append(svg('path', { fill:'currentColor', opacity:'.17', d:
      'M60 3C52 3 49 8 50 16C50 22 54 27 60 28C66 27 70 22 70 16C71 8 68 3 60 3Z '+
      'M54 27L52 33Q46 36 37 37Q30 38 27 49L22 67Q19 78 19 88L17 95L18 101L21 100L23 94L22 102L25 103L30 94Q33 80 37 71L41 61Q44 74 43 84Q37 98 41 112L43 131Q44 135 43 141Q40 152 44 164L45 174L41 180Q39 184 44 185L55 182L56 177L55 168Q59 155 57 141L59 125L60 113L61 125L63 141Q61 155 65 168L64 177L65 182L76 185Q81 184 79 180L75 174L76 164Q80 152 77 141Q76 135 77 131L79 112Q83 98 77 84Q76 74 79 61L83 71Q87 80 90 94L95 103L98 102L97 94L99 100L102 101L103 95L101 88Q101 78 98 67L93 49Q90 38 83 37Q74 36 68 33L66 27Z' }));

    for (const row of rows) {
      if (!positions.includes(row.muscle_id)) continue;
      const region = regionShapes[row.muscle_id];
      const target = Number(row.weekly_target);
      const direct = Number(row.direct_sets);
      let status = target === 0 ? 'untargeted' : direct >= target ? 'met' : direct > 0 ? 'partial' : 'missing';
      if (mapMode === 'live') status = worked.get(row.muscle_id) === 'primary' ? 'met' :
        worked.has(row.muscle_id) ? 'partial' : 'untargeted';
      if (mapMode === 'recovery') {
        const recent=loads.get(row.muscle_id);
        status=recent===undefined ? 'untargeted' : recent>=4 ? 'missing' : recent>=1 ? 'partial' : 'met';
      }
      if (row.status === 'paused') status = 'paused';
      const marker = svg('g', {fill:coverageColors[status], role:'button', tabindex:'0',
        'aria-label':row.name_he, 'aria-pressed':'false'});
      marker.append(svg('path',{d:region}), svg('path',{d:region, transform:'translate(120 0) scale(-1 1)'}));
      const label = svg('title', {});
      label.textContent = row.name_he;
      marker.append(label);
      const select = () => {
        for (const other of figures.querySelectorAll('[aria-pressed="true"]')) other.setAttribute('aria-pressed','false');
        marker.setAttribute('aria-pressed','true');
        detail.textContent = row.name_he + ' · ' + phaseStates[row.status] +
          ' · ' + direct + ' סטים ישירים · ' + row.secondary_sets + ' סטים משניים' +
          (target > 0 ? ' · יעד ' + target : '');
        if (mapMode==='recovery') detail.append(node('p','סטים משוקללים בשבוע האחרון · '+formatNumber(loads.get(row.muscle_id) || 0)));
        const anatomy = node('p',muscleAnatomy[row.muscle_id], 'muscle-anatomy');
        anatomy.lang = 'en';
        anatomy.dir = 'ltr';
        detail.append(anatomy);
        const closeup=svg('svg',{'aria-label':'תקריב '+row.name_he,role:'img',class:'muscle-closeup'});
        const bounds=marker.getBBox();
        const pad=7;
        closeup.setAttribute('viewBox',[bounds.x-pad,bounds.y-pad,bounds.width+pad*2,bounds.height+pad*2].join(' '));
        for (const shape of body.children) {
          const copy=shape.cloneNode(true);
          copy.removeAttribute('role');copy.removeAttribute('tabindex');
          if (shape.matches('g') && shape!==marker) copy.setAttribute('opacity','.25');
          closeup.append(copy);
        }
        detail.append(closeup);
        const last = lastDirect.get(row.muscle_id);
        if (last) {
          const hours = Math.max(0, Math.floor((Date.now() - Date.parse(last)) / 3600000));
          const wording = hours < 24 ? 'פחות מיום' : Math.floor(hours / 24) + ' ימים';
          detail.append(node('p','חלפו ' + wording + ' מעבודה ישירה. הזמן משקף אומדן כללי להתאוששות.' ,'muted'));
        }
        const exercises = catalog.filter(item => !isRestricted(item) && item.exercise_muscles?.some(link =>
          link.role === 'primary' && link.muscles?.id === row.muscle_id));
        if (exercises.length) {
          const links = node('div',undefined,'muscle-choices');
          for (const exercise of exercises.slice(0,4)) links.append(action(exercise.name_he, task(async () => {
            $('#search').value = exercise.name_he;
            $('#catalog-favorites').checked = false;
            $('#catalog-phase-only').checked = false;
            await view('catalog');
          }),'subtle'));
          detail.append(links);
        }
      };
      marker.addEventListener('click', select);
      marker.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(); }
      });
      body.append(marker);
    }
    const fibers=side==='front'
      ? 'M40 46Q49 48 57 46 M40 49Q49 53 57 50 M54 65H59M54 70H59M54 76H59 M46 104Q49 117 46 129 M49 110L48 132 M26 82L30 74 M47 149L49 144'
      : 'M48 42L57 49 M44 50L53 56 M44 59L53 65 M45 61L54 68 M44 98Q50 94 56 96 M45 111Q50 119 48 132 M48 142Q46 150 47 155';
    for (const transform of ['','translate(120 0) scale(-1 1)']) {
      body.append(svg('path',{d:fibers,transform,fill:'none',stroke:'currentColor','stroke-opacity':'.5','stroke-width':'.65','pointer-events':'none'}));
    }
    body.append(svg('path',{d:bodyContours[side],fill:'none',stroke:'currentColor','stroke-opacity':'.28','pointer-events':'none'}));
    figure.append(body);
    figures.append(figure);
  }
  panel.replaceChildren(mode, figures, detail, node('p',coverageLegends[mapMode],'muted'));
}

const phaseStates = { active: 'פעיל', priority: 'בעדיפות', paused: 'מושהה' };
let phaseRequest = 0;

async function showPhaseEditor() {
  const request = ++phaseRequest;
  const owner = session.user.id;
  const panel = $('#phase-settings');
  panel.replaceChildren(node('p', 'טוען תקופה…'));
  const [muscles, phases] = await Promise.all([
    rest('muscles?select=id,name_he,region&order=region,name_he'),
    rest('training_phases?select=id,name,active,phase_muscles(muscle_id,status,weekly_target)&order=starts_on.desc,id.desc')
  ]);
  if (phaseRequest !== request || session?.user?.id !== owner) return;
  const phase = phases.find(p=>p.active);
  const form = node('form');
  const name = node('input');
  name.required = true;
  name.maxLength = 100;
  name.value = phase?.name ?? 'תקופת אימון';
  const nameLabel = node('label', 'שם התקופה');
  nameLabel.append(name);
  form.append(nameLabel);
  const fields = muscles.map(muscle => {
    const target = phase?.phase_muscles.find(row => row.muscle_id === muscle.id);
    const row = node('div', undefined, 'phase-target');
    const status = node('select');
    status.setAttribute('aria-label', 'מצב ' + muscle.name_he);
    for (const [value, label] of Object.entries(phaseStates)) {
      const option = node('option', label);
      option.value = value;
      status.append(option);
    }
    status.value = target?.status ?? 'active';
    const goal = node('input');
    goal.type = 'number';
    goal.min = '0';
    goal.max = '100';
    goal.step = '1';
    goal.required = true;
    goal.value = String(target?.weekly_target ?? 0);
    goal.setAttribute('aria-label', 'יעד סטים שבועי עבור ' + muscle.name_he);
    row.append(node('span', muscle.name_he), status, goal);
    return { muscle, row, status, goal };
  });
  const preset = action('בטן ופלג גוף תחתון', () => {
    name.value = 'בטן ופלג גוף תחתון';
    for (const { muscle, status } of fields) status.value = muscle.region === 'upper' ? 'paused' : 'active';
  }, 'subtle');
  const save = node('button', phase ? 'עדכון תקופה' : 'יצירת תקופה', 'primary');
  const start = node('button', 'שמירה כתקופה חדשה', 'subtle');
  const previous=node('select');
  previous.append(node('option','בחירת תקופה להעתקה'));
  for (const period of phases) {
    const option=node('option',period.name);option.value=period.id;previous.append(option);
  }
  previous.setAttribute('aria-label','שכפול תקופה');
  previous.addEventListener('change',()=>{
    const source=phases.find(p=>p.id===previous.value);
    if (!source) {save.hidden=false;return;}
    name.value=source.name+' (עותק)';
    for (const field of fields) {
      const target=source.phase_muscles.find(t=>t.muscle_id===field.muscle.id);
      field.status.value=target?.status || 'active'; field.goal.value=target?.weekly_target ?? 0;
    }
    save.hidden=Boolean(phase);
  });
  if (phases.length) form.append(previous);
  form.append(preset, ...fields.map(field => field.row), save);
  if (phase) form.append(start);
  form.addEventListener('submit', task(async event => {
    event.preventDefault();
    if (session?.user?.id !== owner) return;
    const today = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format();
    save.disabled = start.disabled = true;
    try {
      await rest('rpc/ironlog_save_phase', { method: 'POST', data: {
        phase_id: event.submitter === start || save.hidden ? null : phase?.id ?? null,
        phase_name: name.value.trim(),
        local_day: today,
        targets: fields.map(({ muscle, status, goal }) => ({
          muscle_id: muscle.id, status: status.value, weekly_target: Number(goal.value)
        }))
      } });
      await Promise.all([showPhaseEditor(), showMuscles(), showCoverage()]);
      message('תקופת האימון נשמרה.');
    } finally { save.disabled = start.disabled = false; }
  }));
  panel.replaceChildren(form);
}

$('#phase-editor').addEventListener('toggle', task(async () => {
  if ($('#phase-editor').open && session) await showPhaseEditor();
}));

let progressQuery = 0;
let trendQuery = 0;
const formatNumber = value => new Intl.NumberFormat('he-IL', { maximumFractionDigits:1 }).format(value);

async function progressSummary() {
  const request = ++progressQuery;
  const owner = session.user.id;
  const mode = $('#progress-range').value || 'week';
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (mode === 'week') start.setDate(start.getDate() - start.getDay());
  if (mode === 'month') start.setDate(1);
  if (mode === 'year') start.setMonth(0, 1);
  const panel = $('#progress-summary');
  panel.textContent = 'טוען סיכום…';
  const scopedIds=[];
  let count = 0, sets = 0, volume = 0;
  for (let offset = 0; ; offset += 100) {
    const rows = await rest('workouts?select=' + projection + phaseFilter() + '&completed_at=gte.' +
      encodeURIComponent(start.toISOString()) + '&order=completed_at.desc,id.desc&limit=100&offset=' + offset);
    if (session?.user?.id !== owner || request !== progressQuery) return;
    scopedIds.push(...rows.map(w=>w.id));
    volume += rows.reduce((sum, workout) => sum + workoutVolume(workout), 0);
    sets += rows.reduce((sum, workout) => sum + workout.workout_exercises.reduce((subtotal, item) =>
      subtotal + item.workout_sets.filter(set => set.completed).length, 0), 0);
    if (rows.length < 100) break;
  }
  const ids=new Set(scopedIds);
  const grouped=await pagesOf('rpc/ironlog_sessions?order=started_at,id');
  if (session?.user?.id !== owner || request !== progressQuery) return;
  count=grouped.filter(g=>g.members.some(id=>ids.has(id))).length;
  panel.textContent = [count + ' אימונים', sets + ' סטים', formatNumber(volume) + ' ק״ג נפח עבודה'].join(' · ');
}

async function progressTrend(refreshEquipment = false) {
  const request = ++trendQuery;
  const owner = session.user.id;
  const exercise = catalog.find(item => item.id === $('#progress-exercise').value);
  const panel = $('#progress-trend');
  if (!exercise) { panel.textContent = 'בחרו תרגיל.'; return; }
  const select = $('#progress-equipment');
  panel.textContent = 'טוען ביצועים…';
  if (refreshEquipment) {
    const equipment = await rest('user_equipment?select=id,name&order=name&exercise_id=eq.' + encodeURIComponent(exercise.id));
    if (session?.user?.id !== owner || request !== trendQuery) return;
    const options = [{ id:'', name:'ברירת מחדל' }, ...equipment];
    select.replaceChildren(...options.map(item => {
      const option = node('option', item.name);
      option.value = item.id;
      return option;
    }));
  }
  const phase = $('#progress-phase').value;
  const rows = await rest(phase ? 'rpc/ironlog_phase_history' : 'rpc/ironlog_exercise_history', { method:'POST', data:{
    selected_exercise:exercise.id, selected_equipment:select.value || null,
    ...(phase && { selected_phase:phase === 'none' ? null : phase })
  } });
  if (session?.user?.id !== owner || request !== trendQuery) return;
  if (!rows.length) { panel.textContent = 'אין ביצועים שמורים לצירוף הזה.'; return; }
  const timed = exercise.metric === 'seconds';
  const repOnly=!timed && rows.every(row=>row.sets.every(set=>Number(set.weight)===0));
  const best = row => Math.max(...row.sets.map(set => Number(timed || repOnly ? set.reps : set.weight)));
  const scores = rows.map(best);
  const peak = Math.max(...scores);
  const unit = timed ? ' שניות' : repOnly ? ' חזרות' : ' ק״ג';
  const bars = node('ol', undefined, 'progress-bars');
  for (const row of rows.slice().reverse()) {
    const line = node('li');
    const date = new Intl.DateTimeFormat('he-IL', { month:'short', day:'numeric' }).format(new Date(row.completed_at));
    const meter = node('meter');
    meter.max = Math.max(1,peak);
    meter.value = best(row);
    meter.setAttribute('aria-label', date);
    line.append(node('span',date), meter, node('span',formatNumber(best(row)) + unit));
    bars.append(line);
  }
  panel.replaceChildren(node('h2', 'שיא ב־' + rows.length + ' האימונים האחרונים · ' + formatNumber(peak) + unit), bars);
  if (rows.length>=2) {
    const avg=arr=>arr.reduce((a,b)=>a+b,0)/arr.length;
    const n=Math.min(3,Math.floor(rows.length/2));
    const totals=rows.map(r=>r.sets.reduce((sum,s)=>sum+(timed || repOnly ? Number(s.reps) : Number(s.reps)*Number(s.weight)),0));
    const prior=avg(totals.slice(n,n*2)), current=avg(totals.slice(0,n));
    if(prior>0)panel.append(node('p','שינוי בממוצע העבודה · '+formatNumber(100*(current-prior)/prior)+'% בין שתי תקופות של '+n+' אימונים'));
    const last=rows[0].sets, before=rows[1].sets;
    if(!timed && !isRestricted(exercise)) {
      const same=last.length===before.length && last.every((v,i)=>Number(v.weight)===Number(before[i].weight));
      const difference=last.reduce((sum,v,i)=>sum+Number(v.reps)-Number(before[i]?.reps || 0),0);
      const advice=!same ? 'שמרו על המשקל לצורך השוואה באותם תנאים.' :
        difference<0 ? 'אם המאמץ היה גבוה מהרגיל, אפשר לשקול הפחתת עומס.' :
        'אם הטכניקה נוחה, אפשר לנסות חזרה נוספת בסט אחד באותו משקל.';
      panel.append(node('p',advice,'muted'));
    }
  }
  if (timed) return;
  const recent = rows[0].sets;
  const candidates = recent.filter(set => set.weight > 0 && set.reps >= 1 && set.reps <= 10);
  if (candidates.length) {
    const estimate = Math.max(...candidates.map(set => Number(set.weight) * (Number(set.reps) === 1 ? 1 : 1 + Number(set.reps) / 30)));
    panel.append(node('p', 'אומדן חזרה מרבית באימון האחרון · ' + formatNumber(estimate) + ' ק״ג', 'muted'));
  }

}

const photoBucket = '/storage/v1/object/';
const photoUrls = new Set();

function clearPhotoPreviews() {
  for (const url of photoUrls) URL.revokeObjectURL(url);
  photoUrls.clear();
}

async function photoRequest(path, method = 'GET', file, allowExisting = false) {
  const response = await fetch(api + photoBucket + path, { method, cache:'no-store', headers:{
    apikey:publishableKey, Authorization:'Bearer ' + await token(), ...(file && {'Content-Type':file.type})
  }, body:file });
  if (!response.ok) {
    const result = allowExisting && await response.json().catch(() => null);
    if (!(allowExisting && (response.status === 409 || result?.statusCode === '409'))) {
      throw new Error('הפעולה בתמונה נכשלה (' + response.status + ').');
    }
  }
  return response;
}

async function uploadPrivatePhoto(file, category) {
  const extensions = { 'image/jpeg':'jpg', 'image/png':'png', 'image/webp':'webp', 'image/heic':'heic', 'image/heif':'heif' };
  if (!file || !extensions[file.type] || file.size > 6 * 1024 * 1024) {
    throw new Error('בחרו תמונה מסוג JPEG, PNG, WebP או HEIC בנפח עד 6 מגה־בייט.');
  }
  const path = session.user.id + '/' + category + '/' + crypto.randomUUID() + '.' + extensions[file.type];
  await photoRequest('fitness-private/' + path, 'POST', file);
  return path;
}

function privatePhotoButton(path, target) {
  const owner = session.user.id;
  const button = action('הצגת תמונה', task(async () => {
    button.disabled = true;
    try {
      const response = await photoRequest('authenticated/fitness-private/' + path);
      const data = await response.blob();
      if (session?.user?.id !== owner || !target.isConnected) return;
      const url = URL.createObjectURL(data);
      photoUrls.add(url);
      const image = node('img', undefined, 'private-photo');
      image.alt = 'תמונה אישית';
      image.src = url;
      target.replaceChildren(image);
    } finally { button.disabled = false; }
  }), 'subtle');
  return button;
}

async function showBodyRecords() {
  const owner = session.user.id;
  const [measures, photos] = await Promise.all([
    rest('body_measurements?select=measured_at,measurements&order=measured_at.desc&limit=50'),
    rest('progress_photos?select=created_at,object_path&order=created_at.desc&limit=30')
  ]);
  if (session?.user?.id !== owner) return;
  const format = date => new Intl.DateTimeFormat('he-IL', {dateStyle:'medium'}).format(new Date(date));
  const measuresList = $('#body-measures');
  measuresList.replaceChildren(...measures.map(record => {
    const m = record.measurements;
    const values = [format(record.measured_at)];
    if (Number.isFinite(m?.weight_kg)) values.push(m.weight_kg + ' ק״ג');
    if (Number.isFinite(m?.waist_cm)) values.push(m.waist_cm + ' ס״מ מותניים');
    for (const [key,unit] of Object.entries({body_fat:'% שומן',hips:'ס״מ אגן',thigh:'ס״מ ירך',chest:'ס״מ חזה',arm:'ס״מ זרוע'})) {
      if (Number.isFinite(m?.[key])) values.push(m[key]+' '+unit);
    }
    return node('li',values.join(' · '));
  }));
  const photosList = $('#progress-photos');
  clearPhotoPreviews();
  const compare=$('#photo-compare');
  compare.replaceChildren();
  if (photos.length>=2) {
    compare.append(node('h3','השוואת שתי תמונות'));
    const pair=node('div',undefined,'photo-pair');
    for (const initial of [1,0]) {
      const side=node('div'), select=node('select'), preview=node('div');
      select.setAttribute('aria-label',initial ? 'תמונה מוקדמת' : 'תמונה מאוחרת');
      for (const [index,photo] of photos.entries()) {
        const opt=node('option',format(photo.created_at)+' · '+(index+1));opt.value=photo.object_path;select.append(opt);
      }
      select.selectedIndex=initial;
      const refresh=()=>preview.replaceChildren(privatePhotoButton(select.value,preview));
      select.addEventListener('change',refresh);refresh();side.append(select,preview);pair.append(side);
    }
    compare.append(pair);
  }
  photosList.replaceChildren(...photos.map(record => {
    const row = node('li', format(record.created_at), 'panel');
    const view = node('div');
    view.append(privatePhotoButton(record.object_path, view));
    row.append(view);
    return row;
  }));
}

$('#body-records').addEventListener('toggle', task(async () => {
  if (session && $('#body-records').open) await showBodyRecords();
}));
$('#measurement-form').addEventListener('submit', task(async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const measurements = {};
  for (const name of ['weight_kg','waist_cm','body_fat','hips','thigh','chest','arm']) {
    const value = Number(data.get(name));
    if (value > 0) measurements[name] = value;
  }
  if (!Object.keys(measurements).length) { message('הזינו לפחות מדד אחד.', true); return; }
  const owner = session.user.id;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await rest('body_measurements', { method:'POST', data:{user_id:owner, measurements} });
    if (session?.user?.id !== owner) return;
    form.reset();
    await showBodyRecords();
    message('המדידה נשמרה.');
  } finally { button.disabled = false; }
}));
$('#photo-form').addEventListener('submit', task(async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const owner = session.user.id;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const path = await uploadPrivatePhoto(form.querySelector('input').files[0], 'progress');
    if (session?.user?.id !== owner) return;
    await rest('progress_photos', { method:'POST', data:{user_id:owner, object_path:path} });
    if (session?.user?.id !== owner) return;
    form.reset();
    await showBodyRecords();
    message('התמונה נשמרה באחסון פרטי.');
  } finally { button.disabled = false; }
}));

function phaseFilter() {
  const value = $('#progress-phase').value;
  if (!value) return '';
  return value === 'none' ? '&phase_id=is.null' : '&phase_id=eq.' + encodeURIComponent(value);
}

async function showProgress() {
  const owner = session.user.id;
  const phases = await rest('training_phases?select=id,name,starts_on&order=starts_on.desc,id');
  if (session?.user?.id !== owner) return;
  const filter = $('#progress-phase');
  const priorPhase = filter.value;
  filter.replaceChildren(...[{id:'',name:'כל התקופות'}, {id:'none',name:'ללא שיוך'}, ...phases].map(phase => {
    const option = node('option',phase.name + (phase.starts_on ? ' · ' + phase.starts_on : ''));
    option.value = phase.id;
    return option;
  }));
  if (priorPhase === 'none' || phases.some(phase => phase.id === priorPhase)) filter.value = priorPhase;
  const exercise = $('#progress-exercise');
  const prior = exercise.value;
  exercise.replaceChildren(...groupExercises(catalog).map(([label,items]) => {
    const options = node('optgroup');
    options.label = label;
    for (const item of items) {
      const option = node('option',item.name_he);
      option.value = item.id;
      options.append(option);
    }
    return options;
  }));
  if (catalog.some(item => item.id === prior)) exercise.value = prior;
  await Promise.all([progressSummary(), progressTrend(true)]);
}
$('#progress-phase').addEventListener('change', task(() => Promise.all([progressSummary(), progressTrend()])));
$('#progress-range').addEventListener('change', task(progressSummary));
$('#progress-exercise').addEventListener('change', task(() => progressTrend(true)));
$('#progress-equipment').addEventListener('change', task(() => progressTrend()));

async function view(name) {
  message();
  for (const button of document.querySelectorAll('[data-view]')) {
    const active = button.dataset.view === name;
    button.setAttribute('aria-pressed', String(active));
    $('#' + button.dataset.view).hidden = !active;
  }
  if (name === 'home') void showHome().catch(()=>{if (!$('#home').hidden) $('#home-week').textContent='הסיכום זמין בחיבור לרשת. אפשר להתחיל אימון.';});
  if (name === 'profile') await showProfile();
  if (name === 'history') await history();
  if (name === 'catalog') {
    showCatalog();
    void refreshCatalogPeriod();
    const last = localStorage.getItem(accountKey('catalog-group'));
    if (!$('#search').value && last) {
      [...$('#catalog-list').children].find(section => section.dataset.group === last)?.scrollIntoView({block:'start'});
    }
  }
  if (name === 'progress') await showProgress();
  if (name === 'muscles') await Promise.all([showMuscles(), showCoverage(), $('#phase-editor').open && showPhaseEditor()]);
}
for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', task(() => view(button.dataset.view)));
}
$('#search').addEventListener('input', showCatalog);
$('#catalog-favorites').addEventListener('change', showCatalog);
$('#catalog-phase-only').addEventListener('change', showCatalog);
$('#history-more').addEventListener('click', task(async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await history(true); } finally { button.disabled = false; }
}));
$('#export').addEventListener('click', task(async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const userId = session.user?.id ?? (await request('/auth/v1/user', { token: await token() })).id;
    const tables = {
      profiles: 'user_id', training_phases: 'id', phase_muscles: 'phase_id,muscle_id',
      user_equipment: 'id', workout_programs: 'id', workouts: 'id', workout_exercises: 'id',
      workout_sets: 'id', exercise_notes: 'id', training_restrictions: 'id', sport_activities:'id',
      body_measurements: 'id', progress_photos: 'id'
    };
    const payload = { format: 2, exported_at: new Date().toISOString(), user_id:userId, tables:{}, photos:[] };
    for (const [table, order] of Object.entries(tables)) {
      const all = [];
      for (let start = 0; ; start += 100) {
        const page = await rest(table + '?user_id=eq.' + encodeURIComponent(userId) +
          '&order=' + order + '&limit=100&offset=' + start);
        if (session?.user?.id !== userId) throw new Error('החשבון הוחלף.');
        all.push(...page);
        if (page.length < 100) break;
      }
      payload.tables[table] = all;
    }
    const paths = new Set([...payload.tables.progress_photos.map(row => row.object_path),
      ...payload.tables.user_equipment.map(row => row.settings?.photo).filter(Boolean)]);
    let bytes = 0;
    for (const path of paths) {
      if (session?.user?.id !== userId) throw new Error('החשבון הוחלף.');
      if (!validBackupPath(path, userId)) throw new Error('נתיב תמונה אינו תקין.');
      const photo = await (await photoRequest('authenticated/fitness-private/' + path)).blob();
      bytes += photo.size;
      if (bytes > 18 * 1024 * 1024) throw new Error('התמונות חורגות מנפח הגיבוי הנתמך.');
      payload.photos.push({ path, type:photo.type, data:await encodeBackupPhoto(photo) });
    }
    if (session?.user?.id !== userId) throw new Error('החשבון הוחלף.');
    const blob = new Blob([JSON.stringify(payload)], {type:'application/json'});
    if (blob.size > 25 * 1024 * 1024) throw new Error('קובץ הגיבוי גדול מ־25 מגה־בייט.');
    const url = URL.createObjectURL(blob);
    const link = node('a');
    link.href = url;
    link.download = 'ironlog-export-' + payload.exported_at.slice(0,10) + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    message('קובץ הנתונים נוצר.');
  } finally { button.disabled = false; }
}));

function validBackupPath(path, owner) {
  if (typeof path !== 'string' || !path.startsWith(owner + '/')) return false;
  return path.split('/').every(segment => /^[A-Za-z0-9._-]+$/.test(segment) && segment !== '.' && segment !== '..');
}

function encodeBackupPhoto(blob) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

$('#restore-form').addEventListener('submit', task(async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const file = form.querySelector('input').files[0];
  if (!file || file.size > 25 * 1024 * 1024) throw new Error('בחרו קובץ גיבוי בנפח עד 25 מגה־בייט.');
  const owner = session.user.id;
  const data = JSON.parse(await file.text());
  if (![1,2].includes(data?.format) || (data.format === 2 && data.user_id !== owner) ||
      !data.tables || Array.isArray(data.tables) || typeof data.tables !== 'object' ||
      Object.values(data.tables).some(rows => !Array.isArray(rows) || rows.some(row => row?.user_id !== owner))) {
    throw new Error('קובץ הגיבוי אינו תקין או שייך לחשבון אחר.');
  }
  const permitted = new Set([...(data.tables.progress_photos ?? []).map(row => row.object_path),
    ...(data.tables.user_equipment ?? []).map(row => row.settings?.photo).filter(Boolean)]);
  const photos = data.photos ?? [];
  const allowedTypes = ['image/jpeg','image/png','image/webp','image/heic','image/heif'];
  if (!Array.isArray(photos) || photos.some(photo => !validBackupPath(photo?.path,owner) ||
      !permitted.has(photo.path) || !allowedTypes.includes(photo.type) || typeof photo.data !== 'string')) {
    throw new Error('קובץ הגיבוי כולל תמונות לא תקינות.');
  }
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    for (const photo of photos) {
      if (session?.user?.id !== owner) return;
      const bytes = Uint8Array.from(atob(photo.data), character => character.charCodeAt(0));
      await photoRequest('fitness-private/' + photo.path, 'POST', new Blob([bytes], {type:photo.type}), true);
    }
    if (session?.user?.id !== owner) return;
    const result = await rest('rpc/ironlog_restore_backup', {method:'POST',data:{backup_tables:data.tables}});
    if (session?.user?.id !== owner) return;
    form.reset();
    await history();
    const count = Object.values(result).reduce((sum,value) => sum + Number(value), 0);
    message('השחזור הסתיים. נוספו ' + count + ' רשומות.');
  } finally { button.disabled = false; }
}));

function recordEditor(record) {
  const details=node('details');
  const time=new Date(record.started_at).toLocaleTimeString('he-IL',{hour:'2-digit',minute:'2-digit'});
  details.append(node('summary','עריכת האימון שנשמר ב־'+time));
  const form=node('form');
  function field(label,value,type) {
    const wrapper=node('label',label), input=node('input');
    input.type=type; input.value=value; wrapper.append(input);form.append(wrapper);return input;
  }
  const title=field('שם האימון',record.name,'text');
  title.required=true;title.maxLength=100;
  const notes=field('הערות',record.notes || '','text');notes.maxLength=2000;
  const edits=[];
  for (const item of record.workout_exercises) {
    form.append(node('h3',item.exercises?.name_he || 'תרגיל'));
    for (const set of item.workout_sets) {
      const weight=field('סט '+(set.position+1)+' · ק״ג',set.weight,'number');
      weight.min='0';weight.step='any';weight.required=true;
      const reps=field(item.exercises?.metric==='seconds' ? 'שניות' : 'חזרות',set.reps,'number');
      reps.min='0';reps.max='1000';reps.required=true;
      edits.push({set,weight,reps});
    }
  }
  const save=node('button','שמירת שינויים');form.append(save);details.append(form);
  form.addEventListener('submit',task(async e=>{
    e.preventDefault(); save.disabled=true;
    try {
      const changes=edits.filter(({set,weight,reps})=>Number(set.weight)!==weight.valueAsNumber || set.reps!==reps.valueAsNumber)
        .map(({set,weight,reps})=>({id:set.id,old_weight:set.weight,old_reps:set.reps,weight:weight.valueAsNumber,reps:reps.valueAsNumber}));
      await rest('rpc/ironlog_edit_record',{method:'POST',data:{record_id:record.id,original_name:record.name,
        original_notes:record.notes,new_name:title.value,new_notes:notes.value,changes}});
      await history();message('השינויים נשמרו.');
    } finally {save.disabled=false;}
  }));
  return details;
}

const blockedMuscles=new Set();
function isRestricted(exercise) {
  return exercise.exercise_muscles?.some(link=>blockedMuscles.has(link.muscles?.id));
}
async function refreshRestrictions() {
  const owner=session.user.id;
  const rows=await rest('training_restrictions?select=muscle_id&active=eq.true');
  if (session?.user?.id!==owner) return;
  blockedMuscles.clear();
  for (const row of rows) blockedMuscles.add(row.muscle_id);
  localStorage.setItem(accountKey('restricted'),JSON.stringify([...blockedMuscles]));
  renderExercisePicker();
  if (!$('#catalog').hidden) showCatalog();
}
async function showProfile() {
  const owner=session.user.id, form=$('#profile-form');
  $('#profile-email').textContent=session.user.email || '';
  const [profiles,programs,muscles]=await Promise.all([
    rest('profiles?select=display_name,preferences&limit=1'),rest('workout_programs?select=id,name&order=name'),
    rest('muscles?select=id,name_he&order=name_he'),refreshRestrictions()
  ]);
  if (session?.user?.id!==owner) return;
  const profile=profiles[0] || {};
  form.elements.display_name.value=profile.display_name || '';
  const select=form.elements.next_program;
  const empty=node('option','ללא תוכנית קבועה');empty.value='';
  select.replaceChildren(empty);
  for (const program of programs) {const opt=node('option',program.name);opt.value=program.id;select.append(opt);}
  select.value=profile.preferences?.next_program || '';
  const box=$('#restrictions');box.replaceChildren(node('p','בחירת שריר תסנן תרגילים המפעילים אותו ישירות או כשריר משני.'));
  for (const muscle of muscles) {
    const label=node('label',muscle.name_he,'catalog-filter'), input=node('input');
    input.type='checkbox';input.checked=blockedMuscles.has(muscle.id);
    input.addEventListener('change',task(async()=>{
      input.disabled=true;
      try {
        if (input.checked) await rest('training_restrictions',{method:'POST',data:{user_id:owner,muscle_id:muscle.id,note:'הגבלת עומס אישית'}});
        else await rest('training_restrictions?muscle_id=eq.'+encodeURIComponent(muscle.id)+'&active=eq.true',{method:'PATCH',data:{active:false}});
        await refreshRestrictions();
      } catch(error) {input.checked=!input.checked;throw error;} finally {input.disabled=false;}
    }));
    label.prepend(input);box.append(label);
  }
}
$('#profile-form').addEventListener('submit',task(async e=>{
  e.preventDefault();const form=e.currentTarget;
  await rest('rpc/ironlog_profile_settings',{method:'POST',data:{display_label:form.elements.display_name.value,program_id:form.elements.next_program.value || null}});
  message('ההגדרות נשמרו.');
}));
$('#profile-phase').addEventListener('click',task(async()=>{await view('muscles');$('#phase-editor').open=true;}));
$('#profile-backup').addEventListener('click',task(()=>view('history')));
function localDate(date) {
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
async function pagesOf(path) {
  const owner=session.user.id,rows=[];
  for (let i=0;;i+=100) {
    const part=await rest(path+(path.includes('?')?'&':'?')+'limit=100&offset='+i);
    if (session?.user?.id!==owner) throw new Error('החשבון הוחלף.');
    rows.push(...part);
    if (part.length<100) return rows;
  }
}
async function showCalendar() {
  const month=$('#calendar-month').value;
  if (!/^\d{4}-\d{2}$/.test(month)) return;
  const [year,m]=month.split('-').map(Number);
  const first=new Date(year,m-1,1), end=new Date(year,m,1);
  const [groups,activities]=await Promise.all([
    pagesOf('rpc/ironlog_sessions?started_at=gte.'+first.toISOString()+'&started_at=lt.'+end.toISOString()+'&order=started_at,id'),
    pagesOf('sport_activities?performed_on=gte.'+localDate(first)+'&performed_on=lt.'+localDate(end)+'&order=performed_on,id')
  ]);
  if ($('#calendar-month').value!==month) return;
  const grid=$('#calendar-grid');grid.replaceChildren();
  for (const day of ['א','ב','ג','ד','ה','ו','ש']) grid.append(node('span',day));
  for(let i=0;i<first.getDay();i++) grid.append(node('span'));
  for(let i=1;i<=new Date(year,m,0).getDate();i++) {
    const date=localDate(new Date(year,m-1,i));
    const cell=node('div',String(i));
    const sessions=groups.filter(g=>localDate(new Date(g.started_at))===date);
    if (sessions.length) cell.append(node('small',sessions.length+' אימון כוח'));
    for (const activity of activities.filter(a=>a.performed_on===date)) cell.append(node('small',activity.activity+' · '+activity.minutes+' דק׳'));
    grid.append(cell);
  }
}
async function showHome() {
  const owner=session.user.id, today=new Date();
  $('#home-start').textContent=items.length?'המשך אימון':'אימון חופשי';
  $('#calendar-month').value ||= localDate(today).slice(0,7);
  $('#activity-form [name=day]').value ||= localDate(today);
  $('#home-week').textContent='טוען תמונת מצב…';
  $('#home-next').replaceChildren();
  const first=new Date(today);first.setDate(first.getDate()-first.getDay());first.setHours(0,0,0,0);
  const [groups,coverage,phase,profile,programs]=await Promise.all([
    pagesOf('rpc/ironlog_sessions?started_at=gte.'+first.toISOString()+'&order=started_at,id'),
    rest('rpc/ironlog_muscle_coverage',{method:'POST',data:{zone_name:Intl.DateTimeFormat().resolvedOptions().timeZone}}),
    rest('training_phases?active=eq.true&select=name&limit=1'),
    rest('profiles?select=preferences&limit=1'),rest('workout_programs?select=id,name&order=name'),showCalendar()
  ]);
  if(session?.user?.id!==owner)return;
  const gap=coverage.filter(r=>r.status!=='paused' && Number(r.weekly_target)>Number(r.direct_sets));
  const week=$('#home-week');week.replaceChildren(node('h2',groups.length+' אימוני כוח השבוע'));
  if(phase[0])week.append(node('p','תקופה פעילה · '+phase[0].name));
  if(gap.length)week.append(node('p','מתחת ליעד השבועי · '+gap.map(r=>r.name_he+' ('+r.direct_sets+'/'+r.weekly_target+')').join(' · ')));
  const next=programs.find(p=>p.id===profile[0]?.preferences?.next_program),panel=$('#home-next');
  panel.append(node('h2','האימון הבא'),node('p',next?.name || 'טרם נבחר אימון מתוכנן'));
  panel.append(action(next?'פתיחת האימון המתוכנן':'בחירת תוכנית',task(async()=>{
    if(!next)return view('profile');
    await view('log');$('#program-editor').open=true;await showPrograms();
    const button=[...$('#program-list [data-program]')].find(b=>b.dataset.program===next.id);
    button?.click();
  }),'subtle'));
}
$('#home-start').addEventListener('click',task(()=>view('log')));
$('#calendar-month').addEventListener('change',task(showCalendar));
$('#activity-form').addEventListener('submit',task(async e=>{
  e.preventDefault(); const f=e.currentTarget,b=f.querySelector('button');b.disabled=true;
  try {
    await rest('sport_activities',{method:'POST',data:{user_id:session.user.id,activity:f.elements.activity.value.trim(),
      performed_on:f.elements.day.value,minutes:Number(f.elements.minutes.value)}});
    $('#calendar-month').value=f.elements.day.value.slice(0,7);await showCalendar();message('הפעילות נשמרה.');
  } finally {b.disabled=false;}
}));

if (location.hash.includes('access_token=') || location.hash.includes('error=')) {
  window.history.replaceState(null, '', location.pathname + location.search);
}
try {
  const stored = localStorage.getItem(sessionKey);
  session = JSON.parse(stored ?? sessionStorage.getItem(sessionKey) ?? 'null');
  if (!stored && session) setSession(session);
  if (session) await enter();
} catch {
  message('לא ניתן לטעון את החשבון. אפשר להיכנס שוב.', true);
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js', {updateViaCache:'none'}).catch(() => {});
