/**
 * רישום נסיעות ברכב המשפחתי - צד השרת.
 * הקוד הזה יושב בתוך גיליון Google פרטי ושומר בו את כל הנתונים.
 * הוראות התקנה: README.md
 *
 * @OnlyCurrentDoc
 */

var TIME_ZONE = 'Asia/Jerusalem';
var CARS_SHEET = 'רכבים';
var DRIVERS_SHEET = 'נהגים';
var CARS_HEADER = ['מספר רכב', 'טלפון מנהל', 'נוצר בתאריך'];
var DRIVERS_HEADER = ['מספר רכב', 'טלפון', 'תפקיד', 'סיסמה מוצפנת', 'מלח', 'הצטרף בתאריך'];
var TRIPS_HEADER = ['טלפון', 'תאריך ושעה', 'יעד', 'הערה', 'הערת מנהל', 'מזהה'];
var MANAGER = 'מנהל';
var DRIVER = 'נהג';

var MIN_PASSWORD = 4;
var MAX_PASSWORD = 100;
var MAX_TEXT = 500;
var HASH_ROUNDS = 200;
var SESSION_SECONDS = 6 * 60 * 60;
var MAX_FAILED_LOGINS = 8;
var LOCKOUT_SECONDS = 15 * 60;

// ---------- כניסת הבקשות ----------

var ACTIONS = {
  check: checkDriver,
  createCar: createCar,
  setPassword: setPassword,
  login: login,
  startTrip: startTrip,
  history: history,
  managerNote: managerNote,
  drivers: drivers,
  resetPassword: resetPassword
};

function doGet() {
  return reply({ ok: true, message: 'השרת פעיל' });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var request = JSON.parse(e.postData.contents);
    if (!request || !Object.prototype.hasOwnProperty.call(ACTIONS, request.action)) {
      fail('BAD_REQUEST', 'בקשה לא מוכרת.');
    }
    if (!lock.tryLock(20000)) fail('BUSY', 'המערכת עמוסה כרגע. יש לנסות שוב.');
    var data = ACTIONS[request.action](request);
    SpreadsheetApp.flush();
    return reply({ ok: true, data: data });
  } catch (err) {
    if (err && err.userCode) return reply({ ok: false, code: err.userCode, message: err.message });
    console.error(err && err.stack ? err.stack : err);
    return reply({ ok: false, code: 'SERVER', message: 'אירעה תקלה בשרת. יש לנסות שוב.' });
  } finally {
    lock.releaseLock();
  }
}

function reply(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}

function fail(code, message) {
  var err = new Error(message);
  err.userCode = code;
  throw err;
}

// ---------- פעולות פתוחות ----------

/** בודק רכב ואז טלפון. טלפון חדש מצורף לרכב. */
function checkDriver(request) {
  var car = readCar(request.car);
  if (!findCar(car)) fail('NO_CAR', 'מספר הרכב לא מוגדר במערכת.');
  var phone = readPhone(request.phone);
  var driver = findDriver(car, phone);
  if (!driver) {
    addRow(driversSheet(), [text(car), text(phone), text(DRIVER), '', '', new Date()]);
    return { next: 'setPassword' };
  }
  return { next: driver.hash ? 'password' : 'setPassword' };
}

function createCar(request) {
  var car = readCar(request.car);
  var phone = readPhone(request.phone);
  var password = readPassword(request.password);
  if (findCar(car)) fail('CAR_EXISTS', 'מספר הרכב כבר מוגדר במערכת.');
  var secret = hashNew(password);
  addRow(driversSheet(), [text(car), text(phone), text(MANAGER), text(secret.hash), text(secret.salt), new Date()]);
  addRow(carsSheet(), [text(car), text(phone), new Date()]);
  tripsSheet(car);
  return {};
}

/** אפשרי רק כשאין לנהג סיסמה: בכניסה ראשונה או אחרי איפוס. */
function setPassword(request) {
  var driver = findDriver(readCar(request.car), readPhone(request.phone));
  if (!driver) fail('NO_DRIVER', 'מספר הטלפון לא מוגדר ברכב הזה.');
  if (driver.hash) fail('HAS_PASSWORD', 'למספר הטלפון כבר מוגדרת סיסמא.');
  var secret = hashNew(readPassword(request.password));
  driversSheet().getRange(driver.row, 4, 1, 2).setValues([[text(secret.hash), text(secret.salt)]]);
  return {};
}

function login(request) {
  var car = readCar(request.car);
  var phone = readPhone(request.phone);
  var cache = CacheService.getScriptCache();
  var failKey = 'fail:' + car + ':' + phone;
  var failures = Number(cache.get(failKey) || 0);
  if (failures >= MAX_FAILED_LOGINS) {
    fail('LOCKED', 'יותר מדי ניסיונות שגויים. אפשר לנסות שוב בעוד 15 דקות.');
  }
  var driver = findDriver(car, phone);
  var password = typeof request.password === 'string' ? request.password.slice(0, MAX_PASSWORD) : '';
  if (!driver || !driver.hash || hashPassword(password, driver.salt) !== driver.hash) {
    cache.put(failKey, String(failures + 1), LOCKOUT_SECONDS);
    fail('BAD_PASSWORD', 'הסיסמא שגויה.');
  }
  cache.remove(failKey);
  var token = Utilities.getUuid() + Utilities.getUuid();
  cache.put('session:' + token, JSON.stringify({ car: car, phone: phone, salt: driver.salt }), SESSION_SECONDS);
  return { token: token, manager: driver.role === MANAGER };
}

// ---------- פעולות אחרי כניסה ----------

function startTrip(request) {
  var driver = requireLogin(request);
  var destination = readText(request.destination);
  if (!destination) fail('NO_DESTINATION', 'יש למלא לאן נוסעים.');
  var note = readText(request.note);
  var id = readId(request.id);
  var sheet = tripsSheet(driver.car);
  // אותו מזהה נשלח שוב כשהתשובה הקודמת לא הגיעה לטלפון, ואז אין לרשום שורה נוספת.
  var existing = findTrip(sheet, id);
  if (existing) return publicTrip(existing);
  var trip = { id: id, phone: driver.phone, time: new Date(), destination: destination, note: note, managerNote: '' };
  addRow(sheet, [text(trip.phone), trip.time, text(destination), text(note), '', text(id)]);
  return publicTrip(trip);
}

function history(request) {
  var driver = requireManager(request);
  return { trips: readTrips(tripsSheet(driver.car)).reverse().map(publicTrip) };
}

function managerNote(request) {
  var driver = requireManager(request);
  var note = readText(request.note);
  var sheet = tripsSheet(driver.car);
  var trip = findTrip(sheet, readId(request.id));
  if (!trip) fail('NO_TRIP', 'הנסיעה לא נמצאה.');
  sheet.getRange(trip.row, 5).setValue(text(note));
  return { managerNote: note };
}

function drivers(request) {
  var manager = requireManager(request);
  var list = readDrivers().filter(function (d) { return d.car === manager.car; });
  return {
    drivers: list.map(function (d) {
      return { phone: d.phone, manager: d.role === MANAGER, hasPassword: Boolean(d.hash) };
    })
  };
}

function resetPassword(request) {
  var manager = requireManager(request);
  var driver = findDriver(manager.car, readPhone(request.phone));
  if (!driver) fail('NO_DRIVER', 'מספר הטלפון לא מוגדר ברכב הזה.');
  // איפוס של המנהל היה מאפשר לכל מי שמכיר את הטלפון שלו להפוך למנהל.
  if (driver.role === MANAGER) fail('IS_MANAGER', 'אי אפשר לאפס מכאן את סיסמת המנהל.');
  driversSheet().getRange(driver.row, 4, 1, 2).setValues([['', '']]);
  CacheService.getScriptCache().remove('fail:' + driver.car + ':' + driver.phone);
  return {};
}

// ---------- הרשאות וסיסמאות ----------

function requireLogin(request) {
  var token = typeof request.token === 'string' ? request.token : '';
  var saved = /^[0-9a-f-]{72}$/.test(token) ? CacheService.getScriptCache().get('session:' + token) : null;
  var session = saved ? JSON.parse(saved) : null;
  var driver = session ? findDriver(session.car, session.phone) : null;
  // השוואת המלח מנתקת מי שסיסמתו אופסה מאז שנכנס.
  if (!driver || !driver.hash || driver.salt !== session.salt) {
    fail('LOGGED_OUT', 'צריך להיכנס מחדש.');
  }
  return driver;
}

function requireManager(request) {
  var driver = requireLogin(request);
  if (driver.role !== MANAGER) fail('NOT_MANAGER', 'הפעולה פתוחה למנהל הרכב בלבד.');
  return driver;
}

function hashNew(password) {
  var salt = Utilities.getUuid();
  return { salt: salt, hash: hashPassword(password, salt) };
}

function hashPassword(password, salt) {
  var key = Utilities.newBlob(pepper() + password).getBytes();
  var block = Utilities.newBlob(salt).getBytes();
  for (var i = 0; i < HASH_ROUNDS; i++) block = Utilities.computeHmacSha256Signature(block, key);
  return Utilities.base64Encode(block);
}

/** סוד שנוצר פעם אחת ונשמר בהגדרות הסקריפט, מחוץ לגיליון. */
function pepper() {
  var properties = PropertiesService.getScriptProperties();
  var value = properties.getProperty('PEPPER');
  if (!value) {
    value = Utilities.getUuid() + Utilities.getUuid();
    properties.setProperty('PEPPER', value);
  }
  return value;
}

// ---------- בדיקות קלט ----------

function digits(value) {
  return String(value === undefined || value === null ? '' : value).replace(/\D/g, '');
}

function readCar(value) {
  var car = digits(value);
  if (!/^\d{5,8}$/.test(car)) fail('BAD_CAR', 'מספר הרכב לא תקין. יש להקליד 5 עד 8 ספרות.');
  return car;
}

function readPhone(value) {
  var phone = digits(value);
  if (!/^05\d{8}$/.test(phone)) fail('BAD_PHONE', 'מספר הטלפון לא תקין. יש להקליד 10 ספרות שמתחילות ב-05.');
  return phone;
}

function readPassword(value) {
  if (typeof value !== 'string' || value.length < MIN_PASSWORD || value.length > MAX_PASSWORD) {
    fail('SHORT_PASSWORD', 'הסיסמא צריכה להכיל לפחות ' + MIN_PASSWORD + ' תווים.');
  }
  return value;
}

function readText(value) {
  var result = String(value === undefined || value === null ? '' : value).trim();
  if (result.length > MAX_TEXT) fail('LONG_TEXT', 'הטקסט ארוך מדי. אפשר לכתוב עד ' + MAX_TEXT + ' תווים.');
  return result;
}

function readId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) fail('BAD_REQUEST', 'בקשה לא תקינה.');
  return value;
}

// ---------- גיליון ----------

/** הגרש מכריח את הגיליון לשמור טקסט, כדי ש-05 לא יאבד אפס ו-= לא יהפוך לנוסחה. */
function text(value) {
  return value === '' ? '' : "'" + value;
}

function addRow(sheet, row) {
  sheet.appendRow(row);
}

function getSheet(name, header, dateColumn) {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName(name);
  if (!sheet) {
    book.setSpreadsheetTimeZone(TIME_ZONE);
    sheet = book.insertSheet(name);
    sheet.appendRow(header);
    sheet.setFrozenRows(1);
    sheet.setRightToLeft(true);
    sheet.getRange(1, 1, 1, header.length).setFontWeight('bold');
    sheet.getRange(2, dateColumn, sheet.getMaxRows() - 1, 1).setNumberFormat('dd/MM/yyyy HH:mm');
  }
  return sheet;
}

function carsSheet() { return getSheet(CARS_SHEET, CARS_HEADER, 3); }
function driversSheet() { return getSheet(DRIVERS_SHEET, DRIVERS_HEADER, 6); }
function tripsSheet(car) { return getSheet('נסיעות ' + car, TRIPS_HEADER, 2); }

/** שורות הנתונים בלי הכותרת. שורה ראשונה של נתונים היא שורה 2 בגיליון. */
function rows(sheet) {
  return sheet.getDataRange().getValues().slice(1);
}

function findCar(car) {
  return rows(carsSheet()).some(function (r) { return digits(r[0]) === car; });
}

function readDrivers() {
  return rows(driversSheet()).map(function (r, i) {
    var phone = digits(r[1]);
    // אם ערכו את הגיליון ביד והאפס המוביל נעלם, מחזירים אותו.
    if (phone.length === 9) phone = '0' + phone;
    return { row: i + 2, car: digits(r[0]), phone: phone, role: String(r[2]).trim(), hash: String(r[3]), salt: String(r[4]) };
  });
}

function findDriver(car, phone) {
  return readDrivers().filter(function (d) { return d.car === car && d.phone === phone; })[0] || null;
}

function readTrips(sheet) {
  return rows(sheet).map(function (r, i) {
    return { row: i + 2, phone: String(r[0]), time: r[1], destination: String(r[2]), note: String(r[3]), managerNote: String(r[4]), id: String(r[5]) };
  }).filter(function (t) { return t.id; });
}

function findTrip(sheet, id) {
  return readTrips(sheet).filter(function (t) { return t.id === id; })[0] || null;
}

function publicTrip(trip) {
  return {
    id: trip.id,
    phone: trip.phone,
    time: trip.time instanceof Date ? Utilities.formatDate(trip.time, TIME_ZONE, 'dd/MM/yyyy HH:mm') : String(trip.time),
    destination: trip.destination,
    note: trip.note,
    managerNote: trip.managerNote
  };
}
