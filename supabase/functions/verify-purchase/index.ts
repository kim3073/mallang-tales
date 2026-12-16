// Checks a Google Play purchase with Google, then records what the user now owns.
// Secret needed (Supabase dashboard → Edge Functions → Secrets): GOOGLE_SA_JSON = the Play service-account key file contents.
import { createClient } from 'npm:@supabase/supabase-js@2';

const PKG = 'com.mallangtales.app';
const BOOKS = ['deco', 'bdeco', 'gdeco', 'sdeco', 'pdeco'];
const PRODUCTS: Record<string, 'book' | 'pick10' | 'sub'> = { book_single: 'book', pick10: 'pick10', sub_monthly: 'sub' };

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });

function b64url(data: ArrayBuffer | string) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = '';
  for (const c of bytes) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function googleToken(): Promise<string> {
  const sa = JSON.parse(Deno.env.get('GOOGLE_SA_JSON') || '{}');
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/androidpublisher',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  );
  const pem = String(sa.private_key).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${claim}`));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${b64url(sig)}` }),
  });
  const t = await r.json();
  if (!t.access_token) throw new Error('google auth failed');
  return t.access_token;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: false }, 405);
  const auth = req.headers.get('Authorization') || '';
  const url = Deno.env.get('SUPABASE_URL')!;
  const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } });
  const { data: u } = await userClient.auth.getUser();
  if (!u?.user) return json({ ok: false, error: 'not signed in' }, 401);
  const uid = u.user.id;

  const { productId, purchaseToken, bookId } = await req.json().catch(() => ({}));
  const kind = PRODUCTS[productId];
  if (!kind || typeof purchaseToken !== 'string') return json({ ok: false, error: 'bad request' }, 400);
  if (kind === 'book' && !BOOKS.includes(bookId)) return json({ ok: false, error: 'bad book' }, 400);

  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: seen } = await db.from('purchases').select('user_id').eq('purchase_token', purchaseToken).maybeSingle();
  if (seen) return json({ ok: seen.user_id === uid }); // already recorded (retry after a crash)

  const tok = await googleToken();
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PKG}/purchases`;
  if (kind === 'sub') {
    const r = await fetch(`${base}/subscriptionsv2/tokens/${purchaseToken}`, { headers: { Authorization: `Bearer ${tok}` } });
    const s = await r.json();
    const ok = s.subscriptionState === 'SUBSCRIPTION_STATE_ACTIVE' || s.subscriptionState === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD';
    if (!ok) return json({ ok: false, error: 'not active' }, 402);
    const line = (s.lineItems || [])[0] || {};
    const { data: p } = await db
      .from('purchases')
      .insert({ user_id: uid, product_id: productId, kind, purchase_token: purchaseToken, order_id: s.latestOrderId, state: 'active' })
      .select('id')
      .single();
    await db.from('subscriptions').upsert({
      user_id: uid,
      product_id: productId,
      purchase_token: purchaseToken,
      expires_at: line.expiryTime,
      auto_renewing: !!line.autoRenewingPlan?.autoRenewEnabled,
    });
    return json({ ok: !!p });
  }

  const r = await fetch(`${base}/products/${productId}/tokens/${purchaseToken}`, { headers: { Authorization: `Bearer ${tok}` } });
  const g = await r.json();
  if (g.purchaseState !== 0) return json({ ok: false, error: 'not purchased' }, 402);
  const { data: p, error } = await db
    .from('purchases')
    .insert({ user_id: uid, product_id: productId, kind, book_id: kind === 'book' ? bookId : null, purchase_token: purchaseToken, order_id: g.orderId, state: 'paid' })
    .select('id')
    .single();
  if (error || !p) return json({ ok: false, error: 'save failed' }, 500);
  if (kind === 'book') await db.from('unlocks').upsert({ user_id: uid, book_id: bookId, source: 'book', purchase_id: p.id });
  return json({ ok: true });
});
