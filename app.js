'use strict';

const $ = id => document.getElementById(id);

// העמוד שאליו חוזרים בלחיצה על "אחורה" בטלפון.
const PARENT = {
  addCar: 'home', setPassword: 'home', trip: 'home', tripDone: 'home',
  manager: 'home', history: 'manager', drivers: 'manager'
};

let view = 'home';
let session = null;      // נשמר בזיכרון בלבד. רענון העמוד מחייב כניסה מחדש.
let entry = null;        // הרכב והטלפון שנבדקו בעמוד הראשי
let tripId = null;
let backEntry = false;

// ---------- הרכב והטלפון האחרונים במכשיר הזה ----------

const LAST_ENTRY = 'last-entry';

function rememberEntry() {
  // בגלישה פרטית האחסון עלול להיות חסום, ואז פשוט לא מציעים כלום.
  try { localStorage.setItem(LAST_ENTRY, JSON.stringify(entry)); } catch {}
}

function suggestLastEntry() {
  try {
    const last = JSON.parse(localStorage.getItem(LAST_ENTRY));
    if (!last) return;
    $('login-car').value = formatCar(digits(last.car));
    $('login-phone').value = digits(last.phone);
  } catch {}
}

// ---------- תקשורת ----------

class ApiError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function api(action, data) {
  if (!window.API_URL) throw new ApiError('SETUP', 'האפליקציה עוד לא מחוברת לגיליון.');
  let body;
  try {
    // גוף טקסט פשוט, כי Apps Script לא עונה לבקשת preflight.
    const response = await fetch(window.API_URL, { method: 'POST', body: JSON.stringify({ action, ...data }) });
    body = await response.json();
  } catch {
    throw new ApiError('NETWORK', 'אין תקשורת עם השרת. יש לבדוק את החיבור ולנסות שוב.');
  }
  if (!body.ok) throw new ApiError(body.code, body.message);
  return body.data;
}

/** מריץ פעולה, נועל את הכפתור עד לתשובה ומציג שגיאה אם יש. */
async function run(button, busyText, action) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = busyText;
  say('');
  try {
    await action();
  } catch (err) {
    if (err.code === 'LOGGED_OUT') show('home');
    if (!(err instanceof ApiError)) console.error(err);
    say(err instanceof ApiError ? err.message : 'אירעה תקלה. יש לנסות שוב.', true);
  } finally {
    button.disabled = false;
    if (button.textContent === busyText) button.textContent = label;
  }
}

// ---------- תצוגה ----------

function say(text, isError = false) {
  const box = $('message');
  box.textContent = text;
  box.hidden = !text;
  box.classList.toggle('error', isError);
  if (text) box.scrollIntoView({ block: 'nearest' });
}

function show(next) {
  view = next;
  say('');
  if (next === 'home') {
    session = null;
    $('login-password').value = '';
    $('password-step').hidden = true;
  } else if (!backEntry) {
    history.pushState(null, '');
    backEntry = true;
  }
  for (const section of document.querySelectorAll('[data-view]')) section.hidden = section.dataset.view !== next;
  for (const p of document.querySelectorAll('[data-who]')) {
    p.textContent = entry ? `רכב ${formatCar(entry.car)}, טלפון ${entry.phone}` : '';
  }
  window.scrollTo(0, 0);
  const heading = document.querySelector(`[data-view="${next}"] h1`);
  heading.tabIndex = -1;
  heading.focus();
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const digits = value => value.replace(/\D/g, '');

function formatCar(car) {
  if (car.length === 8) return `${car.slice(0, 3)}-${car.slice(3, 5)}-${car.slice(5)}`;
  if (car.length === 7) return `${car.slice(0, 2)}-${car.slice(2, 5)}-${car.slice(5)}`;
  return car;
}

function checkCar(value) {
  const car = digits(value);
  if (!/^\d{5,8}$/.test(car)) throw new ApiError('BAD_CAR', 'מספר הרכב לא תקין. יש להקליד 5 עד 8 ספרות.');
  return car;
}

function checkPhone(value) {
  const phone = digits(value);
  if (!/^05\d{8}$/.test(phone)) throw new ApiError('BAD_PHONE', 'מספר הטלפון לא תקין. יש להקליד 10 ספרות שמתחילות ב-05.');
  return phone;
}

function checkPassword(value) {
  if (value.length < 4) throw new ApiError('SHORT_PASSWORD', 'הסיסמא צריכה להכיל לפחות 4 תווים.');
  return value;
}

function onSubmit(formId, busyText, action) {
  $(formId).addEventListener('submit', event => {
    event.preventDefault();
    const button = event.target.querySelector('button.primary');
    if (!button.disabled) run(button, busyText, action);
  });
}

// ---------- עמוד ראשי ----------

onSubmit('login-form', 'בודק...', async () => {
  const car = checkCar($('login-car').value);
  const phone = checkPhone($('login-phone').value);

  if ($('password-step').hidden) {
    const { next } = await api('check', { car, phone });
    entry = { car, phone };
    rememberEntry();
    if (next === 'setPassword') {
      $('password-form').reset();
      show('setPassword');
    } else {
      $('password-step').hidden = false;
      $('login-password').focus();
    }
    return;
  }

  const password = $('login-password').value;
  if (!password) throw new ApiError('NO_PASSWORD', 'יש להזין סיסמא.');
  const result = await api('login', { car, phone, password });
  session = result.token;
  $('login-password').value = '';
  if (result.manager) {
    show('manager');
  } else {
    $('trip-form').reset();
    tripId = crypto.randomUUID();
    show('trip');
  }
});

// שינוי הרכב או הטלפון מחייב בדיקה מחדש לפני הסיסמא.
for (const id of ['login-car', 'login-phone']) {
  $(id).addEventListener('input', () => {
    $('password-step').hidden = true;
    $('login-password').value = '';
  });
}
for (const id of ['login-car', 'new-car']) {
  $(id).addEventListener('blur', event => { event.target.value = formatCar(digits(event.target.value)); });
}

// ---------- הוספת רכב והגדרת סיסמא ----------

onSubmit('car-form', 'יוצר רכב...', async () => {
  const car = checkCar($('new-car').value);
  const phone = checkPhone($('new-phone').value);
  const password = checkPassword($('new-password').value);
  await api('createCar', { car, phone, password });
  $('car-form').reset();
  $('login-car').value = formatCar(car);
  $('login-phone').value = phone;
  show('home');
  say('הרכב נוצר בהצלחה. אפשר להיכנס.');
});

onSubmit('password-form', 'שומר...', async () => {
  const password = checkPassword($('password-1').value);
  if (password !== $('password-2').value) throw new ApiError('MISMATCH', 'הסיסמאות לא זהות. יש להקליד אותן שוב.');
  await api('setPassword', { ...entry, password });
  $('password-form').reset();
  show('home');
  say('סיסמא הוגדרה בהצלחה. יש להיכנס מחדש כדי לדווח.');
});

// ---------- דיווח נסיעה ----------

onSubmit('trip-form', 'רושם נסיעה...', async () => {
  const destination = $('destination').value.trim();
  if (!destination) throw new ApiError('NO_DESTINATION', 'יש למלא לאן נוסעים.');
  const trip = await api('startTrip', { token: session, id: tripId, destination, note: $('trip-note').value });
  const summary = $('trip-summary');
  summary.replaceChildren();
  const lines = [['טלפון', trip.phone], ['תאריך ושעה', trip.time], ['יעד', trip.destination], ['הערה', trip.note || 'אין']];
  for (const [name, value] of lines) summary.append(el('dt', '', name), el('dd', '', value));
  show('tripDone');
});

// ---------- מנהל ----------

$('open-history').addEventListener('click', event => run(event.target, 'טוען...', async () => {
  const { trips } = await api('history', { token: session });
  $('trips').replaceChildren(...(trips.length ? trips.map(tripItem) : [el('li', '', 'עדיין לא נרשמו נסיעות ברכב הזה.')]));
  show('history');
}));

function tripItem(trip) {
  const item = el('li');
  item.append(el('p', 'destination', trip.destination), el('p', 'meta', `${trip.time}, ${trip.phone}`));
  if (trip.note) item.append(el('p', 'note', trip.note));

  const label = el('label', '', 'הערת מנהל');
  const input = el('textarea');
  input.id = label.htmlFor = `note-${trip.id}`;
  input.rows = 1;
  input.maxLength = 500;
  input.value = trip.managerNote;

  const button = el('button', 'small', 'שמירת הערה');
  button.type = 'button';
  const status = el('span', 'meta');
  status.setAttribute('role', 'status');
  input.addEventListener('input', () => { status.textContent = ''; });
  button.addEventListener('click', () => run(button, 'שומר...', async () => {
    status.textContent = '';
    await api('managerNote', { token: session, id: trip.id, note: input.value });
    status.textContent = 'ההערה נשמרה';
  }));

  const save = el('div', 'save');
  save.append(button, status);
  item.append(label, input, save);
  return item;
}

$('open-drivers').addEventListener('click', event => run(event.target, 'טוען...', async () => {
  const { drivers } = await api('drivers', { token: session });
  $('drivers').replaceChildren(...drivers.map(driverItem));
  show('drivers');
}));

function driverItem(driver) {
  const item = el('li', 'driver');
  const info = el('div');
  const status = el('p', 'meta', driver.manager ? 'מנהל הרכב' : driver.hasPassword ? 'מוגדרת סיסמא' : 'עוד לא הוגדרה סיסמא');
  info.append(el('p', 'phone', driver.phone), status);
  item.append(info);
  if (driver.manager || !driver.hasPassword) return item;

  const button = el('button', 'small', 'איפוס סיסמא');
  button.type = 'button';
  const cancel = () => {
    button.classList.remove('confirm');
    button.textContent = 'איפוס סיסמא';
  };
  button.addEventListener('blur', () => { if (!button.disabled) cancel(); });
  button.addEventListener('click', () => {
    if (!button.classList.contains('confirm')) {
      button.classList.add('confirm');
      button.textContent = 'לאשר איפוס?';
      return;
    }
    run(button, 'מאפס...', async () => {
      await api('resetPassword', { token: session, phone: driver.phone });
      button.remove();
      status.textContent = 'הסיסמא אופסה. בכניסה הבאה הנהג יגדיר סיסמא חדשה.';
    });
  });
  item.append(button);
  return item;
}

// ---------- ניווט ----------

for (const button of document.querySelectorAll('[data-go]')) {
  button.addEventListener('click', () => show(button.dataset.go));
}

window.addEventListener('popstate', () => {
  backEntry = false;
  if (view !== 'home') show(PARENT[view]);
});

suggestLastEntry();
$('setup').hidden = Boolean(window.API_URL);
