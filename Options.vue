<script setup>
import {computed, defineAsyncComponent, h, onMounted, onUnmounted, reactive, ref} from 'vue';
import trackingIcon from './icons/tracking.svg';
import listIcon from './icons/nav-tracking.svg';
import inspectionIcon from './icons/nav-inspection.svg';
import settingsIcon from './icons/nav-settings.svg';
import {NAlert, NButton, NCard, NConfigProvider, NForm, NFormItem, NInput, NModal, NSelect, NSwitch, NTag} from 'naive-ui';
const NDataTable = defineAsyncComponent(() => import('naive-ui/es/data-table/index.mjs').then(module => module.NDataTable));

const settings = reactive({url: '', key: '', enabled: false});
const savedConnection = reactive({url: '', key: ''});
const connectionChecked = ref(false);
const dirtyConnection = computed(() => settings.url.trim() !== savedConnection.url || settings.key.trim() !== savedConnection.key);
const validEndpoint = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
const ready = ref(false);
const configured = ref(false);
const pending = ref('');
const report = ref('');
const reportAt = ref(0);
const inspectionRun = ref(null);
const inspectionCheckpoint = ref(null);
const batchNumber = run => Math.min(Math.ceil(run.items.length / 30), Math.floor(run.index / 30) + 1);
const progressText = run => '已處理 ' + run.index + '／' + run.items.length + ' 件 · 成功 ' +
  (run.succeeded ?? run.index) + ' · 跳過 ' + (run.skipped ?? 0) + ' · 待處理 ' + (run.items.length - run.index);
const scheduledAt = ref(0);
const inspectionNotice = ref(null);
const localTime = t => t ? new Intl.DateTimeFormat('zh-TW', {timeZone: 'Asia/Taipei',
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(t) : '';
async function updateSchedule() {
  scheduledAt.value = (await chrome.alarms.get('competitor-daily'))?.scheduledTime || 0;
}
const notice = ref(null);
const version = chrome.runtime.getManifest().version;
const canSave = computed(() => ready.value && validEndpoint.test(settings.url.trim()) && !!settings.key.trim() && dirtyConnection.value);
const theme = {common: {primaryColor: '#245cbe', primaryColorHover: '#3471d5', primaryColorPressed: '#194792', borderRadius: '8px'}};
const section = ref('products');
const navigation = [
  {id: 'products', icon: listIcon, label: '追蹤清單'},
  {id: 'inspection', icon: inspectionIcon, label: '巡檢管理'},
  {id: 'connection', icon: settingsIcon, label: '報表設定'}
];
const search = ref('');
const products = ref([]);
const shops = ref({});
const shopDraft = ref(null);
const shopBusy = ref(false);
const shopError = ref('');
const listError = ref('');
const listLoading = ref(false);
const listLoaded = ref(false);
const terms = ref([]);
const assignments = ref([]);
const classificationError = ref('');
const categoryFilter = ref(null);
const brandFilter = ref(null);
const tagFilter = ref(null);
const showTerms = ref(false);
const editing = ref(null);
const classBusy = ref(false);
const classError = ref('');
const termDraft = reactive({kind: 'category', name: '', parent: null});
const kindOptions = [{label: '分類', value: 'category'}, {label: '品牌', value: 'brand'}, {label: '標籤', value: 'tag'}];
const byId = computed(() => new Map(terms.value.map(term => [term.id, term])));
const byProduct = computed(() => new Map(assignments.value.map(row => [row.shop + ':' + row.item, row])));
const info = row => byProduct.value.get(row.shop + ':' + row.item);
function ancestry(id) {
  const path = [];
  while (id && byId.value.has(id) && !path.includes(id)) {
    path.unshift(id);
    id = byId.value.get(id).parent;
  }
  return path;
}
const termName = id => byId.value.get(id)?.name || '';
const options = kind => terms.value.filter(term => term.kind === kind).map(term => ({
  value: term.id,
  label: kind === 'category' ? ancestry(term.id).map(termName).join(' › ') : term.name
})).sort((a, b) => a.label.localeCompare(b.label, 'zh-TW'));
const parentOptions = computed(() => options('category').filter(term => ancestry(term.value).length < 3));
const filtered = computed(() => products.value.filter(row => {
  const assigned = info(row);
  const keyword = search.value.trim().toLocaleLowerCase();
  return [row.shop, shops.value[row.shop]?.name, shops.value[row.shop]?.alias,
    row.item, row.url, row.name, termName(assigned?.brand), assigned?.note,
    ...(assigned?.tags || []).map(termName)].some(value => String(value ?? '').toLocaleLowerCase().includes(keyword)) &&
    (!categoryFilter.value || ancestry(assigned?.category).includes(categoryFilter.value)) &&
    (!brandFilter.value || assigned?.brand === brandFilter.value) &&
    (!tagFilter.value || assigned?.tags.includes(tagFilter.value));
}));
const columns = [
  {title: '店家 ID', key: 'shop', width: 110},
  {title: '店家名稱', key: 'shopName', width: 180, render: row => {
    const shop = shops.value[row.shop];
    return h('div', {class: 'product-name'}, [
      h('strong', shop?.alias || shop?.name || '尚未採集店名'),
      h(NButton, {size: 'tiny', quaternary: true, type: 'primary', onClick: () => {
        shopError.value = '';
        shopDraft.value = {id: row.shop, alias: shop?.alias || '', name: shop?.name || ''};
      }}, {default: () => '編輯簡稱'})
    ]);
  }},
  {title: '商品名稱', key: 'name', width: 240, render: row => h('div', {class: 'product-name'}, [
    h('strong', row.name || '尚未採集商品名稱'),
    h('small', row.item)
  ])},
  {title: '分類', key: 'category', render: row => ancestry(info(row)?.category).map(termName).join(' › ') || '未分類'},
  {title: '品牌', key: 'brand', render: row => termName(info(row)?.brand) || '—'},
  {title: '標籤', key: 'tags', render: row => info(row)?.tags.map(termName).filter(Boolean).join('、') || '—'},
  {title: '註解', key: 'note', width: 160, render: row => info(row)?.note || '—'},
  {title: '操作', key: 'url', width: 186, render: row => h('div', {class: 'row-actions'}, [
    h(NButton, {size: 'small', quaternary: true, disabled: !!classificationError.value || listLoading.value,
      onClick: () => openAssignment(row)}, {default: () => '編輯分類'}),
    h(NButton, {tag: 'a', href: row.url, target: '_blank', rel: 'noopener', size: 'small', quaternary: true, type: 'primary'},
      {default: () => '開啟 ↗'})
  ])}
];

async function classify(message) {
  const reply = await chrome.runtime.sendMessage(message);
  if (!reply?.ok) throw Error(reply?.error || '無法儲存分類');
  return reply;
}

async function saveShopAlias(restore = false) {
  if (!shopDraft.value || shopBusy.value) return;
  shopBusy.value = true;
  shopError.value = '';
  try {
    const result = await classify({type: 'shopAlias', shop: shopDraft.value.id,
      alias: restore ? '' : shopDraft.value.alias});
    shops.value = {...shops.value, [result.shop]: {name: result.name || '', alias: result.alias || ''}};
    shopDraft.value = null;
  } catch (error) {
    shopError.value = error.message === '商品或操作格式錯誤' ? '請先更新 Apps Script 部署再儲存簡稱。' : error.message;
  } finally {
    shopBusy.value = false;
  }
}

function openAssignment(row) {
  const assigned = info(row);
  classError.value = '';
  editing.value = {shop: row.shop, item: row.item, category: assigned?.category || null,
    brand: assigned?.brand || null, tags: [...(assigned?.tags || [])], note: assigned?.note || ''};
}

async function saveAssignment() {
  if (classBusy.value || !editing.value) return;
  classBusy.value = true;
  classError.value = '';
  try {
    const {assignment} = await classify({type: 'assignClassification', ...editing.value});
    assignments.value = [...assignments.value.filter(row =>
      row.shop !== assignment.shop || row.item !== assignment.item), assignment];
    editing.value = null;
  } catch (error) {
    classError.value = error.message;
  } finally {
    classBusy.value = false;
  }
}

async function createTerm() {
  if (classBusy.value || !termDraft.name.trim()) return;
  classBusy.value = true;
  classError.value = '';
  try {
    const {term} = await classify({type: 'createTerm', ...termDraft,
      parent: termDraft.kind === 'category' ? termDraft.parent : null});
    terms.value = [...terms.value, term];
    termDraft.name = '';
  } catch (error) {
    classError.value = error.message;
  } finally {
    classBusy.value = false;
  }
}

async function loadProducts() {
  if (!configured.value || listLoading.value) return;
  listLoading.value = true;
  listError.value = '';
  classificationError.value = '';
  try {
    const reply = await chrome.runtime.sendMessage({type: 'listTracked'});
    if (!reply?.ok) throw Error(reply?.error || '無法讀取共用追蹤清單');
    products.value = reply.items;
    shops.value = reply.shops || {};
    listLoaded.value = true;
    try {
      const classification = reply.classification || await classify({type: 'classification'});
      if (!classification.ok) throw Error(classification.error);
      terms.value = classification.terms;
      assignments.value = classification.assignments;
    } catch {
      classificationError.value = '無法載入分類。請確認 Apps Script 已更新至支援分類的版本，再重新整理。';
    }
  } catch (error) {
    listError.value = error.message;
  } finally {
    listLoading.value = false;
  }
}

function navigate(id) {
  section.value = id;
  if (id === 'products' && !listLoaded.value) loadProducts();
}

function updateReport(changes, area) {
  if (area === 'local') {
    if (changes.report) report.value = changes.report.newValue || '';
    if (changes.reportAt) reportAt.value = changes.reportAt.newValue || 0;
    if (changes.inspectionCheckpoint) inspectionCheckpoint.value = changes.inspectionCheckpoint.newValue || null;
    if (changes.enabled) settings.enabled = !!changes.enabled.newValue;
  }
  if (area === 'session' && changes.run) inspectionRun.value = changes.run.newValue || null;
  if (changes.run || changes.enabled || changes.reportAt) updateSchedule().catch(() => {});
}

onMounted(async () => {
  chrome.storage.onChanged.addListener(updateReport);
  try {
    const saved = await chrome.storage.local.get(['url', 'key', 'enabled', 'report', 'reportAt', 'inspectionCheckpoint']);
    Object.assign(settings, {url: saved.url || '', key: saved.key || '', enabled: !!saved.enabled});
    Object.assign(savedConnection, {url: settings.url, key: settings.key});
    configured.value = !!(saved.url && saved.key);
    report.value = saved.report || '';
    reportAt.value = saved.reportAt || 0;
    inspectionCheckpoint.value = saved.inspectionCheckpoint || null;
    ready.value = true;
    chrome.storage.session.get('run').then(result => { inspectionRun.value = result.run || null; }).catch(() => {});
    updateSchedule().catch(() => {});
    if (configured.value && section.value === 'products') loadProducts();
    else if (!configured.value) navigate('connection');
  } catch (error) {
    notice.value = {type: 'error', text: '設定讀取失敗：' + error.message};
  }
});

onUnmounted(() => chrome.storage.onChanged.removeListener(updateReport));

async function request(type) {
  if (pending.value || (type === 'configure' ? !canSave.value : !configured.value)) return;
  pending.value = type;
  if (type === 'run') inspectionNotice.value = null;
  else notice.value = null;
  const message = type === 'configure'
    ? {type, url: settings.url.trim(), key: settings.key.trim()}
    : {type};
  try {
    const reply = await chrome.runtime.sendMessage(message);
    if (!reply?.ok) throw Error(reply?.error || '外掛未回應，請重新載入後再試');
    if (type === 'configure') {
      configured.value = true;
      listLoaded.value = false;
      Object.assign(savedConnection, {url: message.url, key: message.key});
      connectionChecked.value = false;
    }
    if (type === 'configure') notice.value = {type: 'success', text: '設定已儲存'};
  } catch (error) {
    (type === 'run' ? inspectionNotice : notice).value = {type: 'error', text: error.message};
  } finally {
    pending.value = '';
  }
}

async function testConnection() {
  if (!configured.value || dirtyConnection.value || pending.value) return;
  pending.value = 'test';
  notice.value = null;
  connectionChecked.value = false;
  try {
    const reply = await chrome.runtime.sendMessage({type: 'listTracked'});
    if (!reply?.ok || !Array.isArray(reply.items)) throw Error(reply?.error || '無法讀取共用追蹤清單');
    connectionChecked.value = true;
    notice.value = {type: 'success', text: '已連上共用報表，讀到 ' + reply.items.length + ' 件追蹤商品。'};
  } catch (error) {
    notice.value = {type: 'error', text: '連線測試失敗。' + error.message};
  } finally {
    pending.value = '';
  }
}

async function toggleInspection(enabled) {
  if (pending.value) return;
  pending.value = 'schedule';
  inspectionNotice.value = null;
  try {
    const reply = await chrome.runtime.sendMessage({type: 'setDailyInspection', enabled});
    if (!reply?.ok) throw Error(reply?.error || '無法儲存每日巡檢設定');
    settings.enabled = enabled;
    await updateSchedule();
  } catch (error) {
    inspectionNotice.value = {type: 'error', text: error.message};
  } finally {
    pending.value = '';
  }
}
</script>

<template>
  <NConfigProvider :theme-overrides="theme">
    <div class="workspace">
      <aside class="sidebar">
        <div class="brand"><img class="brand-icon" :src="trackingIcon" alt=""><strong>競品追蹤</strong></div>
        <nav aria-label="管理功能">
          <button v-for="entry in navigation" :key="entry.id" type="button"
            :class="{selected: section === entry.id}" :aria-current="section === entry.id ? 'page' : undefined"
            @click="navigate(entry.id)"><img class="nav-icon" :src="entry.icon" alt="" width="20" height="20">{{ entry.label }}</button>
        </nav>
        <small>測試版 {{ version }}</small>
      </aside>
      <main>
      <header class="page-header">
        <div>
          <h1>{{ navigation.find(entry => entry.id === section).label }}</h1>
          <p v-if="section === 'products'">共用 Google Sheet 的追蹤商品</p>
          <p v-else-if="section === 'inspection'">管理每日排程與手動巡檢。</p>
          <p v-else>設定外掛使用的共用報表。</p>
        </div>
        <NTag round :bordered="false" :type="configured ? 'info' : 'default'">{{ configured ? '已儲存報表設定' : '報表未設定' }}</NTag>
      </header>

      <section v-if="section === 'products'" class="product-list" aria-label="追蹤清單">
        <div class="list-tools">
          <span>{{ listLoading ? '正在讀取清單…' : listError ? '未能讀取清單' : products.length + ' 件商品' }}</span>
          <NInput v-model:value="search" clearable placeholder="搜尋商品、店家、品牌、標籤或註解" aria-label="搜尋追蹤清單" />
          <NButton v-if="configured" :loading="listLoading" @click="loadProducts">重新整理</NButton>
          <NButton v-else type="primary" @click="navigate('connection')">設定報表</NButton>
          <NButton v-if="configured && !listLoading && !listError && !classificationError" type="primary"
            @click="classError = ''; showTerms = true">建立分類／品牌／標籤</NButton>
        </div>
        <div v-if="terms.length" class="classification-filters">
          <NSelect v-model:value="categoryFilter" clearable filterable placeholder="所有分類" :options="options('category')" />
          <NSelect v-model:value="brandFilter" clearable filterable placeholder="所有品牌" :options="options('brand')" />
          <NSelect v-model:value="tagFilter" clearable filterable placeholder="所有標籤" :options="options('tag')" />
        </div>
        <NAlert v-if="classificationError" type="warning" role="status">{{ classificationError }}</NAlert>
        <NAlert v-if="listError" type="error" role="status">{{ listError }}</NAlert>
        <NDataTable v-if="!listError || listLoaded" :columns="columns" :data="filtered" :loading="listLoading && !listLoaded" :pagination="{pageSize: 12}" :scroll-x="1220">
          <template #empty>{{ !configured ? '完成報表設定後即可讀取清單' : products.length ? '找不到符合的商品' : '清單目前沒有商品' }}</template>
        </NDataTable>
        <NModal :show="!!shopDraft" preset="card" title="編輯店家簡稱" class="classification-modal"
          :mask-closable="!shopBusy" :closable="!shopBusy" :close-on-esc="!shopBusy"
          @update:show="value => { if (!value && !shopBusy) shopDraft = null }">
          <NForm v-if="shopDraft" @submit.prevent="saveShopAlias()">
            <p class="hint">預設名稱：{{ shopDraft.name || '尚未採集' }}（{{ shopDraft.id }}）</p>
            <NFormItem label="自訂簡稱">
              <NInput v-model:value="shopDraft.alias" :maxlength="60" placeholder="留空即可使用預設店名" />
            </NFormItem>
            <NAlert v-if="shopError" type="error">{{ shopError }}</NAlert>
            <div class="row-actions">
              <NButton type="primary" attr-type="submit" :loading="shopBusy">儲存簡稱</NButton>
              <NButton :disabled="shopBusy" @click="saveShopAlias(true)">恢復預設</NButton>
            </div>
          </NForm>
        </NModal>
        <NModal v-model:show="showTerms" preset="card" title="建立分類、品牌或標籤" class="classification-modal"
          :mask-closable="!classBusy" :closable="!classBusy" :close-on-esc="!classBusy">
          <NForm @submit.prevent="createTerm">
            <NFormItem label="類型"><NSelect v-model:value="termDraft.kind" :options="kindOptions" /></NFormItem>
            <NFormItem v-if="termDraft.kind === 'category'" label="上層分類">
              <NSelect v-model:value="termDraft.parent" :options="parentOptions" clearable filterable placeholder="不選則建立第一層" />
            </NFormItem>
            <NFormItem label="名稱"><NInput v-model:value="termDraft.name" :maxlength="60" /></NFormItem>
            <NAlert v-if="classError" type="error">{{ classError }}</NAlert>
            <NButton type="primary" attr-type="submit" :loading="classBusy" :disabled="!termDraft.name.trim()">建立</NButton>
          </NForm>
          <div v-if="options(termDraft.kind).length" class="existing-terms">
            <NTag v-for="entry in options(termDraft.kind)" :key="entry.value">{{ entry.label }}</NTag>
          </div>
        </NModal>
        <NModal :show="!!editing" preset="card" title="編輯商品分類" class="classification-modal"
          :mask-closable="!classBusy" :closable="!classBusy" :close-on-esc="!classBusy"
          @update:show="value => { if (!value && !classBusy) editing = null }">
          <NForm v-if="editing" @submit.prevent="saveAssignment">
            <NFormItem label="分類"><NSelect v-model:value="editing.category" :options="options('category')" filterable clearable /></NFormItem>
            <NFormItem label="品牌"><NSelect v-model:value="editing.brand" :options="options('brand')" filterable clearable /></NFormItem>
            <NFormItem label="標籤"><NSelect v-model:value="editing.tags" :options="options('tag')" filterable multiple clearable /></NFormItem>
            <NFormItem label="註解"><NInput v-model:value="editing.note" :maxlength="120" show-count placeholder="輸入簡短備註" /></NFormItem>
            <NAlert v-if="classError" type="error">{{ classError }}</NAlert>
            <NButton type="primary" attr-type="submit" :loading="classBusy">儲存</NButton>
          </NForm>
        </NModal>
      </section>

      <section v-else-if="section === 'inspection'" class="inspection-panel">
        <NAlert v-if="!configured" type="info">
          先連接共用報表，再啟動巡檢。
          <NButton size="small" text type="primary" @click="navigate('connection')">前往報表設定</NButton>
        </NAlert>
        <div class="inspection-grid">
          <NCard title="手動巡檢">
            <p class="hint">立即開始或接續上一輪。每輪最多 300 件（單筆間隔 45–85 秒），每批 30 件，批次間休息 10–16 分鐘（全輪約 7.2 小時）。</p>
            <NButton class="run" size="large" type="primary" :loading="pending === 'run'"
              :disabled="!configured || !!pending || !!inspectionRun" @click="request('run')">
              {{ inspectionRun ? '巡檢進行中' : inspectionCheckpoint ? '繼續巡檢' : '立即巡檢' }}
            </NButton>
          </NCard>
          <NCard title="每日自動巡檢">
            <div class="toggle-row">
              <strong>{{ settings.enabled ? '已開啟' : '已關閉' }}</strong>
              <NSwitch :value="settings.enabled" :loading="pending === 'schedule'" :disabled="!configured || !!pending"
                aria-label="每日自動巡檢" @update:value="toggleInspection" />
            </div>
            <p class="hint">啟用後每 24 小時執行一輪，Chrome 須保持開啟。共用報表由一台 Chrome 執行即可。</p>
            <p v-if="settings.enabled" class="schedule-time">下次預計 {{ localTime(scheduledAt) || '排程確認中' }}（台北時間）</p>
          </NCard>
        </div>
        <NAlert v-if="inspectionNotice" :type="inspectionNotice.type" role="status">{{ inspectionNotice.text }}</NAlert>
        <NCard title="巡檢狀態">
          <p v-if="inspectionRun" class="live-inspection" role="status">第 {{ batchNumber(inspectionRun) }}／{{ Math.ceil(inspectionRun.items.length / 30) }} 批 · {{ progressText(inspectionRun) }}</p>
          <p v-if="inspectionRun?.tab == null && inspectionRun?.index > 0 && inspectionRun.index % 30 === 0" class="hint">批次休息中，下一批預計 {{ localTime(inspectionRun.nextAt) }} 開始。</p>
          <p v-else-if="pending === 'run'" class="live-inspection" role="status">正在讀取共用追蹤清單…</p>
          <p v-else-if="!inspectionRun && inspectionCheckpoint" class="hint">已保留進度。{{ progressText(inspectionCheckpoint) }}。排除問題後可按「繼續巡檢」。</p>
          <p class="report" role="status">{{ report || '尚無巡檢結果' }}<span v-if="reportAt"> · {{ localTime(reportAt) }}（台北時間）</span></p>
        </NCard>
      </section>
      <NForm v-else @submit.prevent="request('configure')">
        <div class="layout">
          <NCard v-if="section === 'connection'" title="共用報表連線">
            <template #header-extra>
              <NTag size="small" :type="connectionChecked && !dirtyConnection ? 'success' : 'default'">
                {{ !ready ? (notice ? '讀取失敗' : '讀取中') : connectionChecked && !dirtyConnection ? '連線已驗證' : dirtyConnection ? '尚未儲存' : configured ? '已儲存設定' : '尚未設定' }}
              </NTag>
            </template>
            <NFormItem label="Apps Script 網頁應用程式網址">
              <div class="field">
                <NInput v-model:value="settings.url" :disabled="!ready || !!pending"
                  :input-props="{ 'aria-label': 'Apps Script 網頁應用程式網址', spellcheck: false }"
                  placeholder="https://script.google.com/macros/s/…/exec" />
                <p v-if="settings.url.trim() && !validEndpoint.test(settings.url.trim())" class="hint field-error">請貼上以 /exec 結尾的 Apps Script 網頁應用程式網址。</p>
                <p v-else class="hint">從「部署 → 管理部署」複製以 /exec 結尾的網址。</p>
              </div>
            </NFormItem>
            <NFormItem label="追蹤金鑰">
              <div class="field">
                <NInput v-model:value="settings.key" type="password" show-password-on="click"
                  :disabled="!ready || !!pending" :input-props="{ 'aria-label': '追蹤金鑰', autocomplete: 'off' }" />
                <p class="hint">從 Google Sheet 的「競品追蹤 → 初始化／取得金鑰」複製。</p>
              </div>
            </NFormItem>
          </NCard>

        </div>
        <div class="save-bar">
          <NAlert v-if="notice" :type="notice.type" :show-icon="false" role="status">{{ notice.text }}</NAlert>
          <div class="connection-actions">
            <NButton attr-type="button" :loading="pending === 'test'"
              :disabled="!configured || dirtyConnection || !!pending" @click="testConnection">測試連線</NButton>
            <NButton type="primary" attr-type="submit" :loading="pending === 'configure'"
              :disabled="!canSave || !!pending">儲存設定</NButton>
          </div>
        </div>
      </NForm>

      </main>
    </div>
  </NConfigProvider>
</template>
