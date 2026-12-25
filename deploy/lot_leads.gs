/** 月老姻緣籤名單：寫進試算表＋寄信通知。
 *  部署成網頁應用程式（執行身分：我；存取權：所有人），再把部署網址設成 Render 的 LOT_WEBHOOK_URL。
 *  SHEET_ID 填試算表編號。網址只給網站伺服器用，不要公開。 */
const SHEET_ID = '請填試算表編號';
const HEAD = ["領取時間", "姓名", "生理性別", "感情狀況", "出生年次", "現居地點", "手機", "LINE ID", "信箱", "身高", "體重", "職業", "最高學歷", "年收入", "重大傷病或身障證明", "生活習慣", "單身時間", "單身原因", "擇偶條件", "交友管道經驗", "投入意願", "曾在官網註冊", "得知管道", "抽到的籤", "小禮", "兌換碼"];
const NOTIFY = 'dating1314520@gmail.com';

function doPost(e) {
  const out = (o) => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  const lock = LockService.getScriptLock();
  try {
    const d = JSON.parse(e.postData.contents);
    const row = d.row || {};
    const code = String(d.action === 'add' ? row['兌換碼'] : d.code);
    if (!/^LOT[A-Z0-9]{8}$/.test(code)) return out({ ok: false });
    lock.waitLock(15000);
    const ss = SpreadsheetApp.openById(SHEET_ID);
    const sh = ss.getSheetByName('月老姻緣籤名單') || ss.getSheets()[0].setName('月老姻緣籤名單');
    if (!sh.getLastRow()) {
      if (sh.getMaxColumns() < HEAD.length) sh.insertColumnsAfter(sh.getMaxColumns(), HEAD.length - sh.getMaxColumns());
      sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold').setBackground('#f6d5cd');
      sh.setFrozenRows(1); sh.setFrozenColumns(2);
    }
    const hit = sh.getRange(1, HEAD.length, sh.getLastRow(), 1).createTextFinder(code).matchEntireCell(true).findNext();
    if (d.action === 'find') {   // 找回小禮：末三碼對了才回小禮名稱和時間，不回個資
      if (!hit) return out({ ok: false });
      const v = sh.getRange(hit.getRow(), 1, 1, HEAD.length).getDisplayValues()[0];
      const g = (k) => v[HEAD.indexOf(k)];
      return out(g('手機').slice(-3) === String(d.last3) ? { ok: true, gift: g('小禮'), time: g('領取時間') } : { ok: false });
    }
    if (d.action !== 'add') return out({ ok: false });
    if (hit) return out({ ok: true });   // 補送時不重複登記
    const vals = HEAD.map((k) => { const v = String(row[k] == null ? '' : row[k]).slice(0, 600); return /^[=+\-@]/.test(v) ? "'" + v : v; });
    sh.getRange(sh.getLastRow() + 1, 1, 1, HEAD.length).setNumberFormat('@').setValues([vals]);
    SpreadsheetApp.flush();
    try {   // 信裡只放聯絡需要的，其餘看試算表
      const show = ['姓名', '生理性別', '出生年次', '現居地點', '手機', 'LINE ID', '抽到的籤', '小禮', '兌換碼'];
      MailApp.sendEmail(NOTIFY, '月老姻緣籤新名單：' + row['姓名'] + '（' + row['現居地點'] + '）',
        show.map((k) => k + '：' + row[k]).join('\n') + '\n\n完整資料：https://docs.google.com/spreadsheets/d/' + SHEET_ID);
    } catch (err) { console.warn('通知信沒寄出，名單已登記'); }
    return out({ ok: true });
  } catch (err) {
    return out({ ok: false });
  } finally { lock.releaseLock(); }
}
