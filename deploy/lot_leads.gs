/** 月老姻緣籤名單：寫進試算表＋寄信通知。
 *  貼到試算表的「擴充功能 → Apps Script」，部署成網頁應用程式（執行身分：我；存取權：所有人），
 *  再把部署網址設成 Render 的 LOT_WEBHOOK_URL。網址只給網站伺服器用，不要公開。 */
const HEAD = ['領取時間', '姓名', '手機', '性別', '出生年', '居住地區', '方便聯絡', '抽到的籤', '小禮', '兌換碼'];
const COLS = ['time', 'name', 'phone', 'gender', 'birth_year', 'area', 'contact_time', 'lot', 'gift', 'code'];
const NOTIFY = 'dating1314520@gmail.com';

function doPost(e) {
  const out = (o) => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  const lock = LockService.getScriptLock();
  try {
    const d = JSON.parse(e.postData.contents);
    if (!/^LOT[A-Z0-9]{8}$/.test(String(d.code))) return out({ ok: false });
    lock.waitLock(15000);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.getSheetByName('月老姻緣籤名單') || ss.insertSheet('月老姻緣籤名單');
    if (!sh.getLastRow()) { sh.appendRow(HEAD); sh.setFrozenRows(1); }
    const hit = sh.getRange(1, 10, sh.getLastRow(), 1).createTextFinder(String(d.code)).matchEntireCell(true).findNext();
    if (d.action === 'find') {   // 找回小禮：末三碼對了才回小禮名稱和時間，不回個資
      if (!hit) return out({ ok: false });
      const v = sh.getRange(hit.getRow(), 1, 1, COLS.length).getDisplayValues()[0];
      return out(v[2].slice(-3) === String(d.last3) ? { ok: true, gift: v[8], time: v[0] } : { ok: false });
    }
    if (d.action !== 'add') return out({ ok: false });
    if (hit) return out({ ok: true });   // 補送時不重複登記
    const r = sh.getRange(sh.getLastRow() + 1, 1, 1, COLS.length);
    r.setNumberFormat('@').setValues([COLS.map((k) => { const v = String(d[k] == null ? '' : d[k]); return /^[=+\-@]/.test(v) ? "'" + v : v; })]);
    SpreadsheetApp.flush();
    try {
      MailApp.sendEmail(NOTIFY, '月老姻緣籤新名單：' + d.name + '（' + d.area + '）', HEAD.map((h, i) => h + '：' + d[COLS[i]]).join('\n'));
    } catch (err) { console.warn('通知信沒寄出，名單已登記'); }
    return out({ ok: true });
  } catch (err) {
    return out({ ok: false });
  } finally { lock.releaseLock(); }
}
