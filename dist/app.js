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
    name: $('#workout [name=workoutName]').value,
    notes: $('#workout [name=notes]').value
  }));
}

function restoreDraft() {
  const draft = JSON.parse(localStorage.getItem(accountKey('draft')) || 'null');
  if (!draft) return newDraft();
  ({ draftId, startedAt, items } = draft);
  $('#workout [name=workoutName]').value = draft.name;
  $('#workout [name=notes]').value = draft.notes;
  renderItems();
}

function newDraft() {
  items = [];
  draftId = crypto.randomUUID();
  startedAt = null;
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
  const select = $('#exercise');
  const groups = new Map();
  for (const exercise of catalog) {
    const group = exercise.exercise_muscles?.find(link => link.role === 'primary')?.muscles?.name_he ?? 'תרגילים נוספים';
    if (!groups.has(group)) {
      const options = node('optgroup');
      options.label = group;
      groups.set(group, options);
    }
    const option = node('option', exercise.name_he);
    option.value = exercise.id;
    groups.get(group).append(option);
  }
  select.replaceChildren(...[...groups.values()].sort((a,b) => a.label.localeCompare(b.label, 'he')));
  const lastExercise = localStorage.getItem(accountKey('last-picked-exercise'));
  if (catalog.some(exercise => exercise.id === lastExercise)) select.value = lastExercise;
  $('#auth').hidden = true;
  $('#workspace').hidden = false;
  $('#logout').hidden = false;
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
$('#add-exercise').addEventListener('click', () => {
  const exercise = catalog.find(exercise => exercise.id === $('#exercise').value);
  if (!exercise || items.length >= 40) return;
  startedAt ||= new Date().toISOString();
  localStorage.setItem(accountKey('last-picked-exercise'), exercise.id);
  const item = { exercise, sets: [blankSet(exercise)] };
  items.push(item);
  renderItems();
  saveDraft();
  void loadPrevious(item, true);
});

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
      items.splice(itemIndex + 1, 0, { exercise:item.exercise, equipment:item.equipment, sets:item.sets.map(copiedSet) });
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
          item.restUntil = Date.now() + 1000 * (item.equipment?.rest_seconds ?? 90);
          if (next && !next.edited && !next.planned && !next.completed) {
            next.weight = set.weight;
            next.reps = set.reps;
            next.side = set.side;
          }
        }
        renderItems();
        saveDraft();
        updateRestTimer();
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
        if (Math.abs(point.clientX - x) >= 56 && Math.abs(point.clientY - y) < 30) confirm.click();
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
  const alternatives = catalog.filter(exercise => exercise.id !== item.exercise.id &&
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
$('#workout').addEventListener('input', event => {
  if (['workoutName', 'notes'].includes(event.target.name)) saveDraft();
});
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
  const form = event.currentTarget;
  const data = new FormData(form);
  const name = data.get('workoutName').trim();
  if (!name) { message('יש להזין שם אימון.', true); return; }
  const completed = items.map(item => ({
    exercise: item.exercise.id,
    ...(item.equipment && { equipment_id: item.equipment.id }),
    sets: item.sets.filter(set => set.completed).map(({weight, reps, side}) => ({weight, reps, ...(side && side !== 'both' && {side})}))
  })).filter(item => item.sets.length);
  if (!completed.length) { message('יש לאשר לפחות סט אחד לפני שמירת האימון.', true); return; }
  const key = accountKey('pending');
  const pending = JSON.parse(localStorage.getItem(key) || '[]');
  if (!pending.some(workout => workout.workout_id === draftId)) {
    pending.push({
      workout_id: draftId, workout_name: name, workout_started: startedAt,
      workout_notes: data.get('notes'), items: completed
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
          ? [{ exercise, sets: item.sets.map(copiedSet) }] : [];
      });
      if (!planned.length) { message('אין תרגילים זמינים בתוכנית.', true); return; }
      items = planned;
      startedAt = new Date().toISOString();
      $('#workout [name=workoutName]').value = program.name;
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
  const name = $('#workout [name=workoutName]').value.trim();
  if (!name) { message('יש להזין שם לאימון.', true); return; }
  button.disabled = true;
  try {
    await rest('workout_programs', { method:'POST', data:{
      user_id:session.user.id, name, plan:items.map(item => ({
        exercise_id:item.exercise.id, sets:item.sets.map(({weight,reps,side}) => ({weight,reps,...(side && side !== 'both' && {side})}))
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

const projection = 'id,name,started_at,completed_at,notes,workout_exercises(position,exercise_id,exercises(name_he,metric),workout_sets(position,weight,reps,side,completed))';
async function history(more = false) {
  const start = more ? offset : 0;
  const rows = await rest('workouts?select=' + projection + '&order=started_at.desc,id.desc&limit=' + pageSize + '&offset=' + start);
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
    card.append(node('summary', workout.name + ' · ' + date));
    card.append(node('p', 'נפח עבודה ' + new Intl.NumberFormat('he-IL').format(workoutVolume(workout)) + ' ק״ג', 'muted'));
    if (workout.notes) card.append(node('p', workout.notes));
    const exercises = node('ul');
    for (const item of workout.workout_exercises.sort((a,b) => a.position-b.position)) {
      const row = node('li');
      row.append(node('h2', item.exercises?.name_he || 'תרגיל'));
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
        return exercise && sets.length ? [{ exercise, sets }] : [];
      });
      if (!copied.length) { message('אין תרגילים זמינים לשכפול.', true); return; }
      items = copied;
      startedAt = new Date().toISOString();
      $('#workout [name=workoutName]').value = workout.name;
      renderItems();
      saveDraft();
      await view('log');
    }), 'subtle');
    card.append(exercises, duplicate);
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
  const groups = new Map();
  for (const item of catalog) {
    if (!(item.name_he + ' ' + item.name_en).toLocaleLowerCase().includes(query)) continue;
    if ($('#catalog-favorites').checked && !favorites.has(item.id)) continue;
    const primary = item.exercise_muscles?.filter(link => link.role === 'primary') ?? [];
    const main = primary[0]?.muscles;
    if ($('#catalog-phase-only').checked && period &&
        primary.every(link => !['active','priority'].includes(period[link.muscles?.id]))) continue;
    const group = main?.name_he ?? 'תרגילים נוספים';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(item);
  }
  const list = $('#catalog-list');
  list.replaceChildren();
  for (const [group, entries] of [...groups].sort(([a],[b]) => a.localeCompare(b, 'he'))) {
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
  if (!groups.size) list.append(node('li', 'אין תרגילים מתאימים.'));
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
    if (row.suggestions.length) {
      card.append(node('strong', 'תרגילים מומלצים'));
      const choices = node('div', undefined, 'muscle-choices');
      for (const exercise of row.suggestions) {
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
  const [rows, latest] = await Promise.all([
    rest('rpc/ironlog_muscle_coverage', { method:'POST', data:{
      zone_name:Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Jerusalem'
    } }),
    rest('rpc/ironlog_muscle_last_worked', { method:'POST', data:{} })
  ]);
  const lastDirect = new Map(latest.map(row => [row.muscle_id,row.last_direct]));
  if (session?.user?.id !== owner) return;
  renderCoverage(rows, lastDirect);
}

let mapMode = 'weekly';
const coverageLegends = {
  weekly:'ירוק: היעד הושג · כתום: כיסוי חלקי · אדום: טרם בוצע סט ישיר · אפור: מושהה · כחול: אין יעד',
  live:'ירוק: סט ישיר אושר · כתום: סט משני אושר · כחול: טרם סומן · אפור: מושהה',
  recovery:'אדום: פחות מיממה · כתום: יום עד יומיים · ירוק: יותר מיומיים · כחול: אין נתון · אפור: מושהה. הצבעים משקפים זמן מהעבודה הישירה האחרונה.'
};
function renderCoverage(rows, lastDirect) {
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
    renderCoverage(rows,lastDirect);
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
      'M60 3a12 12 0 1 1 0 24a12 12 0 0 1 0-24 M53 28H67L68 34L83 37L92 53L101 88L95 101L89 93L79 65L76 83L80 102L76 135L75 153L77 181H65L62 156L61 119H59L58 156L55 181H43L45 153L44 135L40 102L44 83L41 65L31 93L25 101L19 88L28 53L37 37L52 34Z' }));
    body.append(svg('path', { d:bodyContours[side], fill:'none', stroke:'currentColor', 'stroke-opacity':'.28' }));
    for (const row of rows) {
      if (!positions.includes(row.muscle_id)) continue;
      const region = regionShapes[row.muscle_id];
      const target = Number(row.weekly_target);
      const direct = Number(row.direct_sets);
      let status = target === 0 ? 'untargeted' : direct >= target ? 'met' : direct > 0 ? 'partial' : 'missing';
      if (mapMode === 'live') status = worked.get(row.muscle_id) === 'primary' ? 'met' :
        worked.has(row.muscle_id) ? 'partial' : 'untargeted';
      if (mapMode === 'recovery') {
        const last = lastDirect.get(row.muscle_id);
        const hours = last ? (Date.now() - Date.parse(last)) / 3600000 : null;
        status = hours === null ? 'untargeted' : hours >= 48 ? 'met' : hours >= 24 ? 'partial' : 'missing';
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
        const anatomy = node('p',muscleAnatomy[row.muscle_id], 'muscle-anatomy');
        anatomy.lang = 'en';
        anatomy.dir = 'ltr';
        detail.append(anatomy);
        const last = lastDirect.get(row.muscle_id);
        if (last) {
          const hours = Math.max(0, Math.floor((Date.now() - Date.parse(last)) / 3600000));
          const wording = hours < 24 ? 'פחות מיום' : Math.floor(hours / 24) + ' ימים';
          detail.append(node('p','חלפו ' + wording + ' מעבודה ישירה. הזמן משקף אומדן כללי להתאוששות.' ,'muted'));
        }
        const exercises = catalog.filter(item => item.exercise_muscles?.some(link =>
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
    rest('training_phases?select=id,name,phase_muscles(muscle_id,status,weekly_target)&active=eq.true&limit=1')
  ]);
  if (phaseRequest !== request || session?.user?.id !== owner) return;
  const [phase] = phases;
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
  form.append(preset, ...fields.map(field => field.row), save);
  if (phase) form.append(start);
  form.addEventListener('submit', task(async event => {
    event.preventDefault();
    if (session?.user?.id !== owner) return;
    const today = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format();
    save.disabled = start.disabled = true;
    try {
      await rest('rpc/ironlog_save_phase', { method: 'POST', data: {
        phase_id: event.submitter === start ? null : phase?.id ?? null,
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
  let count = 0, sets = 0, volume = 0;
  for (let offset = 0; ; offset += 100) {
    const rows = await rest('workouts?select=' + projection + phaseFilter() + '&completed_at=gte.' +
      encodeURIComponent(start.toISOString()) + '&order=completed_at.desc,id.desc&limit=100&offset=' + offset);
    if (session?.user?.id !== owner || request !== progressQuery) return;
    count += rows.length;
    volume += rows.reduce((sum, workout) => sum + workoutVolume(workout), 0);
    sets += rows.reduce((sum, workout) => sum + workout.workout_exercises.reduce((subtotal, item) =>
      subtotal + item.workout_sets.filter(set => set.completed).length, 0), 0);
    if (rows.length < 100) break;
  }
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
  const best = row => Math.max(...row.sets.map(set => Number(timed ? set.reps : set.weight)));
  const scores = rows.map(best);
  const peak = Math.max(...scores);
  const unit = timed ? ' שניות' : ' ק״ג';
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
  if (timed) return;
  const recent = rows[0].sets;
  const candidates = recent.filter(set => set.weight > 0 && set.reps >= 1 && set.reps <= 10);
  if (candidates.length) {
    const estimate = Math.max(...candidates.map(set => Number(set.weight) * (Number(set.reps) === 1 ? 1 : 1 + Number(set.reps) / 30)));
    panel.append(node('p', 'אומדן חזרה מרבית באימון האחרון · ' + formatNumber(estimate) + ' ק״ג', 'muted'));
  }
  if (recent.length && recent.every(set => set.weight > 0 && set.reps >= 12)) {
    panel.append(node('p', 'אם שמרתם על טכניקה יציבה והמאמץ מתאים, אפשר לשקול מדרגת משקל אחת באימון הבא.', 'muted'));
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
    return node('li',values.join(' · '));
  }));
  const photosList = $('#progress-photos');
  clearPhotoPreviews();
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
  for (const name of ['weight_kg','waist_cm']) {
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
  exercise.replaceChildren(...catalog.map(item => {
    const option = node('option', item.name_he);
    option.value = item.id;
    return option;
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
      workout_sets: 'id', exercise_notes: 'id', training_restrictions: 'id',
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
