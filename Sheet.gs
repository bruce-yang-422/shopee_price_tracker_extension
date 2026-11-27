// GAS 0.1.33 — Show how many vouchers lack a fixed discount amount.
const TRACKING_SHEET_ID = '1Me565hqBE_0Bm8ktNCiWkmRzd7gHV-IAx8sht4gM8Yo';
// Logical record indices in the order shown on the sheet.
const TRACKING_ORDER = [0, 1, 8, 2, 6, 3, 7, 4, 9, 5, 10, 11, 12, 13];
const TRACKING_HEADERS = [
  'capturedAt｜採集時間', 'shop_id｜店家 ID', 'shop.name｜店家名稱',
  'item_id｜商品 ID', 'item.name｜商品名稱', 'model_id｜規格 ID', 'models[].name｜規格名稱',
  'models[].price｜現售價 TWD', 'models[].price_before_discount｜原價 TWD',
  'previous.price｜上次售價 TWD', 'models[].has_stock｜庫存狀態',
  'wholesale_tier_list｜多件優惠（商品層級）', 'min_count / max_count / price｜多件優惠級距',
  'shop_vouchers[].min_spend / discount_value｜賣場優惠券（門檻／折抵）'
];
const TRACKING_KEYS = TRACKING_HEADERS.map(label => label.split('｜')[0]);
const TRACKING_TITLES = TRACKING_HEADERS.map(label => label.split('｜')[1]);
const TRACKING_DATA_ROW = 3;
const TRACKING_TIMESTAMP_FORMAT = 'yyyy/mm/dd hh:mm:ss';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('競品追蹤')
    .addItem('初始化／取得金鑰', 'setupTracking')
    .addItem('套用雙列標題', 'applyTrackingHistoryHeaders')
    .addItem('清除測試價格歷程', 'resetTrackingHistory')
    .addToUi();
}

function trackingSheet_(ss, name, header) {
  const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sheet.getLastRow() === 0) sheet.appendRow(header);
  return sheet;
}

function setupTracking() {
  const ss = SpreadsheetApp.getActive();
  if (!ss || ss.getId() !== TRACKING_SHEET_ID)
    throw new Error('請從指定的競品追蹤試算表開啟 Apps Script 並執行初始化');
  const properties = PropertiesService.getScriptProperties();
  const key = properties.getProperty('TRACKING_KEY') || (Utilities.getUuid() + Utilities.getUuid());
  properties.setProperties({TRACKING_KEY: key, TRACKING_SHEET: ss.getId()});
  trackingSheet_(ss, '競品追蹤網址清單', ['商品網址', '商品名稱']);
  applyTrackingHistoryHeaders();
  SpreadsheetApp.getUi().alert('將此金鑰貼進擴充功能設定：\n' + key);
}

function trackingLabel_(value) {
  if (typeof value !== 'string') return '';
  const label = value.trim().slice(0, 500);
  return label.startsWith('=') ? "'" + label : label;
}

function trackingClassification_(ss, body, tracked) {
  const termsSheet = trackingSheet_(ss, '追蹤分類字典', ['ID', '類型', '名稱', '上層分類 ID']);
  const assignmentsSheet = trackingSheet_(ss, '商品分類對應', ['店家 ID', '商品 ID', '分類 ID', '品牌 ID', '標籤 ID（JSON）', '註解']);
  const noteHeader = assignmentsSheet.getRange('F1');
  if (noteHeader.getValue() === '' && (assignmentsSheet.getLastRow() < 2 ||
      assignmentsSheet.getRange(2, 6, assignmentsSheet.getLastRow() - 1, 1).isBlank())) noteHeader.setValue('註解');
  if (noteHeader.getValue() !== '註解') return {ok: false, error: '商品分類對應 F 欄需保留給註解'};
  const terms = termsSheet.getDataRange().getValues().slice(1).filter(row => row[0])
    .map(([id, kind, name, parent]) => ({id: String(id), kind, name, parent: String(parent || '')}));
  const byId = new Map(terms.map(term => [term.id, term]));
  if (body.action === 'classification') {
    const assignments = assignmentsSheet.getDataRange().getValues().slice(1).filter(row => row[0] && row[1])
      .map(([shop, item, category, brand, tags, note]) => {
        let parsed;
        try { parsed = JSON.parse(tags || '[]'); } catch { parsed = []; }
        return {shop: String(shop), item: String(item), category: String(category || ''),
          brand: String(brand || ''), tags: Array.isArray(parsed) ? parsed : [], note: String(note ?? '')};
      });
    return {ok: true, terms, assignments};
  }
  if (body.action === 'createTerm') {
    const kind = body.kind;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const parent = body.parent || '';
    if (!['category', 'brand', 'tag'].includes(kind) || !name || name.length > 60)
      return {ok: false, error: '請輸入 1 至 60 字的名稱'};
    if (parent && (kind !== 'category' || byId.get(parent)?.kind !== 'category'))
      return {ok: false, error: '上層分類無效'};
    let cursor = parent;
    for (let level = 1; cursor; level++) {
      if (level >= 3) return {ok: false, error: '分類最多三層'};
      cursor = byId.get(cursor)?.parent;
    }
    if (terms.some(term => term.kind === kind && term.parent === parent && term.name.toLowerCase() === name.toLowerCase()))
      return {ok: false, error: '同層已有相同名稱'};
    const term = {id: Utilities.getUuid(), kind, name, parent};
    termsSheet.appendRow([term.id, kind, trackingLabel_(name), parent]);
    return {ok: true, term};
  }
  if (!tracked) return {ok: false, error: '請先加入追蹤清單'};
  const category = body.category || '';
  const brand = body.brand || '';
  const tags = Array.isArray(body.tags) ? [...new Set(body.tags)] : [];
  const note = typeof body.note === 'string' ? body.note.replace(/[\r\n]+/g, ' ').trim().slice(0, 120) : null;
  if ((category && byId.get(category)?.kind !== 'category') ||
      (brand && byId.get(brand)?.kind !== 'brand') ||
      tags.length > 30 || tags.some(id => byId.get(id)?.kind !== 'tag'))
    return {ok: false, error: '分類、品牌或標籤已變更，請重新整理'};
  const rows = assignmentsSheet.getDataRange().getValues();
  const index = rows.findIndex((row, i) => i > 0 && String(row[0]) === body.shop && String(row[1]) === body.item);
  const row = index > 0 ? index + 1 : assignmentsSheet.getLastRow() + 1;
  const savedNote = note ?? String(rows[index]?.[5] ?? '');
  assignmentsSheet.getRange(row, 1, 1, 2).setNumberFormat('@');
  assignmentsSheet.getRange(row, 1, 1, 6).setValues([[body.shop, body.item, category, brand, JSON.stringify(tags), trackingLabel_(savedNote)]]);
  return {ok: true, assignment: {shop: body.shop, item: body.item, category, brand, tags, note: savedNote}};
}

function trackingProductIds_(url) {
  const match = String(url).trim().match(/^https:\/\/shopee\.tw\/(?:product\/(\d+)\/(\d+)|[^/?#]+-i\.(\d+)\.(\d+))\/?(?:[?#].*)?$/);
  return match ? [match[1] || match[3], match[2] || match[4]] : null;
}

function trackingNames_(ss, listRows) {
  const names = Object.create(null);
  const shops = Object.create(null);
  const products = new Set();
  const shopIds = new Set();
  for (const [url, name] of listRows.slice(1)) {
    const ids = trackingProductIds_(url);
    if (!ids) continue;
    const key = ids.join(':');
    products.add(key);
    shopIds.add(ids[0]);
    if (listRows[0][1] === '商品名稱' && name) names[key] = name;
  }
  const directory = ss.getSheetByName('店家名稱');
  if (directory) {
    for (const [shop, name, alias] of directory.getDataRange().getDisplayValues().slice(1)) {
      if (shopIds.has(shop)) shops[shop] = {name, alias};
    }
  }
  const missingProducts = new Set([...products].filter(key => !names[key]));
  const missingShops = new Set([...shopIds].filter(shop => !shops[shop]?.name));
  if (!missingProducts.size && !missingShops.size) return {names, shops};
  const history = ss.getSheetByName('規格價格歷程');
  if (!history || history.getLastRow() < 2) return {names, shops};
  const header = history.getRange(1, 1, 1, 9).getDisplayValues()[0];
  const doubleHeader = header[3] === TRACKING_KEYS[3];
  const reordered = doubleHeader || header[3] === TRACKING_HEADERS[3];
  if (!reordered && header[2] !== 'itemid') return {names, shops};
  const first = doubleHeader ? TRACKING_DATA_ROW : 2;
  for (let end = history.getLastRow(); end >= first && (missingProducts.size || missingShops.size);) {
    const start = Math.max(first, end - 499);
    const rows = history.getRange(start, 1, end - start + 1, 9).getDisplayValues();
    for (const row of rows.reverse()) {
      const shop = row[1];
      const key = shop + ':' + row[reordered ? 3 : 2];
      const name = row[reordered ? 4 : 6];
      const shopName = row[reordered ? 2 : 8];
      if (name && missingProducts.delete(key)) names[key] = name;
      if (shopName && missingShops.delete(shop)) shops[shop] = {name: shopName, alias: shops[shop]?.alias || ''};
    }
    end = start - 1;
  }
  return {names, shops};
}

function writeTrackingHistoryHeaders_(sheet) {
  sheet.getRange(1, 1, 2, TRACKING_HEADERS.length).setValues([TRACKING_KEYS, TRACKING_TITLES]);
  sheet.setFrozenRows(2);
  sheet.hideRows(1);
}

function prepareTrackingHistoryHeaders_(sheet) {
  const width = TRACKING_HEADERS.length;
  if (sheet.getMaxColumns() < width) sheet.insertColumnsAfter(sheet.getMaxColumns(), width - sheet.getMaxColumns());
  const first = sheet.getRange(1, 1, 1, width).getValues()[0];
  if (TRACKING_KEYS.every((label, i) => first[i] === label)) return true;
  const oldHeader = labels => !first[width - 1] && labels.slice(0, -1).every((label, i) => first[i] === label);
  if (oldHeader(TRACKING_KEYS) || oldHeader(TRACKING_HEADERS)) {
    if (!sheet.getRange(1, width, Math.max(2, sheet.getLastRow()), 1).isBlank())
      throw Error('規格價格歷程 N 欄已有資料，請先挪出賣場優惠券欄');
    if (oldHeader(TRACKING_KEYS)) {
      sheet.getRange(1, width, 2, 1).setValues([[TRACKING_KEYS[width - 1]], [TRACKING_TITLES[width - 1]]]);
      return true;
    }
  } else if (!TRACKING_HEADERS.every((label, i) => first[i] === label)) return false;
  sheet.insertRowsAfter(1, 1);
  writeTrackingHistoryHeaders_(sheet);
  return true;
}

function trackingVoucherLabel_(vouchers) {
  if (!Array.isArray(vouchers)) return null;
  if (!vouchers.length) return '無';
  const offers = vouchers.slice(0, 100).flatMap(voucher => {
    const min = voucher?.min_spend;
    const discount = voucher?.discount_value;
    if (!Number.isSafeInteger(discount) || discount <= 0) return [];
    return [{min: Number.isSafeInteger(min) && min >= 0 ? min : null, discount}];
  }).sort((a, b) => (a.min ?? Infinity) - (b.min ?? Infinity) || a.discount - b.discount);
  const unavailable = vouchers.length - offers.length;
  if (!offers.length) return '有 ' + unavailable + ' 張券未取得定額折抵金額';
  const labels = offers.map(({min, discount}) =>
    (min === null ? '門檻未回傳' : '滿 NT$' + min / 100000) + ' 折 NT$' + discount / 100000);
  if (unavailable) labels.push('另有 ' + unavailable + ' 張券未取得定額折抵金額');
  return labels.join('；');
}

function applyTrackingHistoryHeaders() {
  const ss = SpreadsheetApp.getActive();
  if (!ss || ss.getId() !== TRACKING_SHEET_ID) throw Error('請開啟指定的競品追蹤試算表');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = trackingSheet_(ss, '規格價格歷程', TRACKING_HEADERS);
    if (!prepareTrackingHistoryHeaders_(sheet)) throw Error('目前欄位與預期不符，請先核對規格價格歷程');
    sheet.setFrozenRows(2);
    sheet.hideRows(1);
    const historyRows = sheet.getLastRow() - TRACKING_DATA_ROW + 1;
    if (historyRows > 0) sheet.getRange(TRACKING_DATA_ROW, 1, historyRows, 1).setNumberFormat(TRACKING_TIMESTAMP_FORMAT);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function saveTrackingShop_(ss, shop, value, column) {
  const directory = trackingSheet_(ss, '店家名稱', ['店家 ID', '最新採集店名', '自訂簡稱']);
  const rows = directory.getDataRange().getDisplayValues();
  const index = rows.findIndex((row, i) => i > 0 && row[0] === shop);
  if (index > 0 && rows[index][column - 1] === value) return;
  const row = index > 0 ? index + 1 : directory.getLastRow() + 1;
  if (index < 0) directory.getRange(row, 1).setNumberFormat('@').setValue(shop);
  directory.getRange(row, column).setValue(trackingLabel_(value));
}

function trackingWholesale_(tiers) {
  if (!Array.isArray(tiers)) return null;
  const detail = tiers.slice(0, 100).filter(t => Number.isSafeInteger(t?.price) && t.price > 0)
    .map(t => {
      const range = Number.isSafeInteger(t.min) && t.min > 0
        ? (Number.isSafeInteger(t.max) && t.max >= t.min ? t.min + '–' + t.max + ' 件' : t.min + ' 件起')
        : '門檻未回傳';
      return range + '，每件 NT$' + t.price / 100000;
    });
  return [tiers.length ? '有' : '無', detail.join('；')];
}

function resetTrackingHistory() {
  const ss = SpreadsheetApp.getActive();
  if (!ss || ss.getId() !== TRACKING_SHEET_ID) throw Error('請開啟指定的競品追蹤試算表');
  const ui = SpreadsheetApp.getUi();
  if (ui.alert('清除測試價格歷程', '將清除「規格價格歷程」A 到 N 欄的舊紀錄並套用新版欄名。確定執行？',
      ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = trackingSheet_(ss, '規格價格歷程', TRACKING_HEADERS);
    const count = sheet.getLastRow();
    if (count > 0) sheet.getRange(1, 1, count, TRACKING_HEADERS.length).clearContent();
    writeTrackingHistoryHeaders_(sheet);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  const reply = object => ContentService.createTextOutput(JSON.stringify(object)).setMimeType(ContentService.MimeType.JSON);
  const lock = LockService.getScriptLock();
  try {
    const p = PropertiesService.getScriptProperties();
    const body = JSON.parse(e.postData.contents);
    const key = p.getProperty('TRACKING_KEY');
    if (!key || body.key !== key) return reply({ok: false, error: '追蹤金鑰不符'});
    lock.waitLock(10000);
    try {
      if (p.getProperty('TRACKING_SHEET') !== TRACKING_SHEET_ID)
        return reply({ok: false, error: '請先在指定試算表執行初始化'});
      const ss = SpreadsheetApp.openById(TRACKING_SHEET_ID);
      const list = ss.getSheetByName('競品追蹤網址清單');
      const listRows = list.getRange(1, 1, list.getLastRow(), 2).getDisplayValues();
      const urls = listRows.slice(1).map(row => row[0]).filter(Boolean);
      if (body.action === 'list') return reply({ok: true, items: urls,
        ...(body.includeNames === true ? trackingNames_(ss, listRows) : {}),
        ...(body.includeClassification === true ? {classification: trackingClassification_(ss, {action: 'classification'}, false)} : {})});
      if (body.action === 'shopAlias') {
        if (typeof body.shop !== 'string' || !/^\d{1,24}$/.test(body.shop) ||
            !urls.some(url => trackingProductIds_(url)?.[0] === body.shop))
          return reply({ok: false, error: '這個店家目前沒有追蹤商品'});
        if (typeof body.alias !== 'string' || body.alias.trim().length > 60)
          return reply({ok: false, error: '店家簡稱最多 60 字'});
        const alias = body.alias.replace(/[\r\n]+/g, ' ').trim();
        saveTrackingShop_(ss, body.shop, alias, 3);
        return reply({ok: true, shop: body.shop, ...trackingNames_(ss, listRows).shops[body.shop]});
      }
      if (['classification', 'createTerm'].includes(body.action))
        return reply(trackingClassification_(ss, body, false));
      const validId = id => typeof id === 'string' && /^\d{1,24}$/.test(id);
      if (!['track', 'sample', 'status', 'assignClassification'].includes(body.action) || !validId(body.shop) || !validId(body.item))
        return reply({ok: false, error: '商品或操作格式錯誤'});
      const url = 'https://shopee.tw/product/' + body.shop + '/' + body.item;
      const trackedRow = listRows.findIndex(([candidate], index) => {
        const ids = index > 0 && trackingProductIds_(candidate);
        return ids && ids[0] === body.shop && ids[1] === body.item;
      });
      const tracked = trackedRow > 0;
      if (body.action === 'status') return reply({ok: true, tracked});
      if (body.action === 'assignClassification') return reply(trackingClassification_(ss, body, tracked));
      if (!tracked && body.action === 'sample') return reply({ok: false, error: '商品已不在追蹤清單', tracked: false});
      const prices = ss.getSheetByName('規格價格歷程');
      if (!prepareTrackingHistoryHeaders_(prices))
        return reply({ok: false, error: '請在試算表執行「競品追蹤 → 清除測試價格歷程」以套用新版欄位'});
      if (!tracked) list.appendRow([url]);
      const incoming = new Map();
      for (const r of (Array.isArray(body.rows) ? body.rows.slice(0, 500) : [])) {
        if (validId(r?.id) && ((Number.isFinite(r.price) && r.price > 0) ||
          (r.price === null && typeof r.hasStock === 'boolean'))) incoming.set(r.id, r);
      }
      const name = trackingLabel_(body.name);
      if (name) {
        if (!listRows[0][1] && listRows.slice(1).every(row => !row[1])) list.getRange('B1').setValue('商品名稱');
        if (list.getRange('B1').getValue() === '商品名稱')
          list.getRange(tracked ? trackedRow + 1 : list.getLastRow(), 2).setValue(name);
      }
      const shopName = trackingLabel_(body.shopName);
      if (shopName) saveTrackingShop_(ss, body.shop, body.shopName.trim().slice(0, 500), 2);
      const previous = new Map();
      const history = prices.getLastRow() >= TRACKING_DATA_ROW
        ? prices.getRange(TRACKING_DATA_ROW, 1, prices.getLastRow() - TRACKING_DATA_ROW + 1, TRACKING_HEADERS.length).getValues() : [];
      for (const [index, cells] of history.entries()) {
        const row = [];
        TRACKING_ORDER.forEach((logical, column) => { row[logical] = cells[column]; });
        if (String(row[1]) !== body.shop || String(row[2]) !== body.item) continue;
        if (!row[8] && shopName) prices.getRange(index + TRACKING_DATA_ROW, 3).setValue(shopName);
        const model = String(row[3]);
        const last = previous.get(model);
        previous.set(model, {row, price: typeof row[4] === 'number' ? row[4] : last?.price});
        const sample = incoming.get(model);
        if (!sample) continue;
        const spec = trackingLabel_(sample.name);
        if (!row[6] && name) prices.getRange(index + TRACKING_DATA_ROW, 5).setValue(name);
        if (!row[7] && spec) prices.getRange(index + TRACKING_DATA_ROW, 7).setValue(spec);
      }
      const changes = [];
      const wholesale = trackingWholesale_(body.wholesale);
      const voucherLabel = trackingVoucherLabel_(body.shop_vouchers);
      for (const [model, sample] of incoming) {
        const prior = previous.get(model);
        const old = prior?.row || [];
        const price = sample.price ?? '';
        const original = Number.isFinite(sample.originalPrice) && sample.originalPrice > sample.price ? sample.originalPrice : '';
        const stock = typeof sample.hasStock === 'boolean' ? (sample.hasStock ? '有貨' : '缺貨') : (old[10] ?? '');
        const [offer, tiers] = wholesale ?? [old[11] ?? '', old[12] ?? ''];
        const details = [price === '' || sample.originalPrice === undefined ? (old[9] ?? '') : original,
          stock, offer, tiers, voucherLabel ?? old[13] ?? ''];
        if (!prior || (price !== '' && price !== prior.price) || details.some((value, i) => value !== (old[9 + i] ?? '')))
          changes.push([new Date(), body.shop, body.item, model, price, prior?.price ?? '', name, trackingLabel_(sample.name), shopName, ...details]);
      }
      if (changes.length) {
        const start = prices.getLastRow() + 1;
        prices.getRange(start, 1, changes.length, 1).setNumberFormat(TRACKING_TIMESTAMP_FORMAT);
        for (const column of [2, 4, 6]) prices.getRange(start, column, changes.length, 1).setNumberFormat('@');
        prices.getRange(start, 1, changes.length, TRACKING_HEADERS.length).setValues(changes.map(row => TRACKING_ORDER.map(index => row[index])));
      }
      SpreadsheetApp.flush();
      return reply({ok: true, tracked: true, newlyTracked: !tracked, changes: changes.length});
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    console.error(error.message);
    return reply({ok: false, error: '試算表讀寫失敗，請檢查初始化和 Apps Script 執行紀錄'});
  }
}
