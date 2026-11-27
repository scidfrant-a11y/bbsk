/**
 * 籃球報名系統 ─ Google 試算表後端
 *
 * 部署步驟請看同資料夾的 README.md
 *
 * 這支程式會在你的 Google 試算表上自動建立兩張工作表：
 *   Settings       ─ 活動設定（單列資料）
 *   Registrations  ─ 報名名單
 *
 * 不需要任何資料庫，也不需要金鑰。
 */

var TZ_OFFSET = 8 * 3600 * 1000;
var DAY = 86400000;
var LOCK_TIMEOUT = 20000;

var SETTINGS_SHEET = 'Settings';
var REG_SHEET = 'Registrations';

/** 每次改版請更新，用來確認線上部署的版本是否為最新 */
var CODE_VERSION = 'v2026-11-27-3';

var SETTINGS_KEYS = [
  'event_title', 'event_location', 'event_time_text',
  'open_weekday', 'open_time', 'close_weekday', 'close_time',
  'status_override', 'capacity', 'waitlist_enabled', 'waitlist_limit',
  'auto_promote', 'company_priority', 'paused_week'
];

var REG_KEYS = [
  'id', 'week_key', 'name', 'phone', 'note',
  'is_company', 'status', 'cancel_token', 'created_at', 'cancelled_at'
];

var DEFAULTS = {
  event_title: '週四夜間籃球團',
  event_location: '汐止北峰國小運動場 2F',
  event_time_text: '每週四 18:00 - 20:00',
  open_weekday: 1,
  open_time: '12:00',
  close_weekday: 3,
  close_time: '18:00',
  status_override: 'auto',
  capacity: 20,
  waitlist_enabled: true,
  waitlist_limit: 10,
  auto_promote: true,
  company_priority: 12,
  paused_week: ''
};

var TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
var PHONE_RE = /^09\d{8}$/;
var TOKEN_RE = /^[0-9a-fA-F-]{36}$/;

/* ------------------------------------------------------------------ */
/* 進入點                                                              */
/* ------------------------------------------------------------------ */

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse(e && e.postData && e.postData.contents ? e.postData.contents : '{}');
  } catch (err) {
    body = {};
  }
  try {
    return json_(handle_(body || {}));
  } catch (err) {
    return json_({ error: (err && err.message) || '伺服器錯誤，請稍後再試' });
  }
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.debug === '1') {
    try {
      return json_(debugDump_());
    } catch (err) {
      return json_({ error: (err && err.message) || '診斷失敗' });
    }
  }
  return json_({ ok: true, version: CODE_VERSION, hint: '請以 POST 呼叫此 API', time: new Date().toISOString() });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

function handle_(body) {
  var action = text_(body.action) || 'status';

  if (action === 'status') return publicStatus_();
  if (action === 'register') return publicRegister_(body);
  if (action === 'lookup') return publicLookup_(body);
  if (action === 'cancel') return publicCancel_(body);

  if (action === 'login-status') return { initialized: !!props_().getProperty('admin_password_hash') };
  if (action === 'setup') return adminSetup_(body);
  if (action === 'login') return adminLogin_(body);

  var secret = props_().getProperty('token_secret') || '';
  if (!props_().getProperty('admin_password_hash')) return { error: '尚未設定管理員帳號' };
  if (!verifyToken_(text_(body.token), secret)) return { error: '登入已過期，請重新登入' };

  if (action === 'change-password') return adminChangePassword_(body);
  if (action === 'save-settings') return adminSaveSettings_(body);
  if (action === 'roster') return adminRoster_(body);
  if (action === 'add-entry') return adminAddEntry_(body);
  if (action === 'set-company') return adminSetCompany_(body);
  if (action === 'remove-entry' || action === 'restore-entry') return adminSetStatus_(action, body);

  return { error: '未知的操作' };
}

/* ------------------------------------------------------------------ */
/* 前台：名單狀態                                                      */
/* ------------------------------------------------------------------ */

function publicStatus_() {
  var s = readSettings_();
  var win = computeWindow_(s);
  var regs = readRegs_();
  var active = [];
  var cancelled = 0;
  var i;

  for (i = 0; i < regs.length; i++) {
    if (!sameWeek_(regs[i].week_key, win.weekKey)) continue;
    if (regs[i].status === 'active') active.push(regs[i]);
    else if (regs[i].status === 'cancelled') cancelled++;
  }

  var ordered = orderRows_(active, s.company_priority);
  var list = [];
  for (i = 0; i < ordered.length; i++) {
    list.push({
      id: ordered[i].id,
      name: ordered[i].name,
      phone: maskPhone(ordered[i].phone),
      created_at: ordered[i].created_at,
      is_company: ordered[i].is_company === true,
      position: i + 1
    });
  }

  return {
    settings: {
      event_title: s.event_title,
      event_location: s.event_location,
      event_time_text: s.event_time_text,
      capacity: s.capacity,
      waitlist_enabled: s.waitlist_enabled,
      waitlist_limit: s.waitlist_limit,
      open_weekday: s.open_weekday,
      open_time: s.open_time,
      close_weekday: s.close_weekday,
      close_time: s.close_time,
      paused_week: s.paused_week || null,
      company_priority: s.company_priority
    },
    window: win,
    confirmed: list.slice(0, s.capacity),
    waitlist: list.slice(s.capacity),
    cancelledCount: cancelled
  };
}

/* ------------------------------------------------------------------ */
/* 前台：報名                                                          */
/* ------------------------------------------------------------------ */

function publicRegister_(body) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT)) return { error: '系統忙碌中，請稍後再試' };

  try {
    var s = readSettings_();
    var win = computeWindow_(s);
    var name = text_(body.name).slice(0, 40);
    var phone = normalizePhone(body.phone);
    var note = text_(body.note).slice(0, 200);
    var isCompany = body.is_company === true || text_(body.is_company) === 'true';

    if (!name) return { error: '請填寫姓名' };
    if (!PHONE_RE.test(phone)) return { error: '手機號碼格式不正確，請輸入手機 09 開頭共 10 碼' };

    if (win.state !== 'open') {
      var closedMsg = win.state === 'upcoming'
        ? '報名尚未開放'
        : win.state === 'paused'
          ? '本週球局暫停一次，下週再報名'
          : '本週報名已截止';
      return { error: closedMsg };
    }

    var active = activeOfWeek_(readRegs_(), win.weekKey);
    var i;
    for (i = 0; i < active.length; i++) {
      if (active[i].phone === phone) return { error: '此手機號碼本週已報名過了' };
    }

    var total = active.length;
    if (total >= s.capacity) {
      if (!s.waitlist_enabled) return { error: '名額已滿，本週不開放候補' };
      if (total - s.capacity >= s.waitlist_limit) return { error: '名額與候補皆已額滿' };
    }

    var reg = {
      id: Utilities.getUuid(),
      week_key: win.weekKey,
      name: name,
      phone: phone,
      note: note,
      is_company: isCompany,
      status: 'active',
      cancel_token: Utilities.getUuid(),
      created_at: new Date().toISOString(),
      cancelled_at: ''
    };
    appendReg_(reg);

    active.push(reg);
    var ordered = orderRows_(active, s.company_priority);
    var idx = 0;
    for (i = 0; i < ordered.length; i++) {
      if (ordered[i].id === reg.id) { idx = i + 1; break; }
    }
    var isConfirmed = idx > 0 && idx <= s.capacity;

    return {
      ok: true,
      id: reg.id,
      cancel_token: reg.cancel_token,
      name: name,
      phone: phone,
      is_company: isCompany,
      status: isConfirmed ? 'confirmed' : 'waitlist',
      position: isConfirmed ? idx : Math.max(1, idx - s.capacity)
    };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* 前台：查詢 / 取消                                                   */
/* ------------------------------------------------------------------ */

function publicLookup_(body) {
  var s = readSettings_();
  var win = computeWindow_(s);
  var token = text_(body.token);

  if (!TOKEN_RE.test(token)) return { error: '取消連結無效' };
  var reg = findRegByToken_(token);
  if (!reg) return { error: '找不到這筆報名' };

  var status = reg.status;
  var position = 0;

  if (reg.status === 'active') {
    var ordered = orderRows_(activeOfWeek_(readRegs_(), reg.week_key), s.company_priority);
    var idx = 0;
    for (var i = 0; i < ordered.length; i++) {
      if (ordered[i].id === reg.id) { idx = i + 1; break; }
    }
    status = idx > 0 && idx <= s.capacity ? 'confirmed' : 'waitlist';
    position = idx <= s.capacity ? idx : Math.max(1, idx - s.capacity);
  }

  return {
    registration: {
      name: reg.name,
      phone: maskPhone(reg.phone),
      week_key: reg.week_key,
      status: status,
      position: position,
      created_at: reg.created_at
    },
    isCurrentWeek: sameWeek_(reg.week_key, win.weekKey),
    settings: {
      event_title: s.event_title,
      event_time_text: s.event_time_text,
      event_location: s.event_location
    }
  };
}

function publicCancel_(body) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT)) return { error: '系統忙碌中，請稍後再試' };

  try {
    var s = readSettings_();
    var token = text_(body.token);

    if (!TOKEN_RE.test(token)) return { error: '取消連結無效' };
    var reg = findRegByToken_(token);
    if (!reg) return { error: '找不到這筆報名' };
    if (reg.status !== 'active') return { error: '這筆報名已經取消過了' };

    // 先記下「取消前」的完整順位，才能正確判斷是不是真的有人被遞補上來
    var before = s.auto_promote
      ? orderRows_(activeOfWeek_(readRegs_(), reg.week_key), s.company_priority)
      : [];
    var wasConfirmed = false;
    for (var i = 0; i < before.length; i++) {
      if (before[i].id === reg.id) {
        wasConfirmed = (i + 1) <= s.capacity;
        break;
      }
    }

    updateReg_(reg.id, { status: 'cancelled', cancelled_at: new Date().toISOString() });

    // 只有「原本是正取」的人取消，候補第一位才會遞補成正取
    var promoted = null;
    if (s.auto_promote && wasConfirmed && before.length > s.capacity) {
      promoted = before[s.capacity].name;
    }

    return { ok: true, promoted: promoted };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* 管理後台：帳號                                                      */
/* ------------------------------------------------------------------ */

function adminSetup_(body) {
  var p = props_();
  if (p.getProperty('admin_password_hash')) return { error: '管理員帳號已設定過' };

  var pw = text_(body.password);
  if (pw.length < 6) return { error: '密碼至少 6 碼' };

  var secret = Utilities.getUuid() + Utilities.getUuid();
  p.setProperty('admin_password_hash', hashPassword_(pw));
  p.setProperty('token_secret', secret);

  return { ok: true, token: makeToken_(secret) };
}

function adminLogin_(body) {
  var p = props_();
  var stored = p.getProperty('admin_password_hash');
  if (!stored) return { error: '尚未設定管理密碼' };
  if (hashPassword_(text_(body.password)) !== stored) return { error: '密碼不正確' };
  return { ok: true, token: makeToken_(p.getProperty('token_secret') || '') };
}

function adminChangePassword_(body) {
  var pw = text_(body.newPassword);
  if (pw.length < 6) return { error: '新密碼至少 6 碼' };
  props_().setProperty('admin_password_hash', hashPassword_(pw));
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 管理後台：設定                                                      */
/* ------------------------------------------------------------------ */

function adminSaveSettings_(body) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT)) return { error: '系統忙碌中，請稍後再試' };

  try {
    var s = readSettings_();
    var p = body.settings || {};

    var capacity = clamp_(p.capacity, 1, 200, null);
    var waitlistLimit = clamp_(p.waitlist_limit, 0, 200, null);
    var openWeekday = clamp_(p.open_weekday, 1, 7, null);
    var closeWeekday = clamp_(p.close_weekday, 1, 7, null);
    var companyPriority = (p.company_priority === undefined || p.company_priority === null || p.company_priority === '')
      ? s.company_priority
      : clamp_(p.company_priority, 0, 200, null);

    if (capacity === null || waitlistLimit === null || openWeekday === null
      || closeWeekday === null || companyPriority === null) {
      return { error: '數值格式不正確' };
    }
    if (!TIME_RE.test(text_(p.open_time)) || !TIME_RE.test(text_(p.close_time))) {
      return { error: '時間格式需為 HH:MM' };
    }
    var override = text_(p.status_override) || 'auto';
    if (['auto', 'open', 'closed'].indexOf(override) < 0) return { error: '開放狀態不正確' };

    var currentWeek = weekKeyOf_(computeWeek_(Date.now()));
    var pausedNow = !!p.paused;

    writeSettings_({
      event_title: text_(p.event_title).slice(0, 60) || s.event_title,
      event_location: text_(p.event_location).slice(0, 80),
      event_time_text: text_(p.event_time_text).slice(0, 60),
      open_weekday: openWeekday,
      open_time: text_(p.open_time),
      close_weekday: closeWeekday,
      close_time: text_(p.close_time),
      status_override: override,
      capacity: capacity,
      waitlist_enabled: !!p.waitlist_enabled,
      waitlist_limit: waitlistLimit,
      auto_promote: !!p.auto_promote,
      company_priority: companyPriority,
      paused_week: pausedNow ? currentWeek : ''
    });

    var cleared = 0;
    if (pausedNow && text_(s.paused_week) !== currentWeek) {
      var regs = readRegs_();
      var nowIso = new Date().toISOString();
      for (var i = 0; i < regs.length; i++) {
        if (regs[i].week_key === currentWeek && regs[i].status === 'active') {
          updateReg_(regs[i].id, { status: 'cancelled', cancelled_at: nowIso });
          cleared++;
        }
      }
    }

    return { ok: true, settings: settingsOut_(readSettings_()), cleared: cleared };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* 管理後台：名單                                                      */
/* ------------------------------------------------------------------ */

function adminRoster_(body) {
  var s = readSettings_();
  var week = text_(body.week) || weekKeyOf_(computeWeek_(Date.now()));
  var regs = readRegs_();
  var weekRegs = [];
  var i;

  for (i = 0; i < regs.length; i++) {
    if (sameWeek_(regs[i].week_key, week)) weekRegs.push(regs[i]);
  }

  var ordered = orderRows_(activeOnly_(weekRegs), s.company_priority);
  var rows = [];

  for (i = 0; i < weekRegs.length; i++) {
    var r = weekRegs[i];
    var idx = -1;
    for (var j = 0; j < ordered.length; j++) {
      if (ordered[j].id === r.id) { idx = j; break; }
    }
    rows.push({
      id: r.id,
      name: r.name,
      phone: r.phone,
      note: r.note,
      status: r.status,
      created_at: r.created_at,
      cancelled_at: r.cancelled_at,
      is_company: r.is_company === true,
      position: idx >= 0 ? idx + 1 : 0,
      bucket: r.status === 'cancelled' ? 'cancelled' : (idx + 1 <= s.capacity ? 'confirmed' : 'waitlist')
    });
  }

  return { week: week, settings: settingsOut_(s), rows: rows };
}

function adminAddEntry_(body) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT)) return { error: '系統忙碌中，請稍後再試' };

  try {
    var week = text_(body.week) || weekKeyOf_(computeWeek_(Date.now()));
    var name = text_(body.name).slice(0, 40);
    var phone = normalizePhone(body.phone);
    var note = text_(body.note).slice(0, 200);
    var isCompany = body.is_company === true || text_(body.is_company) === 'true';

    if (!name) return { error: '請填寫姓名' };
    if (!PHONE_RE.test(phone)) return { error: '手機號碼格式不正確，請輸入 09 開頭共 10 碼' };

    var active = activeOfWeek_(readRegs_(), week);
    for (var i = 0; i < active.length; i++) {
      if (active[i].phone === phone) return { error: '此手機號碼本週已在名單中' };
    }

    appendReg_({
      id: Utilities.getUuid(),
      week_key: week,
      name: name,
      phone: phone,
      note: note,
      is_company: isCompany,
      status: 'active',
      cancel_token: Utilities.getUuid(),
      created_at: new Date().toISOString(),
      cancelled_at: ''
    });

    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function adminSetCompany_(body) {
  var week = text_(body.week) || weekKeyOf_(computeWeek_(Date.now()));
  var id = text_(body.id);
  if (!id) return { error: '缺少名單編號' };

  var reg = findReg_(id);
  if (!reg || !sameWeek_(reg.week_key, week)) return { error: '找不到這筆名單' };

  updateReg_(id, { is_company: body.is_company === true || text_(body.is_company) === 'true' });
  return { ok: true };
}

function adminSetStatus_(action, body) {
  var week = text_(body.week) || weekKeyOf_(computeWeek_(Date.now()));
  var id = text_(body.id);
  if (!id) return { error: '缺少名單編號' };

  var reg = findReg_(id);
  if (!reg || !sameWeek_(reg.week_key, week)) return { error: '找不到這筆名單' };

  updateReg_(id, action === 'remove-entry'
    ? { status: 'cancelled', cancelled_at: new Date().toISOString() }
    : { status: 'active', cancelled_at: '' });

  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 試算表讀寫                                                          */
/* ------------------------------------------------------------------ */

function book_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('找不到試算表，請確認此腳本是從試算表的「擴充功能 → Apps Script」開啟');
  return ss;
}

function settingsSheet_() {
  var ss = book_();
  var sh = ss.getSheetByName(SETTINGS_SHEET);
  if (!sh) {
    sh = ss.insertSheet(SETTINGS_SHEET);
    sh.getRange(1, 1, 1, SETTINGS_KEYS.length).setValues([SETTINGS_KEYS]);
    var row = [];
    for (var i = 0; i < SETTINGS_KEYS.length; i++) row.push(DEFAULTS[SETTINGS_KEYS[i]]);
    sh.getRange(2, 1, 1, row.length).setValues([row]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function regSheet_() {
  var ss = book_();
  var sh = ss.getSheetByName(REG_SHEET);
  if (!sh) {
    sh = ss.insertSheet(REG_SHEET);
    sh.getRange(1, 1, 1, REG_KEYS.length).setValues([REG_KEYS]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function readSettings_() {
  var sh = settingsSheet_();
  var tz = book_().getSpreadsheetTimeZone() || 'Asia/Taipei';
  var values = sh.getRange(2, 1, 1, SETTINGS_KEYS.length).getValues()[0];
  var raw = {};
  var i;
  for (i = 0; i < SETTINGS_KEYS.length; i++) raw[SETTINGS_KEYS[i]] = values[i];

  var override = text_(raw.status_override);
  return {
    event_title: text_(raw.event_title) || DEFAULTS.event_title,
    event_location: text_(raw.event_location),
    event_time_text: text_(raw.event_time_text),
    open_weekday: clamp_(raw.open_weekday, 1, 7, DEFAULTS.open_weekday),
    open_time: timeText_(raw.open_time, tz, DEFAULTS.open_time),
    close_weekday: clamp_(raw.close_weekday, 1, 7, DEFAULTS.close_weekday),
    close_time: timeText_(raw.close_time, tz, DEFAULTS.close_time),
    status_override: ['auto', 'open', 'closed'].indexOf(override) >= 0 ? override : 'auto',
    capacity: clamp_(raw.capacity, 1, 200, DEFAULTS.capacity),
    waitlist_enabled: bool_(raw.waitlist_enabled),
    waitlist_limit: clamp_(raw.waitlist_limit, 0, 200, DEFAULTS.waitlist_limit),
    auto_promote: bool_(raw.auto_promote),
    company_priority: clamp_(raw.company_priority, 0, 200, DEFAULTS.company_priority),
    paused_week: weekKeyText_(raw.paused_week, tz)
  };
}

function settingsOut_(s) {
  return {
    event_title: s.event_title,
    event_location: s.event_location,
    event_time_text: s.event_time_text,
    open_weekday: s.open_weekday,
    open_time: s.open_time,
    close_weekday: s.close_weekday,
    close_time: s.close_time,
    status_override: s.status_override,
    capacity: s.capacity,
    waitlist_enabled: s.waitlist_enabled,
    waitlist_limit: s.waitlist_limit,
    auto_promote: s.auto_promote,
    company_priority: s.company_priority,
    paused_week: s.paused_week || null
  };
}

function writeSettings_(s) {
  var sh = settingsSheet_();
  var row = [];
  for (var i = 0; i < SETTINGS_KEYS.length; i++) {
    var v = s[SETTINGS_KEYS[i]];
    row.push(v === undefined || v === null ? '' : v);
  }
  sh.getRange(2, 1, 1, row.length).setValues([row]);
}

/**
 * 依「表頭名稱」找出每一欄的實際位置。
 * 這樣就算有人在試算表最前面插入一欄、或欄位順序被調動，
 * 程式也不會讀錯欄（讀錯欄會導致週次比對不到，名單整批消失）。
 */
function regColumns_(sh) {
  var lastCol = sh.getLastColumn();
  if (lastCol < 1) lastCol = REG_KEYS.length;

  var header = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var map = {};
  var matched = 0;
  var c;
  var key;

  for (c = 0; c < header.length; c++) {
    key = text_(header[c]).toLowerCase().replace(/\s+/g, '_');
    if (!key) continue;
    if (REG_KEYS.indexOf(key) >= 0 && map[key] === undefined) {
      map[key] = c;
      matched++;
    }
  }

  // 表頭認不得（新表、或表頭被改壞）就退回預設順序
  if (matched < 3) {
    map = {};
    for (c = 0; c < REG_KEYS.length; c++) map[REG_KEYS[c]] = c;
  }

  var width = lastCol;
  for (c = 0; c < REG_KEYS.length; c++) {
    var idx = map[REG_KEYS[c]];
    if (idx !== undefined && idx + 1 > width) width = idx + 1;
  }

  return { map: map, width: Math.max(width, 1) };
}

function readRegs_() {
  var sh = regSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];

  var tz = book_().getSpreadsheetTimeZone() || 'Asia/Taipei';
  var col = regColumns_(sh);
  var values = sh.getRange(2, 1, last - 1, col.width).getValues();
  var out = [];

  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var pick = function (field) {
      var pos = col.map[field];
      if (pos === undefined || pos >= row.length) return '';
      return row[pos];
    };

    var id = text_(pick('id'));
    var name = text_(pick('name'));
    if (!id && !name) continue;

    var createdAt = iso_(pick('created_at'));
    var weekKey = weekKeyText_(pick('week_key'), tz);

    // 週次必須是乾淨的 YYYY-MM-DD；若儲存格被 Google 轉成日期、或格式跑掉，
    // 就改用「報名時間」推算週次，避免整筆名單被誤判成別週而消失。
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekKey)) {
      var createdMs = Date.parse(createdAt);
      if (!isNaN(createdMs)) weekKey = weekKeyOf_(computeWeek_(createdMs));
    }

    out.push({
      id: id,
      week_key: weekKey,
      name: name,
      phone: normalizePhone(pick('phone')),
      note: text_(pick('note')),
      is_company: bool_(pick('is_company')),
      status: text_(pick('status')) || 'active',
      cancel_token: text_(pick('cancel_token')),
      created_at: createdAt,
      cancelled_at: pick('cancelled_at') ? iso_(pick('cancelled_at')) : null
    });
  }

  return out;
}

function appendReg_(reg) {
  var sh = regSheet_();
  var col = regColumns_(sh);
  var row = sh.getLastRow() + 1;
  if (row < 2) row = 2;

  var values = [];
  for (var c = 0; c < col.width; c++) values.push('');

  for (var i = 0; i < REG_KEYS.length; i++) {
    var pos = col.map[REG_KEYS[i]];
    if (pos === undefined) continue;
    var v = reg[REG_KEYS[i]];
    values[pos] = v === undefined || v === null ? '' : v;
  }

  // 先把「週次」欄位設成純文字格式，避免 Google 把 2026-11-23 自動判讀成日期
  var weekCol = col.map.week_key;
  if (weekCol !== undefined) sh.getRange(row, weekCol + 1).setNumberFormat('@');

  sh.getRange(row, 1, 1, col.width).setValues([values]);
  return true;
}

function updateReg_(id, patch) {
  var sh = regSheet_();
  var row = findRow_(id, sh);
  if (!row) return false;

  var col = regColumns_(sh);
  var keys = Object.keys(patch);
  for (var i = 0; i < keys.length; i++) {
    var pos = col.map[keys[i]];
    if (pos === undefined) continue;
    var v = patch[keys[i]];
    sh.getRange(row, pos + 1).setValue(v === null || v === undefined ? '' : v);
  }
  return true;
}

function findRow_(id, sheet) {
  var sh = sheet || regSheet_();
  var last = sh.getLastRow();
  if (last < 2) return 0;

  var col = regColumns_(sh);
  var idCol = (col.map.id === undefined ? 0 : col.map.id) + 1;
  var ids = sh.getRange(2, idCol, last - 1, 1).getValues();
  var target = text_(id);
  for (var i = 0; i < ids.length; i++) {
    if (text_(ids[i][0]) === target) return i + 2;
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* 商業邏輯輔助                                                        */
/* ------------------------------------------------------------------ */

function computeWindow_(s) {
  var now = Date.now();
  var local = new Date(now + TZ_OFFSET);
  var isoDow = ((local.getUTCDay() + 6) % 7) + 1;
  var mondayLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - (isoDow - 1) * DAY;
  var weekKey = weekKeyOf_(mondayLocal);

  var at = function (weekday, time) {
    var parts = text_(time).split(':');
    var h = Number(parts[0]) || 0;
    var m = Number(parts[1]) || 0;
    return mondayLocal + (weekday - 1) * DAY + h * 3600000 + m * 60000 - TZ_OFFSET;
  };

  var openAt = at(s.open_weekday, s.open_time);
  var closeAt = at(s.close_weekday, s.close_time);

  var state = 'closed';
  if (text_(s.paused_week) === weekKey) state = 'paused';
  else if (s.status_override === 'open') state = 'open';
  else if (s.status_override === 'closed') state = 'closed';
  else if (now < openAt) state = 'upcoming';
  else if (now < closeAt) state = 'open';

  return {
    now: now,
    weekKey: weekKey,
    openAt: openAt,
    closeAt: closeAt,
    nextOpenAt: now < openAt ? openAt : openAt + 7 * DAY,
    state: state
  };
}

function computeWeek_(now) {
  var local = new Date(now + TZ_OFFSET);
  var isoDow = ((local.getUTCDay() + 6) % 7) + 1;
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - (isoDow - 1) * DAY;
}

function weekKeyOf_(ms) {
  var d = new Date(ms);
  return d.getUTCFullYear() + '-' + pad_(d.getUTCMonth() + 1) + '-' + pad_(d.getUTCDate());
}

/** 公司員工優先佔用前 N 個順位，其餘（含超出名額的員工）依報名時間排序 */
function orderRows_(rows, priority) {
  var quota = clamp_(priority, 0, 200, 0);
  var byTime = rows.slice().sort(function (a, b) {
    return String(a.created_at).localeCompare(String(b.created_at));
  });

  var head = [];
  var used = {};
  var i;
  for (i = 0; i < byTime.length; i++) {
    if (byTime[i].is_company === true && head.length < quota) {
      head.push(byTime[i]);
      used[byTime[i].id] = true;
    }
  }

  var tail = [];
  for (i = 0; i < byTime.length; i++) {
    if (!used[byTime[i].id]) tail.push(byTime[i]);
  }

  return head.concat(tail);
}

function activeOfWeek_(regs, weekKey) {
  var out = [];
  for (var i = 0; i < regs.length; i++) {
    if (sameWeek_(regs[i].week_key, weekKey) && regs[i].status === 'active') out.push(regs[i]);
  }
  return out;
}

/**
 * 判斷兩個週次字串是否為同一週。
 * 週次一定是「星期一」，彼此相差 7 天，因此只要相差在 26 小時內就視為同一週。
 * 這樣就算試算表時區不是 +8、或儲存格被轉成日期少了幾小時，也不會誤判。
 */
function sameWeek_(a, b) {
  var ka = text_(a);
  var kb = text_(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  var da = Date.parse(ka + 'T00:00:00Z');
  var db = Date.parse(kb + 'T00:00:00Z');
  if (isNaN(da) || isNaN(db)) return false;
  return Math.abs(da - db) <= 26 * 3600 * 1000;
}

function activeOnly_(regs) {
  var out = [];
  for (var i = 0; i < regs.length; i++) {
    if (regs[i].status === 'active') out.push(regs[i]);
  }
  return out;
}

function findRegByToken_(token) {
  var target = text_(token);
  var regs = readRegs_();
  for (var i = 0; i < regs.length; i++) {
    if (regs[i].cancel_token === target) return regs[i];
  }
  return null;
}

function findReg_(id) {
  var target = text_(id);
  var regs = readRegs_();
  for (var i = 0; i < regs.length; i++) {
    if (regs[i].id === target) return regs[i];
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function props_() {
  return PropertiesService.getScriptProperties();
}

function hex_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i];
    if (b < 0) b += 256;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function hashPassword_(pw) {
  return hex_(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    'bb-admin::' + pw,
    Utilities.Charset.UTF_8
  ));
}

function makeToken_(secret, ts) {
  var stamp = ts || Date.now();
  var sig = hex_(Utilities.computeHmacSha256Signature('admin|' + stamp, secret, Utilities.Charset.UTF_8));
  return stamp + '.' + sig;
}

function verifyToken_(token, secret) {
  if (!token || !secret || token.indexOf('.') < 0) return false;
  var parts = token.split('.');
  var ts = Number(parts[0]);
  if (!ts) return false;
  if (Date.now() - ts > 1000 * 3600 * 24 * 30) return false;
  var expect = hex_(Utilities.computeHmacSha256Signature('admin|' + ts, secret, Utilities.Charset.UTF_8));
  return parts[1] === expect;
}

function maskPhone(p) {
  var digits = String(p || '').replace(/\D/g, '');
  if (digits.length < 7) return '***';
  return digits.slice(0, 4) + '***' + digits.slice(-3);
}

function normalizePhone(v) {
  var d = String(v === null || v === undefined ? '' : v).replace(/\D/g, '');
  if (d.indexOf('886') === 0) d = '0' + d.slice(3);
  if (/^9\d{8}$/.test(d)) d = '0' + d;
  return d;
}

function text_(v) {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function clamp_(v, min, max, dflt) {
  var n = Number(v);
  if (!isFinite(n)) return dflt;
  n = Math.round(n);
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

function bool_(v) {
  return v === true || text_(v).toLowerCase() === 'true';
}

function iso_(v) {
  if (v instanceof Date) return v.toISOString();
  return text_(v);
}

/**
 * 把試算表讀回來的一格值正規化成 YYYY-MM-DD。
 * Google 試算表會把 "2026-11-23" 這種文字自動判定成日期，讀回來就變成 Date 物件，
 * 若直接轉字串會變成 "Mon Nov 23 2026 ..."，導致週次比對全部對不上（名單看起來變空）。
 */
function weekKeyText_(v, tz) {
  var zone = tz || 'Asia/Taipei';
  if (v instanceof Date) return Utilities.formatDate(v, zone, 'yyyy-MM-dd');
  var s = text_(v);
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  var d = new Date(s);
  if (!isNaN(d.getTime())) return Utilities.formatDate(d, zone, 'yyyy-MM-dd');
  return s;
}

/** 把試算表讀回來的一格值正規化成 HH:mm（同樣處理被自動轉成時間的狀況） */
function timeText_(v, tz, dflt) {
  var zone = tz || 'Asia/Taipei';
  if (v instanceof Date) return Utilities.formatDate(v, zone, 'HH:mm');
  var s = text_(v);
  if (TIME_RE.test(s)) return s;
  var d = new Date(s);
  if (!isNaN(d.getTime())) return Utilities.formatDate(d, zone, 'HH:mm');
  return dflt;
}

function pad_(n) {
  return (n < 10 ? '0' : '') + n;
}

/* ------------------------------------------------------------------ */
/* 一次性測試（在編輯器選 testApi 按執行，可確認腳本正常）              */
/* ------------------------------------------------------------------ */

function testApi() {
  Logger.log(JSON.stringify(publicStatus_(), null, 2));
}

/**
 * 流程自我檢查（純邏輯、不會寫入你的試算表）
 * 在編輯器選 testFlow 按執行，看「執行記錄」即可確認：
 *   員工優先排序 → 正取/候補切分 → 取消後遞補 → 跨週不誤判
 */
function testFlow() {
  var capacity = 3;
  var rows = [
    { id: 'a', name: '一般A', phone: '0911111111', is_company: false, status: 'active', created_at: '2026-11-23T01:00:00.000Z' },
    { id: 'b', name: '員工B', phone: '0922222222', is_company: true, status: 'active', created_at: '2026-11-23T02:00:00.000Z' },
    { id: 'c', name: '一般C', phone: '0933333333', is_company: false, status: 'active', created_at: '2026-11-23T03:00:00.000Z' },
    { id: 'd', name: '候補D', phone: '0944444444', is_company: false, status: 'active', created_at: '2026-11-23T04:00:00.000Z' }
  ];

  var ordered = orderRows_(rows, 1);
  Logger.log('1) 排序（員工優先 1 位）：' + ordered.map(function (r) { return r.name; }).join(' / '));
  Logger.log('2) 正取：' + ordered.slice(0, capacity).map(function (r) { return r.name; }).join(' / '));
  Logger.log('   候補：' + ordered.slice(capacity).map(function (r) { return r.name; }).join(' / ') || '（無）');

  // 模擬「正取 a 取消」→ 候補第一位 d 遞補
  var afterCancelA = ordered.filter(function (r) { return r.id !== 'a'; });
  Logger.log('3) 正取 a 取消後，遞補者應為：' + (afterCancelA.length > capacity ? afterCancelA[capacity].name : '（無人遞補）'));

  // 模擬「候補 d 取消」→ 不該有人被遞補
  var afterCancelD = ordered.filter(function (r) { return r.id !== 'd'; });
  Logger.log('4) 候補 d 取消後，遞補者應為：' + (afterCancelD.length > capacity ? afterCancelD[capacity].name : '（無人遞補）'));

  Logger.log('5) 同一週（相差 7 天）應為 true：' + sameWeek_('2026-11-23', '2026-11-30'));
  Logger.log('   不同週（相差 14 天）應為 false：' + sameWeek_('2026-11-23', '2026-12-07'));
  Logger.log('6) 手機正規化 886912345678 → ' + normalizePhone('886912345678'));
  Logger.log('   手機遮罩 0912345678 → ' + maskPhone('0912345678'));
  Logger.log('7) 試算表本週週次：' + weekKeyOf_(computeWeek_(Date.now())));
}

/* ------------------------------------------------------------------ */
/* 診斷用（瀏覽器開啟 .../exec?debug=1 會回傳試算表實際內容）          */
/* ------------------------------------------------------------------ */

function debugDump_() {
  var out = {
    codeVersion: CODE_VERSION,
    spreadsheet: '',
    timezone: '',
    sheets: [],
    regLastRow: 0,
    registrations: [],
    settingsRaw: null,
    window: null,
    normalized: [],
    error: null
  };

  try {
    var ss = book_();
    out.spreadsheet = ss.getName();
    out.timezone = ss.getSpreadsheetTimeZone();

    var sheets = ss.getSheets();
    var i;
    for (i = 0; i < sheets.length; i++) out.sheets.push(sheets[i].getName());

    var cell = function (v) {
      if (v instanceof Date) return 'DATE:' + v.toISOString();
      return (typeof v) + ':' + String(v);
    };

    var sh = ss.getSheetByName(REG_SHEET);
    if (sh) {
      var last = sh.getLastRow();
      out.regLastRow = last;
      if (last >= 2) {
        var values = sh.getRange(2, 1, Math.min(last - 1, 20), REG_KEYS.length).getValues();
        for (var r = 0; r < values.length; r++) {
          var row = [];
          for (var c = 0; c < values[r].length; c++) {
            if (c === 3) { row.push('phone:skip'); continue; }
            row.push(cell(values[r][c]));
          }
          out.registrations.push(row);
        }
      }
    }

    var settingsSh = ss.getSheetByName(SETTINGS_SHEET);
    if (settingsSh && settingsSh.getLastRow() >= 2) {
      var srow = settingsSh.getRange(2, 1, 1, SETTINGS_KEYS.length).getValues()[0];
      var obj = {};
      for (var k = 0; k < SETTINGS_KEYS.length; k++) obj[SETTINGS_KEYS[k]] = cell(srow[k]);
      out.settingsRaw = obj;
    }

    out.window = computeWindow_(readSettings_());

    var regs = readRegs_();
    for (var m = 0; m < regs.length; m++) {
      out.normalized.push(regs[m].week_key + ' | ' + regs[m].status);
    }
  } catch (err) {
    out.error = (err && err.message) || String(err);
  }

  return out;
}