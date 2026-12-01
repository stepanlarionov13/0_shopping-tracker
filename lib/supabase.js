import { createClient } from '@supabase/supabase-js';

const VALID_UNITS = new Set(['шт', 'кг', 'г', 'л', 'упак']);

const UNIT_ALIASES = {
  шт: 'шт',
  pcs: 'шт',
  pc: 'шт',
  piece: 'шт',
  pieces: 'шт',
  kom: 'шт',
  кг: 'кг',
  kg: 'кг',
  г: 'г',
  g: 'г',
  gr: 'г',
  л: 'л',
  l: 'л',
  упак: 'упак',
  pack: 'упак',
  packs: 'упак',
  pak: 'упак',
};

let cachedClient = null;

function getSupabase() {
  if (cachedClient) return cachedClient;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing');
  }
  cachedClient = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cachedClient;
}

export function normalizeUnit(unit, fallback = 'шт') {
  if (!unit) return fallback;
  const key = String(unit).trim().toLowerCase();
  if (UNIT_ALIASES[key]) return UNIT_ALIASES[key];
  return VALID_UNITS.has(unit) ? unit : fallback;
}

export function normalizeNumber(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  }
  const clean = String(value).replace(/\s+/g, '').replace(',', '.');
  const parsed = Number.parseFloat(clean);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function normalizePricingMode(mode, unit = 'шт') {
  if (mode === 'total' || mode === 'unit') return mode;
  return unit === 'г' ? 'total' : 'unit';
}

export function toFrontendItem(row) {
  return {
    id: row.id,
    name: row.name,
    quantity: Number(row.quantity) || 1,
    unit: normalizeUnit(row.unit),
    price: row.price === null || row.price === undefined ? null : Number(row.price),
    pricingMode: row.pricing_mode === 'total' ? 'total' : 'unit',
    inCart: Boolean(row.in_cart),
    createdAt: Number(row.created_at) || Date.now(),
  };
}

export function getItemSubtotal(item) {
  const price = normalizeNumber(item.price, 0);
  if (price <= 0) return 0;
  if (item.pricingMode === 'total') return price;
  const qty = normalizeNumber(item.quantity, 1) || 1;
  return price * qty;
}

export function getCartSummary(items) {
  const inCartItems = items.filter((i) => i.inCart);
  const pendingItems = items.filter((i) => !i.inCart);
  const rawTotal = inCartItems.reduce((sum, item) => sum + getItemSubtotal(item), 0);
  return {
    totalItems: items.length,
    inCartCount: inCartItems.length,
    pendingCount: pendingItems.length,
    cartTotal: Math.round(rawTotal * 100) / 100,
  };
}

export async function listItems(userId) {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('items')
    .select('*')
    .eq('telegram_user_id', userId)
    .order('in_cart', { ascending: true })
    .order('created_at', { ascending: false });

  if (error) throw error;
  return (data || []).map(toFrontendItem);
}

export async function addItem(userId, payload) {
  const supabase = getSupabase();
  const unit = normalizeUnit(payload.unit);
  const quantity = normalizeNumber(payload.quantity, 1) || 1;
  const price = normalizeNumber(payload.price, null);
  const pricingMode = normalizePricingMode(payload.pricingMode, unit);
  const inCart = Boolean(payload.inCart);
  const id =
    payload.id ||
    `item_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const row = {
    id,
    telegram_user_id: userId,
    name: String(payload.name || '').trim(),
    quantity,
    unit,
    price,
    pricing_mode: pricingMode,
    in_cart: inCart,
    created_at: Number(payload.createdAt) || Date.now(),
  };

  if (!row.name) {
    throw new Error('Item name is required');
  }

  const { data, error } = await supabase
    .from('items')
    .insert(row)
    .select()
    .single();

  if (error) throw error;
  return toFrontendItem(data);
}

export async function updateItem(userId, itemId, patch) {
  const supabase = getSupabase();
  const updateFields = {};

  if (patch.name !== undefined) {
    const trimmed = String(patch.name).trim();
    if (trimmed) updateFields.name = trimmed;
  }
  if (patch.quantity !== undefined) {
    const qty = normalizeNumber(patch.quantity, null);
    if (qty !== null && qty > 0) updateFields.quantity = qty;
  }
  if (patch.unit !== undefined) {
    updateFields.unit = normalizeUnit(patch.unit);
  }
  if (patch.price !== undefined) {
    updateFields.price =
      patch.price === null || patch.price === ''
        ? null
        : normalizeNumber(patch.price, null);
  }
  if (patch.pricingMode !== undefined) {
    updateFields.pricing_mode = patch.pricingMode === 'total' ? 'total' : 'unit';
  }
  if (patch.inCart !== undefined) {
    updateFields.in_cart = Boolean(patch.inCart);
  }

  const { data, error } = await supabase
    .from('items')
    .update(updateFields)
    .eq('id', itemId)
    .eq('telegram_user_id', userId)
    .select()
    .single();

  if (error) throw error;
  return toFrontendItem(data);
}

export async function deleteItem(userId, itemId) {
  const supabase = getSupabase();
  const { error } = await supabase
    .from('items')
    .delete()
    .eq('id', itemId)
    .eq('telegram_user_id', userId);

  if (error) throw error;
  return true;
}

export async function resetPrices(userId) {
  const supabase = getSupabase();
  const { error } = await supabase
    .from('items')
    .update({ in_cart: false, price: null })
    .eq('telegram_user_id', userId);

  if (error) throw error;
  return listItems(userId);
}

export async function clearAll(userId) {
  const supabase = getSupabase();
  const { error } = await supabase
    .from('items')
    .delete()
    .eq('telegram_user_id', userId);

  if (error) throw error;
  return [];
}

export async function findItemByIdOrName(userId, { id, name }) {
  const items = await listItems(userId);
  if (id) {
    const byId = items.find((i) => i.id === id);
    if (byId) return byId;
  }
  if (!name) return null;

  const query = String(name).trim().toLowerCase();
  if (!query) return null;

  const exact = items.find((i) => i.name.toLowerCase() === query);
  if (exact) return exact;

  const starts = items.find((i) => i.name.toLowerCase().startsWith(query));
  if (starts) return starts;

  return (
    items.find(
      (i) =>
        i.name.toLowerCase().includes(query) ||
        query.includes(i.name.toLowerCase())
    ) || null
  );
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatMoney(amount, currency = '₽') {
  const formatted = new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount || 0);
  return `${formatted} ${currency}`;
}

export function formatCartText(items, currency = '₽') {
  if (!items.length) {
    return '🛒 Список покупок пока пуст.\n\nНапишите или надиктуйте, что нужно купить — например:\n«Добавь молоко 2 л, хлеб и бананы 1.5 кг»';
  }

  const pending = items.filter((i) => !i.inCart);
  const inCart = items.filter((i) => i.inCart);
  const summary = getCartSummary(items);

  const lines = [];

  if (pending.length) {
    lines.push('📝 <b>Надо купить:</b>');
    for (const item of pending) {
      const priceHint =
        item.price && item.price > 0
          ? ` — ~${formatMoney(getItemSubtotal(item), currency)}`
          : '';
      lines.push(`• ${escapeHtml(item.name)} (${item.quantity} ${escapeHtml(item.unit)})${priceHint}`);
    }
  }

  if (inCart.length) {
    if (lines.length) lines.push('');
    lines.push('✅ <b>В корзине:</b>');
    for (const item of inCart) {
      const sub = getItemSubtotal(item);
      const pricePart =
        item.price && item.price > 0
          ? item.pricingMode === 'total'
            ? ` — ${formatMoney(sub, currency)} (за всё)`
            : ` — ${item.quantity} ${escapeHtml(item.unit)} × ${formatMoney(item.price, currency)} = <b>${formatMoney(sub, currency)}</b>`
          : ' — цена не указана';
      lines.push(`• ${escapeHtml(item.name)}${pricePart}`);
    }
  }

  lines.push('');
  lines.push(
    `📊 В корзине: <b>${summary.inCartCount} из ${summary.totalItems}</b> | Итого: <b>${formatMoney(summary.cartTotal, currency)}</b>`
  );

  return lines.join('\n');
}
