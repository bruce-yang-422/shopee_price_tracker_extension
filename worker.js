// ============================================================================
// 背景 Service Worker：負責與 Google Apps Script 溝通、管理本機快取、
// 處理商品頁追蹤與同步，以及執行每日與手動批次巡檢排程。
// ============================================================================

// Chrome Alarms 排程名稱
const DAILY = 'competitor-daily'; // 每日自動巡檢鬧鐘
const STEP = 'competitor-step';   // 單筆商品巡檢與批次休息的步進鬧鐘

// 巡檢節流與批次控制參數（目標：300 件約 7.2 小時完成，穩妥控制在 8 小時內）
const MAX = 300;                  // 單輪巡檢最多處理的商品數
const BATCH = 30;                 // 每批處理的商品數，滿批後進入休息
const PAGE_TIMEOUT = 30000;       // 單頁等待規格價格回傳的逾時時間（30 秒）
const DELAY = 65000;              // 單筆商品基準間隔（65 秒）
const DELAY_JITTER = 20000;       // 單筆間隔隨機抖動範圍（±20 秒，實際約 45~85 秒）
const BATCH_BREAK = 13 * 60000;   // 批次間基準休息時間（13 分鐘）
const BREAK_JITTER = 3 * 60000;   // 批次休息隨機抖動範圍（±3 分鐘，實際約 10~16 分鐘）

// chrome.storage.local 儲存鍵名
const CHECKPOINT = 'inspectionCheckpoint'; // 巡檢斷點進度（中斷後可從原進度續檢）
const TRACK_CACHE = 'trackingStatusCache'; // 最近 500 件商品的追蹤狀態快取（LRU）
const LOCAL_TRACKING = 'localTracking';    // 本機優先儲存的追蹤紀錄（避免報表失敗時遺失）

// 在 base ± range 區間內產生隨機毫秒數，用來模擬人工瀏覽節奏、降低觸發風控機率
function jitter(base, range) {
  return base + Math.floor((Math.random() * 2 - 1) * range);
}

// 將商品先寫入本機追蹤紀錄（已存在則沿用原紀錄，不覆寫首次加入時間）
async function addLocalTracking(product) {
  const id = product.shop + ':' + product.item;
  const stored = await chrome.storage.local.get(LOCAL_TRACKING);
  const records = stored[LOCAL_TRACKING] || {};
  if (records[id]) return records[id];
  const record = {
    url: 'https://shopee.tw/product/' + product.shop + '/' + product.item,
    addedAt: new Date().toISOString()
  };
  records[id] = record;
  await chrome.storage.local.set({[LOCAL_TRACKING]: records});
  return record;
}

// 更新商品的追蹤狀態快取；先刪後寫以維持最新使用順序，並只保留最近 500 筆
async function rememberTracking(product, tracked) {
  const id = product.shop + ':' + product.item;
  const {trackingStatusCache = {}} = await chrome.storage.local.get(TRACK_CACHE);
  delete trackingStatusCache[id];
  trackingStatusCache[id] = {tracked, checkedAt: new Date().toISOString()};
  await chrome.storage.local.set({
    [TRACK_CACHE]: Object.fromEntries(Object.entries(trackingStatusCache).slice(-500))
  });
}

// 序列化佇列：確保會讀寫試算表或變更巡檢狀態的操作依序執行，避免競態條件
let chain = Promise.resolve();
function serial(fn) {
  const result = chain.then(fn);
  // 單次任務失敗不影響後續排隊的任務繼續執行
  chain = result.catch(() => {});
  return result;
}

// 從蝦皮商品網址解析出店家 ID (shop) 與商品 ID (item)
// 支援兩種常見格式：/product/{shop}/{item} 與 /{名稱}-i.{shop}.{item}
function ids(url) {
  try {
    const u = new URL(url);
    if (u.origin !== 'https://shopee.tw') return null;
    const m = u.pathname.match(/^\/product\/(\d+)\/(\d+)\/?$/)
      || u.pathname.match(/-i\.(\d+)\.(\d+)\/?$/);
    return m ? {shop: m[1], item: m[2]} : null;
  } catch {
    return null;
  }
}

// 驗證 Apps Script 網頁應用程式部署網址格式（必須以 /exec 結尾）
const endpoint = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;

// 從內容腳本訊息中驗證來源並解析商品 ID（只接受蝦皮主頁框 frameId === 0）
function productFromMessage(message, sender) {
  if (sender.frameId !== 0 || !sender.url?.startsWith('https://shopee.tw/')) return null;
  // Chrome 在 SPA 同文件換頁時 sender.url 可能停留在舊網址，因此改以頁面端回報的 productUrl 解析
  return ids(message.productUrl);
}

// 呼叫 Google Apps Script 後端 API（自動附加金鑰並設定 20 秒逾時）
async function api(payload) {
  const {url, key} = await chrome.storage.local.get(['url', 'key']);
  if (!endpoint.test(url || '') || !key) throw Error('請先儲存 Apps Script 網址與金鑰');
  const response = await fetch(url, {method: 'POST', body: JSON.stringify({...payload, key}), signal: AbortSignal.timeout(20000)});
  const result = await response.json();
  if (!result.ok) throw Error(result.error || '試算表請求失敗');
  return result;
}

// 結束目前進行中的巡檢工作：清除步進鬧鐘、關閉背景分頁、移除執行中狀態並寫入結果報告
async function finish(run, report) {
  await chrome.alarms.clear(STEP);
  if (run?.tab != null) await chrome.tabs.remove(run.tab).catch(() => {});
  await chrome.storage.session.remove('run');
  await chrome.storage.local.set({report, reportAt: Date.now()});
}

// 整輪巡檢正常完成時呼叫：推進下一輪起始游標、清除斷點，並紀錄成功／跳過統計
async function completeInspection(run) {
  await chrome.storage.local.set({cursor: run.nextCursor ?? 0});
  await chrome.storage.local.remove(CHECKPOINT);
  await finish(run, '巡檢完成：成功 ' + (run.succeeded ?? run.index) + ' 件，跳過 ' + (run.skipped ?? 0) + ' 件');
}

// 將目前巡檢進度持久化到 chrome.storage.local，以便中斷或瀏覽器重啟後能「繼續巡檢」
function saveInspectionProgress(run) {
  return chrome.storage.local.set({[CHECKPOINT]: {
    items: run.items, index: run.index, nextCursor: run.nextCursor, nextAt: run.nextAt,
    succeeded: run.succeeded, skipped: run.skipped
  }});
}

// 開關每日自動巡檢排程（每 1440 分鐘＝24 小時觸發一次）
async function setDailyInspection(enabled) {
  if (enabled && !await chrome.alarms.get(DAILY)) await chrome.alarms.create(DAILY, {periodInMinutes: 1440});
  if (!enabled) await chrome.alarms.clear(DAILY);
  await chrome.storage.local.set({enabled});
}

// 推進至巡檢清單的下一件商品：關閉已處理的分頁、更新統計、計算下次開頁／休息時間並排程
async function advanceInspection(run, skipped = false) {
  if (run.tab != null) {
    await chrome.tabs.remove(run.tab).catch(() => {});
    run.tab = null;
  }
  run.succeeded = (run.succeeded ?? run.index) + (skipped ? 0 : 1);
  run.skipped = (run.skipped ?? 0) + (skipped ? 1 : 0);
  run.index++;
  const nextDelay = jitter(DELAY, DELAY_JITTER);
  const nextBreak = jitter(BATCH_BREAK, BREAK_JITTER);
  // 每滿 BATCH (30) 件休息數分鐘；其餘則以開頁時間加上隨機間隔（至少距離現在 3 秒）
  run.nextAt = run.index % BATCH === 0
    ? Date.now() + nextBreak
    : Math.max(Date.now() + 3000, (run.opened || Date.now()) + nextDelay);
  await saveInspectionProgress(run);
  if (run.index >= run.items.length) {
    await completeInspection(run);
    return;
  }
  await chrome.storage.session.set({run});
  await chrome.alarms.create(STEP, {when: run.nextAt});
}

// 執行巡檢狀態機的單一步驟（由 start 啟動或 STEP 鬧鐘觸發）
async function step() {
  const {run} = await chrome.storage.session.get('run');
  if (!run) return;
  // 若鬧鐘觸發時仍有未關閉的巡檢分頁，代表該商品頁逾時仍未回傳有效規格價格，停止本輪並保留斷點
  if (run.tab != null) {
    await finish(run, '巡檢已停止：頁面未回傳可辨識的規格價格，請檢查登入、驗證或頁面格式。');
    return;
  }
  // 續檢時若清單內有商品已被使用者從共用報表移除，直接跳過並累計 skipped
  const removed = new Set(run.removed || []);
  const startIndex = run.index;
  run.succeeded ??= run.index;
  run.skipped ??= 0;
  while (run.index < run.items.length) {
    const item = run.items[run.index];
    if (!removed.has(item.shop + ':' + item.item)) break;
    run.index++;
    run.skipped++;
  }
  if (startIndex !== run.index) {
    await saveInspectionProgress(run);
    await chrome.storage.session.set({run});
  }
  const current = run.items[run.index];
  if (!current) {
    await completeInspection(run);
    return;
  }
  // 尚未到達下一次允許開頁的時間（例如批次休息中），重新預約鬧鐘等待
  if (run.nextAt > Date.now()) {
    await chrome.alarms.create(STEP, {when: run.nextAt});
    return;
  }
  // 在背景開啟下一件商品頁，並設定逾時鬧鐘等待內容腳本回傳 sample
  const tab = await chrome.tabs.create({url: 'https://shopee.tw/product/' + current.shop + '/' + current.item, active: false});
  run.tab = tab.id;
  run.opened = Date.now();
  await chrome.storage.session.set({run});
  await chrome.alarms.create(STEP, {when: run.opened + PAGE_TIMEOUT});
}

// 啟動新一輪巡檢，或從既有的斷點 (CHECKPOINT) 繼續未完成的巡檢
async function start() {
  if ((await chrome.storage.session.get('run')).run) throw Error('巡檢正在執行');
  const saved = await chrome.storage.local.get([CHECKPOINT, 'cursor']);
  const checkpoint = saved[CHECKPOINT];
  // 先向共用報表抓取最新追蹤清單並以 shop:item 去重
  const {items} = await api({action: 'list'});
  const all = [...new Map(items.map(ids).filter(Boolean).map(p => [p.shop + ':' + p.item, p])).values()];
  if (checkpoint) {
    // 斷點續檢：比對最新清單，標記已從報表移除的商品以便在 step() 中略過
    const activeSet = new Set(all.map(p => p.shop + ':' + p.item));
    const resumedRun = {
      ...checkpoint,
      tab: null,
      succeeded: checkpoint.succeeded ?? checkpoint.index,
      skipped: checkpoint.skipped ?? 0,
      removed: checkpoint.items.slice(checkpoint.index).map(p => p.shop + ':' + p.item)
        .filter(key => !activeSet.has(key))
    };
    await saveInspectionProgress(resumedRun);
    await chrome.storage.session.set({run: resumedRun});
    await step();
    return;
  }
  // 新一輪巡檢：從上次紀錄的 cursor 輪轉切出最多 MAX (300) 件商品
  const offset = (saved.cursor || 0) % (all.length || 1);
  const products = all.slice(offset).concat(all.slice(0, offset)).slice(0, MAX);
  if (!products.length) {
    await finish(null, '共用清單沒有可巡檢的商品');
    return;
  }
  const run = {items: products, index: 0, succeeded: 0, skipped: 0, tab: null, nextAt: 0,
    nextCursor: (offset + products.length) % all.length};
  await chrome.storage.local.set({[CHECKPOINT]: run});
  await chrome.storage.session.set({run});
  await step();
}

// 統一處理所有需序列化執行的擴充功能訊息（區分「設定頁操作」與「蝦皮商品頁回報」）
async function handle(message, sender) {
  // ---- 1. 選項／管理後台頁面 (options.html) 專用指令 ----
  if (['configure', 'run', 'setDailyInspection', 'listTracked', 'classification', 'createTerm', 'assignClassification', 'shopAlias'].includes(message.type)) {
    // 權限檢查：禁止非 options.html 的頁面呼叫管理指令
    if (sender.url !== chrome.runtime.getURL('options.html')) throw Error('請從擴充功能設定操作');
    if (message.type === 'classification') return api({action: 'classification'});
    if (message.type === 'shopAlias') return api({action: 'shopAlias', shop: message.shop, alias: message.alias});
    if (message.type === 'createTerm') return api({action: 'createTerm', kind: message.kind, name: message.name, parent: message.parent});
    if (message.type === 'assignClassification') return api({action: 'assignClassification', shop: message.shop,
      item: message.item, category: message.category, brand: message.brand, tags: message.tags, note: message.note});
    if (message.type === 'listTracked') {
      // 一次取回網址清單、商品名稱、店家名稱／簡稱與分類對應，並整理成去重陣列
      const {items, names, shops, classification} = await api({
        action: 'list', includeNames: true, includeClassification: true
      });
      const products = new Map();
      for (const url of items) {
        const product = ids(url);
        if (product) products.set(product.shop + ':' + product.item, {
          ...product, name: names?.[product.shop + ':' + product.item] || '',
          url: 'https://shopee.tw/product/' + product.shop + '/' + product.item
        });
      }
      return {items: [...products.values()], shops, classification};
    }
    if (message.type === 'run') return start();
    if (message.type === 'setDailyInspection') {
      const {url, key} = await chrome.storage.local.get(['url', 'key']);
      if (!endpoint.test(url || '') || !key) throw Error('請先儲存報表設定');
      await setDailyInspection(message.enabled === true);
      return;
    }
    // configure：儲存 Apps Script 網址與金鑰；若更換報表則清除舊快取、斷點與游標
    if (!endpoint.test(message.url) || !message.key) throw Error('需要有效的 /exec 網址與金鑰');
    const previous = await chrome.storage.local.get(['url', 'key']);
    if (previous.url !== message.url || previous.key !== message.key) {
      if ((await chrome.storage.session.get('run')).run) throw Error('巡檢進行中，完成後再更換報表設定');
      await chrome.storage.local.remove([TRACK_CACHE, CHECKPOINT, 'cursor']);
    }
    await chrome.storage.local.set({url: message.url, key: message.key});
    return;
  }

  // ---- 2. 蝦皮商品頁內容腳本 (page.iife.js) 訊息 ----
  const product = productFromMessage(message, sender);
  if (!product || sender.frameId !== 0 || !['track', 'sample', 'compare', 'status'].includes(message.type)) throw Error('無法辨識商品來源');

  // 查詢共用報表是否已追蹤此商品；若連線失敗則回退使用本機快取並附帶失敗原因
  if (message.type === 'status') {
    try {
      const result = await api({action: 'status', ...product});
      if (typeof result.tracked !== 'boolean') throw Error('請更新 Apps Script 部署後重查');
      await rememberTracking(product, result.tracked).catch(() => {});
      return {tracked: result.tracked};
    } catch (error) {
      const {trackingStatusCache = {}} = await chrome.storage.local.get(TRACK_CACHE);
      const cached = trackingStatusCache[product.shop + ':' + product.item];
      if (!cached) throw error;
      return {...cached, cached: true, reason: error.message};
    }
  }

  // 清洗並限制來自頁面的規格價格、多件優惠與名稱資料
  const rows = Array.isArray(message.rows) ? message.rows.slice(0, 500).filter(r =>
    /^\d{1,24}$/.test(r?.id) && ((Number.isFinite(r.price) && r.price > 0) ||
      (r.price === null && typeof r.hasStock === 'boolean'))) : [];
  const wholesale = Array.isArray(message.wholesaleTierList)
    ? message.wholesaleTierList.slice(0, 100).map(tier => ({
      min: tier?.min_count, max: tier?.max_count, price: tier?.price
    })) : null;
  const name = typeof message.name === 'string' ? message.name.slice(0, 500) : '';
  const shopName = typeof message.shopName === 'string' ? message.shopName.slice(0, 500) : '';

  // 防呆檢查：避免 SPA 換頁尚未完成時，把舊商品的擷取資料誤寫到新商品底下
  const shopVouchers = Array.isArray(message.shopVouchers) ? message.shopVouchers.slice(0, 100).map(voucher => ({
    min_spend: Number.isSafeInteger(voucher?.min_spend) ? voucher.min_spend : null,
    discount_value: Number.isSafeInteger(voucher?.discount_value) ? voucher.discount_value : null
  })) : null;
  if ((rows.length || message.wholesaleTierList != null || shopVouchers !== null) &&
      (message.capturedShop !== product.shop || message.capturedItem !== product.item))
    throw Error('採集資料與當前商品網址不符，請重新整理商品頁');
  const checked = new Set(rows.map(row => row.id)).size;

  // 手動「加入追蹤 (track)」或「跟進／紀錄價格 (compare)」：寫入報表並更新本機狀態快取
  if (message.type === 'track' || message.type === 'compare') {
    if (message.type === 'compare' && !checked) throw Error('尚未讀取到規格價格');
    const action = message.type === 'track' ? 'track' : 'sample';
    const result = await api({action, ...product, rows, name, shopName, wholesale, shop_vouchers: shopVouchers});
    await rememberTracking(product, true).catch(() => {});
    return {checked, changes: result.changes, tracked: true, newlyTracked: result.newlyTracked === true};
  }

  // 自動巡檢期間的被動採樣回報 (sample)：只處理目前巡檢目標分頁與目標商品
  const {run} = await chrome.storage.session.get('run');
  const current = run?.items[run.index];
  if (!rows.length || run?.tab !== sender.tab?.id || !current || current.shop !== product.shop || current.item !== product.item) return;
  let skipped = false;
  try {
    await api({action: 'sample', ...product, rows, name, shopName, wholesale, shop_vouchers: shopVouchers});
  } catch (error) {
    // 若寫入遭拒，向 Sheet 重新確認最新清單；若該商品已被移出清單則自動略過推進。
    try {
      const {items} = await api({action: 'list'});
      const stillTracked = items.map(ids).some(p => p && p.shop === product.shop && p.item === product.item);
      skipped = !stillTracked;
    } catch {}
    if (!skipped) {
      await finish(run, '巡檢失敗：' + error.message);
      throw error;
    }
    await rememberTracking(product, false).catch(() => {});
  }
  // 寫入成功或確認略過後，推進到巡檢清單的下一件商品
  try {
    await advanceInspection(run, skipped);
  } catch (error) {
    await finish(run, '巡檢進度儲存失敗：' + error.message);
    throw error;
  }
}

// 本機追蹤寫入專用佇列：與主 API 佇列 (chain) 分離，避免網路請求阻塞本機快速存檔
let localWrites = Promise.resolve();

// 監聽來自內容腳本與設定頁的執行期訊息
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type === 'openDashboard') {
    if (sender.frameId !== 0 || !sender.url?.startsWith('https://shopee.tw/')) {
      respond({ok: false, error: '無法辨識商品頁來源'});
      return;
    }
    chrome.runtime.openOptionsPage().then(
      () => respond({ok: true}),
      error => respond({ok: false, error: error.message})
    );
    return true;
  }
  // 快速通道 1：本機優先加入追蹤（不等待共用報表 API）
  if (message.type === 'addLocalTracking') {
    const product = productFromMessage(message, sender);
    if (!product || sender.frameId !== 0) {
      respond({ok: false, error: '無法辨識商品來源'});
      return;
    }
    const write = localWrites.then(() => addLocalTracking(product));
    localWrites = write.catch(() => {});
    write.then(record => respond({ok: true, record}), error => respond({ok: false, error: error.message}));
    return true;
  }
  // 快速通道 2：立即讀取本機狀態快取與本機追蹤紀錄，讓工具列開啟商品頁時能秒顯示上次狀態
  if (message.type === 'cachedStatus') {
    const product = productFromMessage(message, sender);
    if (!product || sender.frameId !== 0) {
      respond({ok: false});
      return;
    }
    chrome.storage.local.get([TRACK_CACHE, LOCAL_TRACKING]).then(result => {
      const id = product.shop + ':' + product.item;
      const cached = result[TRACK_CACHE]?.[id];
      respond({ok: true, ...cached, localRecord: result[LOCAL_TRACKING]?.[id]});
    }, () => respond({ok: false}));
    return true;
  }
  // 其餘訊息一律進入主序列化佇列處理，並回傳統一格式 {ok, ...}
  serial(() => handle(message, sender)).then(result => respond({ok: true, ...result}), error => respond({ok: false, error: error.message}));
  return true; // 保持訊息通道開啟以支援非同步 respond
});

// 監聽排程鬧鐘：STEP 負責推進單筆／批次巡檢；DAILY 在未執行巡檢且已啟用時啟動新一輪
chrome.alarms.onAlarm.addListener(alarm => {
  if (![DAILY, STEP].includes(alarm.name)) return;
  serial(async () => {
    if (alarm.name === STEP) await step();
    else if (!(await chrome.storage.session.get('run')).run && (await chrome.storage.local.get('enabled')).enabled) await start();
  }).catch(async error => {
    const {run} = await chrome.storage.session.get('run');
    await finish(run, '巡檢失敗：' + error.message);
  });
});

// 瀏覽器啟動時補建每日巡檢鬧鐘，避免重開機或更新後排程遺失
chrome.runtime.onStartup.addListener(async () => {
  if ((await chrome.storage.local.get('enabled')).enabled && !await chrome.alarms.get(DAILY))
    await chrome.alarms.create(DAILY, {periodInMinutes: 1440});
});
