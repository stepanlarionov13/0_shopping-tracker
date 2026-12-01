import { GoogleGenAI, Type } from '@google/genai';
import {
  addItem,
  clearAll,
  deleteItem,
  findItemByIdOrName,
  getCartSummary,
  getItemSubtotal,
  listItems,
  resetPrices,
  updateItem,
} from './supabase.js';

const DEFAULT_MODEL = 'gemini-3.8-flash';
const FALLBACK_MODEL = 'gemini-flash-latest';
const MAX_TOOL_STEPS = 5;

const shoppingTools = [
  {
    name: 'add_items',
    description:
      'Add one or more new items to the shopping list. Use in_cart=true when the user already took/bought the item or gave its store price, and in_cart=false when planning ahead.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING, description: 'Product name' },
              quantity: {
                type: Type.NUMBER,
                description: 'Quantity or weight (default 1)',
              },
              unit: {
                type: Type.STRING,
                description: 'Allowed units: шт, кг, г, л, упак',
              },
              price: {
                type: Type.NUMBER,
                description: 'Price if known (omit or null if unknown)',
              },
              pricing_mode: {
                type: Type.STRING,
                description:
                  '"unit" if price is per 1 unit/kg/l; "total" if price is the total for the whole weight/package (e.g. deli/meat sticker)',
              },
              in_cart: {
                type: Type.BOOLEAN,
                description: 'true if already in cart, false if planned to buy',
              },
            },
            required: ['name'],
          },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'mark_in_cart',
    description:
      'Mark existing planned item(s) as already in cart (bought) and optionally set price/quantity/pricing_mode. If an item is not found in the list, it will be added directly to the cart.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        updates: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING, description: 'Existing item id if known' },
              name: { type: Type.STRING, description: 'Item name to match' },
              price: { type: Type.NUMBER, description: 'Price observed in store' },
              quantity: { type: Type.NUMBER, description: 'Updated quantity/weight' },
              unit: { type: Type.STRING, description: 'Updated unit: шт, кг, г, л, упак' },
              pricing_mode: {
                type: Type.STRING,
                description: '"unit" (price × qty) or "total" (fixed sticker sum)',
              },
            },
            required: ['name'],
          },
        },
      },
      required: ['updates'],
    },
  },
  {
    name: 'uncheck_items',
    description: 'Move item(s) out of the cart back to the "to buy" list.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        names: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Names of items to uncheck',
        },
      },
      required: ['names'],
    },
  },
  {
    name: 'update_item',
    description: 'Update fields of an existing item (name, quantity, unit, price, pricing_mode, in_cart).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Current item name to match' },
        new_name: { type: Type.STRING, description: 'New item name if renaming' },
        quantity: { type: Type.NUMBER },
        unit: { type: Type.STRING, description: 'шт, кг, г, л, упак' },
        price: { type: Type.NUMBER },
        pricing_mode: { type: Type.STRING, description: '"unit" or "total"' },
        in_cart: { type: Type.BOOLEAN },
      },
      required: ['name'],
    },
  },
  {
    name: 'remove_items',
    description: 'Delete one or more items from the shopping list completely.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        names: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Item names to delete',
        },
      },
      required: ['names'],
    },
  },
  {
    name: 'reset_prices',
    description:
      'Clear all prices and uncheck all items for a new shopping trip while keeping the list of item names.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'clear_all',
    description:
      'Delete ALL items from the shopping list. Use ONLY when the user explicitly asks to clear/erase the entire list.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        confirm: { type: Type.BOOLEAN },
      },
      required: ['confirm'],
    },
  },
  {
    name: 'get_summary',
    description: 'Fetch the current shopping list and exact calculated cart totals.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
];

async function executeTool(userId, name, args = {}) {
  switch (name) {
    case 'add_items': {
      const added = [];
      for (const raw of args.items || []) {
        const created = await addItem(userId, {
          name: raw.name,
          quantity: raw.quantity ?? 1,
          unit: raw.unit || 'шт',
          price: raw.price ?? null,
          pricingMode: raw.pricing_mode,
          inCart: Boolean(raw.in_cart),
        });
        added.push({ ...created, subtotal: getItemSubtotal(created) });
      }
      const all = await listItems(userId);
      return { added, summary: getCartSummary(all) };
    }

    case 'mark_in_cart': {
      const updated = [];
      for (const upd of args.updates || []) {
        const existing = await findItemByIdOrName(userId, {
          id: upd.id,
          name: upd.name,
        });
        if (existing) {
          const saved = await updateItem(userId, existing.id, {
            inCart: true,
            price: upd.price !== undefined ? upd.price : existing.price,
            quantity: upd.quantity !== undefined ? upd.quantity : existing.quantity,
            unit: upd.unit !== undefined ? upd.unit : existing.unit,
            pricingMode:
              upd.pricing_mode !== undefined ? upd.pricing_mode : existing.pricingMode,
          });
          updated.push({ ...saved, subtotal: getItemSubtotal(saved), action: 'checked' });
        } else {
          const created = await addItem(userId, {
            name: upd.name,
            quantity: upd.quantity ?? 1,
            unit: upd.unit || 'шт',
            price: upd.price ?? null,
            pricingMode: upd.pricing_mode,
            inCart: true,
          });
          updated.push({ ...created, subtotal: getItemSubtotal(created), action: 'added_to_cart' });
        }
      }
      const all = await listItems(userId);
      return { updated, summary: getCartSummary(all) };
    }

    case 'uncheck_items': {
      const changed = [];
      for (const itemName of args.names || []) {
        const existing = await findItemByIdOrName(userId, { name: itemName });
        if (existing) {
          const saved = await updateItem(userId, existing.id, { inCart: false });
          changed.push(saved);
        }
      }
      const all = await listItems(userId);
      return { unchecked: changed, summary: getCartSummary(all) };
    }

    case 'update_item': {
      const existing = await findItemByIdOrName(userId, { name: args.name });
      if (!existing) {
        return { error: `Item "${args.name}" not found` };
      }
      const saved = await updateItem(userId, existing.id, {
        name: args.new_name,
        quantity: args.quantity,
        unit: args.unit,
        price: args.price,
        pricingMode: args.pricing_mode,
        inCart: args.in_cart,
      });
      const all = await listItems(userId);
      return {
        updated: { ...saved, subtotal: getItemSubtotal(saved) },
        summary: getCartSummary(all),
      };
    }

    case 'remove_items': {
      const removed = [];
      for (const itemName of args.names || []) {
        const existing = await findItemByIdOrName(userId, { name: itemName });
        if (existing) {
          await deleteItem(userId, existing.id);
          removed.push(existing.name);
        }
      }
      const all = await listItems(userId);
      return { removed, summary: getCartSummary(all) };
    }

    case 'reset_prices': {
      const all = await resetPrices(userId);
      return { items: all, summary: getCartSummary(all) };
    }

    case 'clear_all': {
      if (!args.confirm) {
        return { cleared: false, reason: 'Confirmation required' };
      }
      await clearAll(userId);
      return { cleared: true, summary: getCartSummary([]) };
    }

    case 'get_summary': {
      const all = await listItems(userId);
      return {
        items: all.map((i) => ({ ...i, subtotal: getItemSubtotal(i) })),
        summary: getCartSummary(all),
      };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}

function buildSystemInstruction(currentItems) {
  const summary = getCartSummary(currentItems);
  const compactItems = currentItems.map((i) => ({
    id: i.id,
    name: i.name,
    quantity: i.quantity,
    unit: i.unit,
    price: i.price,
    pricing_mode: i.pricingMode,
    in_cart: i.inCart,
    subtotal: getItemSubtotal(i),
  }));

  return `Ты — умный и дружелюбный ИИ-ассистент для покупок в магазине («Мой Чек»).
Ты помогаешь пользователю прямо в торговом зале: добавляешь товары в список, отмечаешь купленное, записываешь цены и считаешь итоговую сумму корзины.

ТЕКУЩИЙ СПИСОК ПОКУПОК ПОЛЬЗОВАТЕЛЯ:
${JSON.stringify({ summary, items: compactItems })}

ПРАВИЛА РАБОТЫ:
1. Понимай свободный текст, голосовые сообщения и фото ценников / наклеек с весов на русском, английском или черногорском.
2. Если пользователь просто просит добавить товар («добавь хлеб», «надо купить 2 л молока») — используй add_items с in_cart=false.
3. Если пользователь говорит, что уже взял/купил товар («взял молоко по 90», «сыр 300г за 420 уже в корзине», «вычеркни хлеб за 55») — используй mark_in_cart (если товар уже в списке, НЕ создавай дубликат).
4. КРИТИЧЕСКИ ВАЖНО про режим расчёта цены (pricing_mode):
   - "total": когда указана итоговая цена за весь вес/упаковку целиком (например: «фарш 650 г за 389», «сыр 300 г на 420 р», или весовая наклейка на фото, где уже напечатана конечная сумма за кусок). Подсказка: для граммов (г) почти всегда подходит "total".
   - "unit": когда указана цена за 1 штуку, 1 кг, 1 литр или 1 упаковку (например: «молоко 2 л по 89.90», «3 шоколадки по 80», «бананы 1.4 кг по 140 за кг»).
5. Никогда не придумывай итоговые суммы сам — всегда бери точные числа из summary, который возвращают инструменты.
6. Если пользователь прислал фото ценника или весового стикера, извлеки название, вес/количество, единицу и цену. Если не уверен, что это — кратко уточни, но если ценник/стикер читается чётко, сразу добавь в корзину (in_cart=true).
7. Отвечай кратко, по делу, с эмодзи для наглядности (в магазине смотрят на экран на ходу). В конце всегда показывай короткий итог: «🛒 В корзине: X из Y | Итого: Z ₽» (или «Список пуст»).`;
}

async function createChatWithFallback(ai, modelName, systemInstruction) {
  return ai.chats.create({
    model: modelName,
    config: {
      systemInstruction,
      tools: [{ functionDeclarations: shoppingTools }],
    },
  });
}

/**
 * Runs the Gemini AI shopping agent for a user message (text, voice, or photo).
 */
export async function runShoppingAgent(userId, messageParts) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is missing');
  }

  const ai = new GoogleGenAI({ apiKey });
  const currentItems = await listItems(userId);
  const systemInstruction = buildSystemInstruction(currentItems);

  const primaryModel = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  let chat = await createChatWithFallback(ai, primaryModel, systemInstruction);

  let response;
  try {
    response = await chat.sendMessage({ message: messageParts });
  } catch (err) {
    const status = err?.status || err?.code;
    if ((status === 404 || String(err?.message || '').includes('not found')) && primaryModel !== FALLBACK_MODEL) {
      chat = await createChatWithFallback(ai, FALLBACK_MODEL, systemInstruction);
      response = await chat.sendMessage({ message: messageParts });
    } else {
      throw err;
    }
  }

  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    const calls = response.functionCalls;
    if (!calls || calls.length === 0) break;

    const toolResponses = [];
    for (const call of calls) {
      let result;
      try {
        result = await executeTool(userId, call.name, call.args || {});
      } catch (toolErr) {
        console.error(`Tool ${call.name} failed:`, toolErr);
        result = { error: toolErr.message || 'Tool execution failed' };
      }

      toolResponses.push({
        functionResponse: {
          name: call.name,
          response: { result },
        },
      });
    }

    response = await chat.sendMessage({ message: toolResponses });
  }

  return response.text?.trim() || 'Готово! Проверьте список командой /list.';
}
