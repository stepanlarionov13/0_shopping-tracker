import { Bot, InlineKeyboard, webhookCallback } from 'grammy';
import { runShoppingAgent } from '../lib/agent.js';
import { createSyncToken } from '../lib/auth.js';
import {
  clearAll,
  formatCartText,
  formatMoney,
  getCartSummary,
  getItemSubtotal,
  listItems,
  resetPrices,
  updateItem,
} from '../lib/supabase.js';

const MAX_INLINE_CHECK_ITEMS = 6;

function getWebAppBaseUrl(requestHost) {
  if (process.env.WEB_APP_URL) {
    return process.env.WEB_APP_URL.replace(/\/+$/, '');
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (requestHost) {
    return `https://${requestHost}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return null;
}

function buildListKeyboard(items, baseUrl) {
  const kb = new InlineKeyboard();
  const pending = items.filter((i) => !i.inCart).slice(0, MAX_INLINE_CHECK_ITEMS);

  for (const item of pending) {
    const label = `✅ ${item.name} (${item.quantity} ${item.unit})`;
    kb.text(label.slice(0, 48), `check:${item.id}`).row();
  }

  kb.text('🔄 Обновить', 'list').text('💰 Итог', 'total');
  if (items.length > 0) {
    kb.row().text('🧹 Сбросить цены', 'reset_ask');
  }
  if (baseUrl) {
    kb.row().webApp('📱 Открыть «Мой Чек»', baseUrl);
  }
  return kb;
}

function buildStartKeyboard(baseUrl) {
  const kb = new InlineKeyboard();
  if (baseUrl) {
    kb.webApp('📱 Открыть «Мой Чек»', baseUrl).row();
  }
  kb.text('📋 Мой список', 'list').text('💰 Итог корзины', 'total');
  return kb;
}

async function downloadTelegramFileBase64(bot, fileId) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const file = await bot.api.getFile(fileId);
  if (!file.file_path) {
    throw new Error('Telegram file_path is empty');
  }
  const fileUrl = `https://api.telegram.org/file/bot${token}/${file.file_path}`;
  const res = await fetch(fileUrl);
  if (!res.ok) {
    throw new Error(`Failed to download file from Telegram: ${res.status}`);
  }
  const arrayBuffer = await res.arrayBuffer();
  return Buffer.from(arrayBuffer).toString('base64');
}

function createBot(requestHost) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is missing');
  }

  const bot = new Bot(token);
  const baseUrl = getWebAppBaseUrl(requestHost);

  bot.command('start', async (ctx) => {
    const welcome = [
      '👋 Привет! Я умный ИИ-помощник сервиса <b>«Мой Чек»</b>.',
      '',
      'В магазине больше не нужно открывать сайт и тыкать в мелкие поля. Просто пиши, диктуй или присылай фото:',
      '• <b>«Добавь молоко 2 л, хлеб и яйца»</b> — запишу в список.',
      '• <b>«Взял молоко по 89.90»</b> — отмечу в корзине и посчитаю.',
      '• <b>«Фарш 650 г за 389»</b> — сам пойму, что это цена за всю упаковку.',
      '• 🎙 <b>Голосовое сообщение</b> — надиктуй покупки на ходу.',
      '• 📸 <b>Фото ценника или стикера с весов</b> — считаю цену и вес.',
      '',
      'Команды: /list — список, /total — итог, /web — ссылка для браузера, /reset — сбросить цены.',
    ].join('\n');

    await ctx.reply(welcome, {
      parse_mode: 'HTML',
      reply_markup: buildStartKeyboard(baseUrl),
    });
  });

  bot.command('list', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    const items = await listItems(userId);
    await ctx.reply(formatCartText(items), {
      parse_mode: 'HTML',
      reply_markup: buildListKeyboard(items, baseUrl),
    });
  });

  bot.command('total', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    const items = await listItems(userId);
    const summary = getCartSummary(items);
    await ctx.reply(
      `🛒 В корзине: <b>${summary.inCartCount} из ${summary.totalItems}</b>\n⏳ Осталось взять: <b>${summary.pendingCount}</b>\n💰 Итого к оплате: <b>${formatMoney(summary.cartTotal)}</b>`,
      {
        parse_mode: 'HTML',
        reply_markup: buildStartKeyboard(baseUrl),
      }
    );
  });

  bot.command('web', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    if (!baseUrl) {
      await ctx.reply('Не удалось определить адрес сайта.');
      return;
    }
    const syncToken = createSyncToken(userId);
    const syncUrl = `${baseUrl}/?sync=${encodeURIComponent(syncToken)}`;
    await ctx.reply(
      `🌐 Ваша личная ссылка для обычного браузера (телефон или компьютер):\n${syncUrl}\n\nОткройте её один раз — браузер запомнит привязку и будет показывать ваш общий список с ботом.`,
      { link_preview_options: { is_disabled: true } }
    );
  });

  bot.command('reset', async (ctx) => {
    const kb = new InlineKeyboard()
      .text('✅ Да, сбросить цены', 'reset_confirm')
      .text('Отмена', 'list');
    await ctx.reply(
      'Сбросить галочки «В корзине» и цены? Названия товаров останутся для следующего похода.',
      { reply_markup: kb }
    );
  });

  bot.callbackQuery('list', async (ctx) => {
    await ctx.answerCallbackQuery();
    const userId = ctx.from?.id;
    if (!userId) return;
    const items = await listItems(userId);
    await ctx.editMessageText(formatCartText(items), {
      parse_mode: 'HTML',
      reply_markup: buildListKeyboard(items, baseUrl),
    });
  });

  bot.callbackQuery('total', async (ctx) => {
    await ctx.answerCallbackQuery();
    const userId = ctx.from?.id;
    if (!userId) return;
    const items = await listItems(userId);
    const summary = getCartSummary(items);
    await ctx.reply(
      `🛒 В корзине: <b>${summary.inCartCount} из ${summary.totalItems}</b>\n💰 Итого к оплате: <b>${formatMoney(summary.cartTotal)}</b>`,
      { parse_mode: 'HTML', reply_markup: buildStartKeyboard(baseUrl) }
    );
  });

  bot.callbackQuery('reset_ask', async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard()
      .text('✅ Да, сбросить цены', 'reset_confirm')
      .text('Отмена', 'list');
    await ctx.editMessageText(
      'Сбросить галочки «В корзине» и цены? Список товаров сохранится.',
      { reply_markup: kb }
    );
  });

  bot.callbackQuery('reset_confirm', async (ctx) => {
    await ctx.answerCallbackQuery('Цены сброшены');
    const userId = ctx.from?.id;
    if (!userId) return;
    const items = await resetPrices(userId);
    await ctx.editMessageText(formatCartText(items), {
      parse_mode: 'HTML',
      reply_markup: buildListKeyboard(items, baseUrl),
    });
  });

  bot.callbackQuery('clear_confirm', async (ctx) => {
    await ctx.answerCallbackQuery('Список очищен');
    const userId = ctx.from?.id;
    if (!userId) return;
    await clearAll(userId);
    await ctx.editMessageText(formatCartText([]), {
      parse_mode: 'HTML',
      reply_markup: buildListKeyboard([], baseUrl),
    });
  });

  bot.callbackQuery(/^check:(.+)$/, async (ctx) => {
    const itemId = ctx.match[1];
    const userId = ctx.from?.id;
    if (!userId) return;
    try {
      const updated = await updateItem(userId, itemId, { inCart: true });
      const sub = getItemSubtotal(updated);
      await ctx.answerCallbackQuery(
        sub > 0 ? `В корзине (${formatMoney(sub)})` : 'Отмечено в корзине'
      );
    } catch (err) {
      console.error('Callback check failed:', err);
      await ctx.answerCallbackQuery('Не удалось обновить товар');
    }
    const items = await listItems(userId);
    await ctx.editMessageText(formatCartText(items), {
      parse_mode: 'HTML',
      reply_markup: buildListKeyboard(items, baseUrl),
    });
  });

  bot.on('message:text', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    await ctx.replyWithChatAction('typing');
    try {
      const reply = await runShoppingAgent(userId, [{ text: ctx.message.text }]);
      await ctx.reply(reply, { reply_markup: buildStartKeyboard(baseUrl) });
    } catch (err) {
      console.error('Agent text error:', err);
      await ctx.reply(
        '⚠️ Не получилось обработать запрос через ИИ. Попробуйте ещё раз или откройте список командой /list.'
      );
    }
  });

  bot.on('message:voice', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    await ctx.replyWithChatAction('typing');
    try {
      const base64Audio = await downloadTelegramFileBase64(
        bot,
        ctx.message.voice.file_id
      );
      const mimeType = ctx.message.voice.mime_type || 'audio/ogg';
      const reply = await runShoppingAgent(userId, [
        {
          text: 'Пользователь прислал голосовое сообщение в магазине. Пойми, что он сказал, и обнови его список покупок.',
        },
        { inlineData: { mimeType, data: base64Audio } },
      ]);
      await ctx.reply(reply, { reply_markup: buildStartKeyboard(baseUrl) });
    } catch (err) {
      console.error('Agent voice error:', err);
      await ctx.reply(
        '⚠️ Не удалось распознать голосовое сообщение. Попробуйте сказать чуть чётче или написать текстом.'
      );
    }
  });

  bot.on('message:photo', async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    await ctx.replyWithChatAction('typing');
    try {
      const photos = ctx.message.photo;
      const largest = photos[photos.length - 1];
      const base64Image = await downloadTelegramFileBase64(bot, largest.file_id);
      const caption = ctx.message.caption
        ? `Комментарий пользователя к фото: "${ctx.message.caption}".`
        : 'Пользователь прислал фото ценника или весовой наклейки в магазине.';

      const reply = await runShoppingAgent(userId, [
        {
          text: `${caption} Извлеки название товара, количество/вес, единицу измерения и цену (обрати внимание, это цена за 1 ед. или итоговая сумма на весовом стикере) и добавь/отметь товар в корзине.`,
        },
        { inlineData: { mimeType: 'image/jpeg', data: base64Image } },
      ]);
      await ctx.reply(reply, { reply_markup: buildStartKeyboard(baseUrl) });
    } catch (err) {
      console.error('Agent photo error:', err);
      await ctx.reply(
        '⚠️ Не удалось распознать фото. Попробуйте сфотографировать ценник поближе или написать цену текстом.'
      );
    }
  });

  return bot;
}

export async function GET(request) {
  const url = new URL(request.url);
  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (url.searchParams.get('setWebhook') === '1') {
    if (!token) {
      return Response.json(
        { ok: false, error: 'TELEGRAM_BOT_TOKEN is not set in Vercel' },
        { status: 500 }
      );
    }
    const webhookUrl = `${url.origin}/api/bot`;
    const tgRes = await fetch(
      `https://api.telegram.org/bot${token}/setWebhook`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: webhookUrl }),
      }
    );
    const tgData = await tgRes.json();
    return Response.json({
      ok: Boolean(tgData.ok),
      webhookUrl,
      telegram: tgData,
    });
  }

  return Response.json({
    ok: true,
    service: 'Мой Чек Telegram Bot',
    configured: {
      telegram: Boolean(token),
      gemini: Boolean(process.env.GEMINI_API_KEY),
      supabase: Boolean(
        process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
      ),
    },
  });
}

export async function POST(request) {
  try {
    const host = request.headers.get('host');
    const bot = createBot(host);
    const handler = webhookCallback(bot, 'std/http', {
      timeoutMilliseconds: 25_000,
      onTimeout: 'return',
    });
    return await handler(request);
  } catch (err) {
    console.error('Webhook POST error:', err);
    return Response.json({ ok: false, error: err.message }, { status: 500 });
  }
}
