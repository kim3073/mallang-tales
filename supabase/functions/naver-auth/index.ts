// 네이버 로그인 (Supabase에는 네이버가 기본으로 없어서 직접 처리)
// 1) 앱이 GET ?redirect=mallangtales://auth 로 열면 → 네이버 로그인 화면으로 보냄
// 2) 네이버가 GET ?code=&state= 로 돌려보내면 → 이메일 확인 → Supabase 사용자 만들기/찾기
//    → 한 번 쓰는 로그인 토큰을 만들어 mallangtales://auth?naver=<토큰> 으로 앱에 돌려줌
// 3) 앱이 supabase.auth.verifyOtp({ token_hash, type: 'magiclink' }) 로 로그인 완료
import { createClient } from 'npm:@supabase/supabase-js@2';

const NAVER_ID = Deno.env.get('NAVER_CLIENT_ID') ?? '';
const NAVER_SECRET = Deno.env.get('NAVER_CLIENT_SECRET') ?? '';
const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SB_SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const SELF = `${SB_URL}/functions/v1/naver-auth`;
const APP_PREFIX = 'mallangtales://';
const enc = new TextEncoder();

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ub64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(NAVER_SECRET + SB_SERVICE), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data))));
}

// state = base64(json{r,t}).signature — 10분 동안만 유효, 앱 주소(mallangtales://)로만 돌려보냄
async function makeState(redirect: string) {
  const body = b64u(enc.encode(JSON.stringify({ r: redirect, t: Date.now(), n: crypto.randomUUID() })));
  return `${body}.${await hmac(body)}`;
}
async function readState(state: string): Promise<string | null> {
  const [body, sig] = state.split('.');
  if (!body || !sig || sig !== (await hmac(body))) return null;
  const j = JSON.parse(new TextDecoder().decode(ub64u(body)));
  if (Date.now() - j.t > 10 * 60 * 1000) return null;
  return typeof j.r === 'string' && j.r.startsWith(APP_PREFIX) ? j.r : null;
}

const back = (redirect: string, params: Record<string, string>) =>
  Response.redirect(`${redirect}${redirect.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`, 302);

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const code = u.searchParams.get('code');
  const state = u.searchParams.get('state');

  // 1) 시작
  if (!code && !state) {
    const redirect = u.searchParams.get('redirect') ?? '';
    if (!redirect.startsWith(APP_PREFIX) || !NAVER_ID) return new Response('bad request', { status: 400 });
    const q = new URLSearchParams({ response_type: 'code', client_id: NAVER_ID, redirect_uri: SELF, state: await makeState(redirect) });
    return Response.redirect(`https://nid.naver.com/oauth2.0/authorize?${q}`, 302);
  }

  // 2) 네이버에서 돌아옴
  const redirect = state ? await readState(state) : null;
  if (!redirect) return new Response('invalid state', { status: 400 });
  if (!code) return back(redirect, { naver_error: u.searchParams.get('error') ?? 'cancel' });

  try {
    const tq = new URLSearchParams({ grant_type: 'authorization_code', client_id: NAVER_ID, client_secret: NAVER_SECRET, code, state: state! });
    const tok = await (await fetch(`https://nid.naver.com/oauth2.0/token?${tq}`)).json();
    if (!tok.access_token) return back(redirect, { naver_error: 'token' });
    const me = await (await fetch('https://openapi.naver.com/v1/nid/me', { headers: { Authorization: `Bearer ${tok.access_token}` } })).json();
    const email: string | undefined = me?.response?.email;
    if (!email) return back(redirect, { naver_error: 'email' });

    const admin = createClient(SB_URL, SB_SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
    // 처음이면 사용자 만들기 (이미 있으면 그 계정으로 로그인 — 같은 이메일이면 구매 내역도 그대로)
    const { error: ce } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      app_metadata: { provider: 'naver', providers: ['naver'] },
      user_metadata: { naver_id: me.response.id },
    });
    if (ce && !/already|registered|exists/i.test(ce.message)) return back(redirect, { naver_error: 'user' });

    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email });
    if (error || !data?.properties?.hashed_token) return back(redirect, { naver_error: 'link' });
    return back(redirect, { naver: data.properties.hashed_token });
  } catch (_e) {
    return back(redirect, { naver_error: 'server' });
  }
});
