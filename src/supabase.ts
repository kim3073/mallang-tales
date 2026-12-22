import 'react-native-url-polyfill/auto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import { SUPABASE_KEY, SUPABASE_URL } from './config';

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { storage: AsyncStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false, flowType: 'pkce' },
});

WebBrowser.maybeCompleteAuthSession();

/** Google / Kakao / Naver sign-in in the system browser. Returns true when signed in. */
export async function signIn(provider: 'google' | 'kakao' | 'naver'): Promise<boolean> {
  const redirectTo = Linking.createURL('auth');
  if (provider === 'naver') return signInNaver(redirectTo);
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo, skipBrowserRedirect: true },
  });
  if (error || !data?.url) return false;
  const res = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (res.type !== 'success') return false;
  const code = new URL(res.url).searchParams.get('code');
  if (!code) return false;
  const { error: e2 } = await supabase.auth.exchangeCodeForSession(code);
  return !e2;
}

/** Supabase has no built-in Naver provider: the naver-auth function does the Naver login and
 *  hands back a one-time token, which we trade for a normal Supabase session. */
async function signInNaver(redirectTo: string): Promise<boolean> {
  const start = `${SUPABASE_URL}/functions/v1/naver-auth?redirect=${encodeURIComponent(redirectTo)}`;
  const res = await WebBrowser.openAuthSessionAsync(start, redirectTo);
  if (res.type !== 'success') return false;
  const tokenHash = new URL(res.url).searchParams.get('naver');
  if (!tokenHash) return false;
  const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' });
  return !error;
}

export type Entitlements = { own: string[]; picks: number; sub: boolean; subUntil: string | null };

export async function loadEntitlements(): Promise<Entitlements> {
  const { data: s } = await supabase.auth.getSession();
  if (!s.session) return { own: [], picks: 0, sub: false, subUntil: null };
  const [u, p, sb] = await Promise.all([
    supabase.from('unlocks').select('book_id'),
    supabase.rpc('picks_left'),
    supabase.from('subscriptions').select('expires_at').maybeSingle(),
  ]);
  return {
    own: (u.data || []).map((r: { book_id: string }) => r.book_id),
    picks: typeof p.data === 'number' ? p.data : 0,
    sub: !!sb.data && new Date(sb.data.expires_at).getTime() > Date.now(),
    subUntil: sb.data ? sb.data.expires_at : null,
  };
}

export async function usePick(bookId: string): Promise<boolean> {
  const { error } = await supabase.rpc('use_pick', { p_book_id: bookId });
  return !error;
}

/** Ask the server to check a Google Play purchase and record it. */
export async function verifyPurchase(body: {
  productId: string;
  purchaseToken: string;
  kind: 'book' | 'pick10' | 'sub';
  bookId?: string;
}): Promise<boolean> {
  const { data, error } = await supabase.functions.invoke('verify-purchase', { body });
  return !error && !!data?.ok;
}
