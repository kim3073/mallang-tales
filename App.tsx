import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Image, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { StatusBar, setStatusBarHidden } from 'expo-status-bar';
import * as NavigationBar from 'expo-navigation-bar';
import { WebView as RNWebView, WebViewMessageEvent } from 'react-native-webview';

// react-native-webview's class types predate React 19.3's JSX types; use it through a typed alias
const WebView = RNWebView as unknown as React.ComponentType<any>;
import { ErrorCode, useIAP, type Purchase } from 'expo-iap';
import { installWww } from './src/www';
import { loadEntitlements, signIn, supabase, usePick, verifyPurchase } from './src/supabase';
import { ADMIN_EMAIL, PRODUCTS, STATE_KEY } from './src/config';

type PageState = {
  user: string | null;
  own: string[];
  picks: number;
  sub: boolean;
  prices?: { one?: string; set?: string; sub?: string };
};

const PAPER = '#F6ECDC';

export default function App() {
  const web = useRef<RNWebView>(null);
  const canBack = useRef(false);
  const pendingBook = useRef<string | null>(null);
  const [uri, setUri] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [state, setState] = useState<PageState>({ user: null, own: [], picks: 0, sub: false });
  const stateRef = useRef(state);
  stateRef.current = state;
  // 관리자 계정은 폴드를 펼쳐도 일반 폰(9:19.5) 화면 비율로 보여서 기본 위치를 일반 폰 기준으로 맞출 수 있게 함
  const [adminView, setAdminView] = useState(false);
  const win = useWindowDimensions();

  // ---- push state into the page (shelf reads it, story pages read the saved copy) ----
  const push = useCallback((st: PageState, ev?: string) => {
    const js = `(function(){try{var K=${JSON.stringify(STATE_KEY)};var S=JSON.parse(localStorage.getItem(K)||'{}');
      var n=${JSON.stringify(st)};S.user=n.user;S.own=n.own;S.picks=n.picks;S.sub=n.sub;localStorage.setItem(K,JSON.stringify(S));
      if(window.__mtState)window.__mtState(n,${JSON.stringify(ev || '')});}catch(e){}})();true;`;
    web.current?.injectJavaScript(js);
  }, []);

  const refresh = useCallback(
    async (ev?: string) => {
      const { data } = await supabase.auth.getSession();
      const ent = await loadEntitlements();
      const user = (data.session?.user?.app_metadata?.provider as string) || (data.session ? 'user' : null);
      setAdminView((data.session?.user?.email || '').toLowerCase() === ADMIN_EMAIL);
      const next = { ...stateRef.current, user, ...ent };
      setState(next);
      push(next, ev);
    },
    [push],
  );

  // ---- Google Play billing ----
  const { connected, products, subscriptions, fetchProducts, requestPurchase, finishTransaction } = useIAP({
    onPurchaseSuccess: async (p: Purchase) => {
      const token = (p as any).purchaseToken || (p as any).purchaseTokenAndroid;
      const kind = p.productId === PRODUCTS.sub ? 'sub' : p.productId === PRODUCTS.pick10 ? 'pick10' : 'book';
      const ok = token
        ? await verifyPurchase({ productId: p.productId, purchaseToken: token, kind, bookId: pendingBook.current || undefined })
        : false;
      if (ok) {
        await finishTransaction({ purchase: p, isConsumable: kind !== 'sub' });
        if (kind !== 'pick10') pendingBook.current = null;
        await refresh('bought');
      }
    },
    onPurchaseError: (e) => {
      if (e.code !== ErrorCode.UserCancelled) console.warn('purchase error', e.message);
    },
  });

  useEffect(() => {
    if (!connected) return;
    fetchProducts({ skus: [PRODUCTS.book, PRODUCTS.pick10], type: 'in-app' }).catch(() => {});
    fetchProducts({ skus: [PRODUCTS.sub], type: 'subs' }).catch(() => {});
  }, [connected]);

  useEffect(() => {
    const one = products.find((x) => x.id === PRODUCTS.book)?.displayPrice;
    const set = products.find((x) => x.id === PRODUCTS.pick10)?.displayPrice;
    const sub = subscriptions.find((x) => x.id === PRODUCTS.sub)?.displayPrice;
    if (!one && !set && !sub) return;
    const next = { ...stateRef.current, prices: { one, set, sub } };
    setState(next);
    push(next);
  }, [products, subscriptions]);

  const buy = async (kind: string, book?: string) => {
    if (kind === 'pick') {
      if (book && (await usePick(book))) await refresh('bought');
      return;
    }
    if (kind === 'sub') {
      const s = subscriptions.find((x) => x.id === PRODUCTS.sub);
      const offers = ((s as any)?.subscriptionOfferDetailsAndroid || []).map((o: any) => ({ sku: PRODUCTS.sub, offerToken: o.offerToken }));
      await requestPurchase({ request: { google: { skus: [PRODUCTS.sub], subscriptionOffers: offers } }, type: 'subs' }).catch(() => {});
      return;
    }
    // 'one' buys this book; 'set' buys 10 picks and then uses one on this book
    pendingBook.current = book || null;
    const sku = kind === 'set' ? PRODUCTS.pick10 : PRODUCTS.book;
    await requestPurchase({ request: { google: { skus: [sku] } }, type: 'in-app' }).catch(() => {});
  };

  // after a 10-pick purchase, open the book that was tapped
  useEffect(() => {
    const b = pendingBook.current;
    if (b && state.picks > 0 && !state.own.includes(b)) {
      usePick(b).then((ok) => {
        if (ok) refresh('bought');
      });
      pendingBook.current = null;
    }
  }, [state.picks]);

  // ---- default part positions kept on the server; the admin account can overwrite them ----
  const js = (code: string) => web.current?.injectJavaScript(`try{${code}}catch(e){}true;`);
  const isAdmin = async () => {
    const { data } = await supabase.auth.getSession();
    return (data.session?.user?.email || '').toLowerCase() === ADMIN_EMAIL;
  };
  const sendDefaults = async (story?: string) => {
    if (typeof story !== 'string' || !/^[a-z0-9_]+$/.test(story)) return;
    const { data } = await supabase.from('default_layouts').select('id,items').eq('story', story);
    if (data && data.length) {
      const map: Record<string, unknown> = {};
      data.forEach((r: { id: string; items: unknown }) => (map[r.id] = r.items));
      js(`window.__mtDefs&&window.__mtDefs(${JSON.stringify(map)})`);
    }
    if (await isAdmin()) js('window.__mtAdmin&&window.__mtAdmin(true)');
  };
  const saveDefault = async (m: { id?: string; story?: string; page?: number; items?: unknown }) => {
    const okShape = typeof m.id === 'string' && /^[a-z0-9_]+_p\d{2}$/.test(m.id) && typeof m.story === 'string' && Array.isArray(m.items);
    let ok = false;
    if (okShape && (await isAdmin())) {
      const { error } = await supabase
        .from('default_layouts')
        .upsert({ id: m.id, story: m.story, page: m.page, items: m.items, updated_at: new Date().toISOString() });
      ok = !error;
    }
    js(`window.__mtDefSaved&&window.__mtDefSaved(${ok},${JSON.stringify(m.id || '')},${JSON.stringify(ok ? m.items : null)})`);
  };

  // ---- messages from the page ----
  const onMessage = async (e: WebViewMessageEvent) => {
    let m: any;
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (m.t === 'ready') push(stateRef.current);
    else if (m.t === 'login') {
      if (await signIn(m.provider)) await refresh('login');
    } else if (m.t === 'buy') await buy(m.kind, m.book);
    else if (m.t === 'getdefs') await sendDefaults(m.story);
    else if (m.t === 'savedef') await saveDefault(m);
    else if (m.t === 'fullscreen') {
      setStatusBarHidden(!!m.on, 'fade');
      NavigationBar.setVisibilityAsync(m.on ? 'hidden' : 'visible').catch(() => {});
    }
  };

  // ---- startup: copy pages, sign-in state ----
  useEffect(() => {
    installWww((n, t) => setProgress(t ? n / t : 1))
      .then(setUri)
      .catch(() => setUri(null));
    refresh();
    const sub = supabase.auth.onAuthStateChange(() => refresh());
    return () => sub.data.subscription.unsubscribe();
  }, []);

  // Android back: go back a page inside the app, otherwise leave
  useEffect(() => {
    const h = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canBack.current) {
        web.current?.goBack();
        return true;
      }
      return false;
    });
    return () => h.remove();
  }, []);

  // stop narration when the app goes to the background
  useEffect(() => {
    const s = AppState.addEventListener('change', (st) => {
      if (st !== 'active')
        web.current?.injectJavaScript(
          `try{window.VO&&VO.pause();document.querySelectorAll('audio').forEach(function(a){a.pause()})}catch(e){}true;`,
        );
    });
    return () => s.remove();
  }, []);

  if (!uri) {
    return (
      <View style={styles.boot}>
        <StatusBar style="dark" />
        <Image source={require('./assets/icon.png')} style={styles.logo} />
        <ActivityIndicator color="#E0895C" />
        {progress > 0 && progress < 1 ? <Text style={styles.pct}>{Math.round(progress * 100)}%</Text> : null}
      </View>
    );
  }

  return (
    <View style={[styles.root, adminView && win.width / win.height > 0.5 ? styles.phoneOuter : null]}>
      <StatusBar style="dark" />
      <WebView
        ref={web}
        source={{ uri }}
        originWhitelist={['*']}
        allowFileAccess
        allowFileAccessFromFileURLs
        allowingReadAccessToURL={uri.replace(/index\.html$/, '')}
        domStorageEnabled
        javaScriptEnabled
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        overScrollMode="never"
        textZoom={100}
        style={adminView && win.width / win.height > 0.5 ? [styles.root, { width: Math.round((win.height * 9) / 19.5), flex: 1, alignSelf: 'center' }] : styles.root}
        containerStyle={adminView && win.width / win.height > 0.5 ? { flex: 1, width: Math.round((win.height * 9) / 19.5), alignSelf: 'center' } : undefined}
        onMessage={onMessage}
        onNavigationStateChange={(n: { canGoBack: boolean }) => (canBack.current = n.canGoBack)}
        onLoadEnd={() => push(stateRef.current)}
        onShouldStartLoadWithRequest={(r: { url: string }) => r.url.startsWith('file://') || r.url === 'about:blank'}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PAPER },
  boot: { flex: 1, backgroundColor: PAPER, alignItems: 'center', justifyContent: 'center', gap: 16 },
  logo: { width: 120, height: 120, borderRadius: 28 },
  pct: { color: '#7A5A45', fontSize: 14 },
  phoneOuter: { backgroundColor: '#2b211b', alignItems: 'center' },
});
