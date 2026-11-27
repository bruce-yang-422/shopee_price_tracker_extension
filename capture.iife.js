// Hook the page before its initial product requests.
(() => {
  const excluded = /(?:buyer|user|account|phone|email|address|token|session|cookie|password|payment|personal|profile)/i;
  function wholesaleSnapshot(value) {
    if (Array.isArray(value)) return value.map(wholesaleSnapshot);
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value)
        .filter(([key]) => !excluded.test(key))
        .map(([key, entry]) => [key, wholesaleSnapshot(entry)]));
    return value;
  }
  function emit(url, body) {
    if (!/\/api\/v\d+\/(?:pdp\/get_pc|item\/get)\b/.test(url)) return;
    const item = body?.data?.item || body?.data?.item_basic || body?.data;
    if (!item || typeof item !== 'object') return;
    const shop = String(item.shopid ?? item.shop_id ?? '');
    const itemId = String(item.itemid ?? item.item_id ?? '');
    const query = new URL(url, location.origin).searchParams;
    const requestedShop = query.get('shop_id') ?? query.get('shopid');
    const requestedItem = query.get('item_id') ?? query.get('itemid');
    if ((requestedShop && requestedShop !== shop) || (requestedItem && requestedItem !== itemId)) return;
    const models = (Array.isArray(item.models) ? item.models : []).filter(model => {
      if (!model || typeof model !== 'object') return false;
      const modelShop = model.shopid ?? model.shop_id;
      const modelItem = model.itemid ?? model.item_id;
      return (modelShop == null || String(modelShop) === shop) &&
        (modelItem == null || String(modelItem) === itemId);
    });
    const rows = models.flatMap(model => {
      const id = String(model.modelid ?? model.model_id ?? '');
      const raw = model.price;
      const price = Number.isSafeInteger(raw) && raw > 0 ? raw / 100000 : null;
      const before = model.price_before_discount;
      const originalPrice = price !== null && Number.isSafeInteger(before) && before > raw ? before / 100000 : null;
      const hasStock = typeof model.has_stock === 'boolean' ? model.has_stock : null;
      return /^\d+$/.test(id) && (price !== null || hasStock !== null)
        ? [{id, price, originalPrice, hasStock, name: model.name ?? model.model_name ?? ''}]
        : [];
    });
    window.postMessage({
      type: 'competitor-prices-v1',
      shop,
      item: itemId,
      name: item.name || item.item_name || item.title || item.item_title || '',
      shopName: body?.data?.shop_detailed?.name ?? body?.data?.shop_detailed?.shop_name
        ?? body?.data?.shop?.name ?? body?.data?.shop?.shop_name ?? item.shop_name ?? '',
      wholesaleTierList: wholesaleSnapshot(item.wholesale_tier_list ?? body?.data?.wholesale_tier_list ?? null),
      shopVouchers: Array.isArray(body.data?.shop_vouchers)
        ? body.data.shop_vouchers.slice(0, 100).map(voucher => ({
          min_spend: Number.isSafeInteger(voucher?.min_spend) ? voucher.min_spend : null,
          discount_value: Number.isSafeInteger(voucher?.discount_value) ? voucher.discount_value : null
        })) : null,
      rows
    }, location.origin);
  }
  const fetchOriginal = window.fetch;
  window.fetch = async function (...args) {
    const response = await fetchOriginal.apply(this, args);
    if (/\/api\/v\d+\/(?:pdp\/get_pc|item\/get)\b/.test(response.url))
      response.clone().json().then(body => emit(response.url, body)).catch(() => {});
    return response;
  };
  const sendOriginal = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', () => {
      if (!/\/api\/v\d+\/(?:pdp\/get_pc|item\/get)\b/.test(this.responseURL)) return;
      try {
        emit(this.responseURL, this.responseType === 'json' ? this.response : JSON.parse(this.responseText));
      } catch {}
    }, {once: true});
    return sendOriginal.apply(this, args);
  };
})();
