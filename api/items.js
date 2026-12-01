import { authenticateRequest } from '../lib/auth.js';
import {
  addItem,
  clearAll,
  deleteItem,
  listItems,
  resetPrices,
  updateItem,
} from '../lib/supabase.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, X-Telegram-Init-Data, X-Web-Sync-Token',
};

function jsonResponse(data, status = 200) {
  return Response.json(data, { status, headers: CORS_HEADERS });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(request) {
  const userId = authenticateRequest(request);
  if (!userId) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  try {
    const items = await listItems(userId);
    return jsonResponse({ userId, items });
  } catch (err) {
    console.error('GET /api/items error:', err);
    return jsonResponse({ error: err.message }, 500);
  }
}

export async function POST(request) {
  const userId = authenticateRequest(request);
  if (!userId) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  try {
    const body = await request.json();

    if (body.action === 'reset_prices') {
      const items = await resetPrices(userId);
      return jsonResponse({ items });
    }

    if (body.action === 'clear_all') {
      const items = await clearAll(userId);
      return jsonResponse({ items });
    }

    if (body.action === 'load_samples' && Array.isArray(body.items)) {
      const created = [];
      for (const sample of body.items) {
        const item = await addItem(userId, {
          ...sample,
          id: sample.id || `item_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
        created.push(item);
      }
      const items = await listItems(userId);
      return jsonResponse({ items, created });
    }

    const item = await addItem(userId, body);
    return jsonResponse({ item }, 201);
  } catch (err) {
    console.error('POST /api/items error:', err);
    return jsonResponse({ error: err.message }, 400);
  }
}

export async function PATCH(request) {
  const userId = authenticateRequest(request);
  if (!userId) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  try {
    const body = await request.json();
    if (!body.id) {
      return jsonResponse({ error: 'Item id is required' }, 400);
    }
    const item = await updateItem(userId, body.id, body);
    return jsonResponse({ item });
  } catch (err) {
    console.error('PATCH /api/items error:', err);
    return jsonResponse({ error: err.message }, 400);
  }
}

export async function DELETE(request) {
  const userId = authenticateRequest(request);
  if (!userId) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  try {
    const url = new URL(request.url);
    let id = url.searchParams.get('id');
    if (!id) {
      const body = await request.json().catch(() => ({}));
      id = body.id;
    }
    if (!id) {
      return jsonResponse({ error: 'Item id is required' }, 400);
    }
    await deleteItem(userId, id);
    return jsonResponse({ ok: true, id });
  } catch (err) {
    console.error('DELETE /api/items error:', err);
    return jsonResponse({ error: err.message }, 500);
  }
}
