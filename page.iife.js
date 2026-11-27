// Register the capture listener at document_start.
(() => {
  let panel;
  let controls;
  let collapsed = false;
  let busy = false;
  let status = {text: '', kind: ''};
  let routeSession = 0;
  let tracked;
  let locallyAdded = false;
  let needsSync = false;
  let checking = false;
  function sendForProduct(message) {
    return chrome.runtime.sendMessage({...message, productUrl: location.href});
  }
  let latest;
  let activeProduct;
  function product() {
    return location.pathname.match(/^\/product\/(\d+)\/(\d+)\/?$/)
      || location.pathname.match(/-i\.(\d+)\.(\d+)\/?$/);
  }
  function currentKey() {
    const ids = product();
    return ids ? ids[1] + ':' + ids[2] : '';
  }
  function visibleProductName() {
    for (const heading of document.querySelectorAll('h1, [role="heading"][aria-level="1"]')) {
      const title = heading.innerText?.replace(/\s+/g, ' ').trim();
      if (title && !/^(蝦皮(?:購物|商城)?|登入|驗證)$/.test(title)) return title;
    }
    const canonical = document.querySelector('link[rel="canonical"]')?.href;
    const ids = product();
    if (!canonical || !ids) return '';
    const current = new URL(canonical).pathname.match(/(?:\/product\/|-i\.)(\d+)[/.](\d+)\/?$/);
    if (current?.[1] !== ids[1] || current?.[2] !== ids[2]) return '';
    return document.querySelector('meta[property="og:title"]')?.content.trim() || '';
  }
  function createToolbar() {
    panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;bottom:calc(80px + env(safe-area-inset-bottom, 0px));right:18px;z-index:2147483647;max-width:calc(100vw - 36px)';
    const root = panel.attachShadow({mode: 'open'});
    root.innerHTML = `
      <style>
        *{box-sizing:border-box} [hidden]{display:none!important}
        section{font:13px/1.5 system-ui,"Microsoft JhengHei",sans-serif;color:#172941;background:white;border:1px solid #d4dfeb;border-radius:14px;overflow:hidden;box-shadow:0 12px 32px #1729412c;}
        header,.brand,.header-actions{display:flex;align-items:center;gap:8px}
        header{justify-content:space-between;padding:10px 12px;background:#172941;color:white}
        .brand{min-width:0}.brand strong{white-space:nowrap}.brand svg{color:#ff9459;flex:none}
        #state{border-radius:5px;background:#ffffff21;padding:2px 6px;font-size:11px;white-space:nowrap}
        #state[data-synced="true"]{color:#b5f4d4;background:#29624e}
        #toggle{background:transparent;border-color:#ffffff38;color:#fff;padding:3px 7px}
        #body{max-height:calc(100vh - 145px);overflow:auto}
        #dashboard{display:grid;place-items:center;width:28px;height:28px;padding:0;background:transparent;border-color:#ffffff38;color:#fff}
        #dashboard:hover{background:#ffffff20}
        .content{padding:13px 14px} p{margin:0;overflow-wrap:anywhere}
        #product{font-size:14px;font-weight:650;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
        #count{color:#51647e;margin-top:4px;font-size:11px;font-variant-numeric:tabular-nums}
        #capture{display:flex;align-items:center;gap:8px;margin-top:11px;padding:7px 10px;border-radius:8px;background:#f0f4f9;color:#425772;font-size:14px;font-weight:650}
        #capture[data-ready="true"]{background:#eaf7ef;color:#17633f}
        #capture-count{font-size:23px;font-weight:800;line-height:1.1;font-variant-numeric:tabular-nums}
        dl{display:grid;grid-template-columns:1.1fr 1fr 1fr;gap:5px;margin:12px 0 0;padding:8px 5px;background:#f4f7fb;border:1px solid #e4ecf6;border-radius:8px}
        dl>div{min-width:0;padding:0 5px} dl>div+div{border-left:1px solid #dce6f1}
        dt{font-size:10px;color:#536783} dd{margin:2px 0 0;font-weight:700;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
        #sale-price{color:#a53a20}.footer{padding:9px 14px;background:#f8fafc;border-top:1px solid #e4ecf6}
        nav{display:flex;gap:8px;flex-wrap:wrap} nav:empty,#status:empty{display:none}
        button{font:inherit;cursor:pointer;border:1px solid #c8d6e8;border-radius:7px;background:white;color:#244263;padding:6px 10px}
        button:hover:not(:disabled){filter:brightness(.95)} button:focus-visible{outline:2px solid #3975d5;outline-offset:2px}
        button:disabled{opacity:.48;cursor:default}
        #track:not(:disabled),#compare:not(:disabled){background:#245cbe;color:white;border-color:#245cbe}
        #status{color:#51647e;font-size:12px;margin-top:6px} #status[data-status="error"]{color:#a32919} #status[data-status="ok"]{color:#146437}
      </style>
      <section aria-label="蝦皮競品追蹤工具列">
        <header>
          <div class="brand"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M3 19h18M4 14l5-4 4 2 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="20" cy="5" r="2" fill="currentColor"/></svg><strong>競品追蹤</strong></div>
          <div class="header-actions"><span id="state"></span><button id="dashboard" type="button" aria-label="開啟競品追蹤後台" title="開啟競品追蹤後台"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 4h7v7m0-7-9 9m-1-8H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"/></svg></button><button id="toggle" type="button" aria-controls="body" aria-expanded="true">收合</button></div>
        </header>
        <div id="body">
          <div class="content"><p id="product"></p><p id="count"></p>
            <div id="capture" role="status"><span id="capture-label"></span><strong id="capture-count"></strong><span id="capture-unit"></span></div>
            <dl id="metrics" hidden>
              <div><dt>規格現售價</dt><dd id="sale-price"></dd></div>
              <div><dt>規格庫存</dt><dd id="stock"></dd></div>
              <div><dt>多件優惠</dt><dd id="offer"></dd></div>
            </dl>
          </div>
          <div class="footer" id="footer">
            <nav aria-label="商品追蹤操作"><button id="track" type="button">加入追蹤</button><button id="compare" type="button">跟進／紀錄價格</button><button id="retry" type="button">重查狀態</button></nav>
            <p id="status" role="status"></p>
          </div>
        </div>
      </section>`;
    controls = Object.fromEntries(['toggle', 'body', 'product', 'count', 'capture', 'capture-label', 'capture-count', 'capture-unit', 'metrics', 'sale-price', 'stock', 'offer',
      'state', 'footer', 'track', 'compare', 'retry', 'dashboard', 'status']
      .map(id => [id, root.getElementById(id)]));
    controls.toggle.onclick = () => {
      collapsed = !collapsed;
      display();
    };
    controls.track.onclick = () => submit('track');
    controls.compare.onclick = () => submit('compare');
    controls.retry.onclick = checkTracking;
    controls.dashboard.onclick = async () => {
      try {
        const reply = await chrome.runtime.sendMessage({type: 'openDashboard'});
        if (!reply?.ok) throw Error(reply?.error || '無法開啟後台');
      } catch (error) {
        collapsed = false;
        status = {text: error.message, kind: 'error'};
        display();
      }
    };
    document.body.append(panel);
  }
  function display() {
    if (!document.body) return;
    if (!panel?.isConnected) createToolbar();
    const ids = product();
    panel.style.width = collapsed ? 'max-content' : 'min(384px, calc(100vw - 36px))';
    const count = latest?.rows.filter(row => row.price !== null).length || 0;
    controls.body.hidden = collapsed;
    controls.toggle.textContent = collapsed ? '展開' : '收合';
    controls.toggle.setAttribute('aria-expanded', String(!collapsed));
    controls.product.textContent = ids ? (latest?.name || visibleProductName() || '商品 ' + ids[2]) : '開啟商品頁即可追蹤';
    controls.count.textContent = !ids ? '' : '店家 ' + ids[1] + '／商品 ' + ids[2];
    controls.capture.hidden = !ids;
    controls.capture.dataset.ready = String(count > 0);
    controls['capture-label'].textContent = count ? '已讀取' : latest ? '未取得規格價格' : '等待讀取規格價格';
    controls['capture-count'].textContent = count ? String(count) : '';
    controls['capture-unit'].textContent = count ? '筆規格價格' : '';
    const rows = latest?.rows || [];
    const prices = rows.map(row => row.price).filter(price => Number.isFinite(price));
    const stock = rows.reduce((total, row) => total + (row.hasStock === true ? 1 : 0), 0);
    const soldOut = rows.reduce((total, row) => total + (row.hasStock === false ? 1 : 0), 0);
    controls['sale-price'].textContent = '未讀取';
    if (prices.length) {
      const min = Math.min(...prices);
      const max = Math.max(...prices);
      controls['sale-price'].textContent = 'NT$' + min.toLocaleString('zh-TW') + (min === max ? '' : '–' + max.toLocaleString('zh-TW'));
    }
    controls.stock.textContent = stock || soldOut ? '有貨 ' + stock + '／缺貨 ' + soldOut : '未回傳';
    const tiers = latest?.wholesaleTierList;
    controls.offer.textContent = !Array.isArray(tiers) ? '未回傳' :
      tiers.length === 0 ? '無' : tiers.length === 1 && Number.isSafeInteger(tiers[0]?.min_count) &&
      tiers[0].min_count > 0 && Number.isSafeInteger(tiers[0].price) && tiers[0].price > 0
        ? tiers[0].min_count + ' 件起 NT$' + (tiers[0].price / 100000).toLocaleString('zh-TW')
        : tiers.length + ' 個級距';
    controls.metrics.hidden = !latest;
    controls.state.hidden = !ids;
    controls.state.dataset.synced = String(tracked === true && !needsSync);
    controls.state.textContent = needsSync ? '待同步' : tracked === true ? '已追蹤' :
      tracked === false ? '未追蹤' : checking ? '查詢中' : '待確認';
    controls.footer.hidden = !ids;
    controls.track.hidden = !ids || tracked === true || locallyAdded;
    controls.compare.hidden = tracked !== true && !locallyAdded;
    controls.retry.hidden = !ids || checking || (tracked !== undefined && status.kind !== 'error');
    controls.track.disabled = busy || !ids;
    controls.compare.disabled = busy || !ids || (!latest?.rows.length && !needsSync);
    controls.compare.textContent = needsSync ? '跟進／同步報表' : '跟進／紀錄價格';
    controls.status.textContent = status.text;
    controls.status.dataset.status = status.kind;
  }
  async function checkTracking() {
    if (!product() || checking) return;
    const session = routeSession;
    const key = currentKey();
    checking = true;
    status = {text: '正在查詢共用報表的追蹤狀態…', kind: ''};
    display();
    try {
      if (tracked === undefined) {
        const local = await sendForProduct({type: 'cachedStatus'}).catch(() => null);
        if (routeSession !== session || currentKey() !== key) return;
        if (local?.localRecord) {
          locallyAdded = true;
          needsSync = local.tracked !== true;
        }
        if (local?.ok && typeof local.tracked === 'boolean') {
          tracked = local.tracked;
          status = {text: '已顯示上次確認的狀態，正在同步共用報表…', kind: ''};
          display();
        }
      }
      const response = await sendForProduct({type: 'status'});
      if (routeSession !== session || currentKey() !== key) return;
      if (busy) return;
      if (!response?.ok) throw Error(response?.error || '無法確認追蹤狀態');
      if (response.cached) {
        const last = response.tracked ? '已加入追蹤' : '尚未加入追蹤';
        throw Error('上次確認：' + last + '。目前無法確認共用報表：' + response.reason);
      }
      if (typeof response.tracked !== 'boolean') throw Error('請更新 Apps Script 部署後重查');
      tracked = response.tracked;
      needsSync = locallyAdded && !tracked;
      status = {text: tracked ? '這件商品已在共用追蹤清單' :
        needsSync ? '已加入本機追蹤，尚未同步共用報表' : '這件商品尚未加入追蹤', kind: ''};
    } catch (error) {
      if (routeSession === session && !busy) status = {text: error.message, kind: 'error'};
    } finally {
      if (routeSession === session) {
        checking = false;
        display();
      }
    }
  }
  async function submit(type) {
    syncProduct();
    const ids = product();
    if (!ids || busy || (type === 'compare' && !latest?.rows.length && !needsSync)) return;
    const key = activeProduct;
    const session = routeSession;
    const data = latest || {};
    busy = true;
    status = {text: type === 'track' ? '正在儲存到外掛本機…' : '正在送往 Google Sheet…', kind: ''};
    display();
    try {
      if (type === 'track') {
        const local = await sendForProduct({type: 'addLocalTracking'});
        if (!local?.ok) throw Error(local?.error || '本機儲存失敗');
        if (routeSession !== session || currentKey() !== key) return;
        if (routeSession === session) {
          locallyAdded = true;
          needsSync = true;
          status = {text: '已加入本機追蹤，正在同步共用報表…', kind: 'ok'};
          display();
        }
      }
      const response = await sendForProduct({type: type === 'track' || needsSync ? 'track' : 'compare', rows: data.rows || [],
        capturedShop: data.shop, capturedItem: data.item,
        name: data.name || visibleProductName(), shopName: data.shopName,
        wholesaleTierList: data.wholesaleTierList, shopVouchers: data.shopVouchers});
      if (routeSession !== session || currentKey() !== key) return;
      if (!response?.ok) throw Error(response?.error || 'Google Sheet 未確認成功');
      tracked = response.tracked;
      needsSync = false;
      const result = response.newlyTracked ? '已加入追蹤' : '已完成價格跟進';
      const details = response.checked === 0 ? '僅更新追蹤清單，尚無規格價格'
        : '已比對 ' + response.checked + ' 筆，新增 ' + response.changes + ' 筆價格紀錄';
      status = {text: result + '。' + details, kind: 'ok'};
    } catch (error) {
      if (routeSession === session && activeProduct === key) status = {
        text: needsSync ? '已保存在本機，共用報表未同步。' + error.message : error.message, kind: 'error'
      };
    } finally {
      if (routeSession === session && activeProduct === key) {
        busy = false;
        display();
      }
    }
  }
  function syncProduct() {
    const key = currentKey();
    const changed = activeProduct !== key;
    if (changed) {
      activeProduct = key;
      routeSession++;
      latest = undefined;
      busy = false;
      tracked = undefined;
      locallyAdded = false;
      needsSync = false;
      checking = false;
      status = {text: '', kind: ''};
      if (key) checkTracking();
    }
    if (changed || !panel?.isConnected) display();
  }
  window.addEventListener('message', event => {
    const ids = product();
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.type !== 'competitor-prices-v1'
      || !ids || data.shop !== ids[1] || data.item !== ids[2] || !Array.isArray(data.rows)) return;
    syncProduct();
    latest = data;
    display();
    const sendSample = () => {
      if (latest !== data || product()?.[2] !== data.item || product()?.[1] !== data.shop) return;
      sendForProduct({type: 'sample', rows: data.rows, capturedShop: data.shop, capturedItem: data.item,
        name: data.name || visibleProductName(), shopName: data.shopName,
        wholesaleTierList: data.wholesaleTierList, shopVouchers: data.shopVouchers}).catch(() => {});
    };
    if (data.name) sendSample();
    else setTimeout(sendSample, 1500);
  });
  document.addEventListener('DOMContentLoaded', syncProduct, {once: true});
  window.addEventListener('popstate', syncProduct);
  setInterval(syncProduct, 500);
})();
