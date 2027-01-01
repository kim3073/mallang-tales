import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, BackHandler, Image, Linking, StatusBar as RNStatusBar, StyleSheet, Text, View } from 'react-native';
import { StatusBar, setStatusBarHidden } from 'expo-status-bar';
import * as NavigationBar from 'expo-navigation-bar';
import * as WebBrowser from 'expo-web-browser';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { WebView as RNWebView, WebViewMessageEvent } from 'react-native-webview';

// react-native-webview's class types predate React 19.3's JSX types; use it through a typed alias
const WebView = RNWebView as unknown as React.ComponentType<any>;
import { ErrorCode, useIAP, type Purchase } from 'expo-iap';
import { installWww, WWW_DIR } from './src/www';
import { loadEntitlements, signIn, supabase, usePick, verifyPurchase } from './src/supabase';
import { ADMIN_EMAIL, PRODUCTS, STATE_KEY } from './src/config';

type PageState = {
  user: string | null;
  email?: string | null;
  subUntil?: string | null;
  own: string[];
  picks: number;
  sub: boolean;
  prices?: { one?: string; set?: string; sub?: string };
};

const PAPER = '#F6ECDC';
const DARK = '#221c18';
const DELETE_URL = 'https://kim3073.github.io/mallang-tales/delete-account.html';
const OPEN_OK = [DELETE_URL, 'https://kim3073.github.io/mallang-tales/privacy.html'];
const CONTACT = 'kimsehyun3073@gmail.com';

export default function App() {
  const web = useRef<RNWebView>(null);
  const canBack = useRef(false);
  const onShelf = useRef(false);
  const pendingBook = useRef<string | null>(null);
  const [uri, setUri] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  // 평소 화면은 상태 바 아래부터, 전체화면일 때만 상태 바를 숨기고 꽉 채움
  const [full, setFull] = useState(false);
  const [dark, setDark] = useState(false);
  const [state, setState] = useState<PageState>({ user: null, own: [], picks: 0, sub: false });
  const stateRef = useRef(state);
  stateRef.current = state;

  // ---- push state into the page (shelf reads it, story pages read the saved copy) ----
  const push = useCallback((st: PageState, ev?: string) => {
    const js = `(function(){try{var K=${JSON.stringify(STATE_KEY)};var S=JSON.parse(localStorage.getItem(K)||'{}');
      var n=${JSON.stringify(st)};S.user=n.user;S.email=n.email||null;S.subUntil=n.subUntil||null;S.own=n.own;S.picks=n.picks;S.sub=n.sub;localStorage.setItem(K,JSON.stringify(S));
      if(window.__mtState)window.__mtState(n,${JSON.stringify(ev || '')});}catch(e){}})();true;`;
    web.current?.injectJavaScript(js);
  }, []);

  const refresh = useCallback(
    async (ev?: string) => {
      const { data } = await supabase.auth.getSession();
      const ent = await loadEntitlements();
      const user = (data.session?.user?.app_metadata?.provider as string) || (data.session ? 'user' : null);
      const email = data.session?.user?.email || null;
      const next = { ...stateRef.current, user, email, ...ent };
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

  // ---- 잠자리 모드 자장가: 화면이 꺼져도 끊기지 않게 앱이 직접 재생 (알림창에서 멈출 수 있음) ----
  const lull = useRef<AudioPlayer | null>(null);
  const lullOn = useRef(false);
  const setLull = async (on: boolean) => {
    lullOn.current = on;
    if (!on) {
      if (lull.current) {
        lull.current.pause();
        lull.current.clearLockScreenControls();
      }
      return;
    }
    // 나레이션과 같이 들려야 하므로 다른 소리와 섞기
    await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'mixWithOthers' }).catch(() => {});
    if (!lullOn.current) return;
    if (!lull.current) {
      const p = createAudioPlayer({ uri: WWW_DIR + 'lullaby.mp3' });
      p.loop = true;
      p.volume = 0.33;
      let was = false;
      p.addListener('playbackStatusUpdate', (st) => {
        if (!lullOn.current || st.isBuffering || st.playing === was) return;
        was = st.playing;
        // 알림창에서 멈추면 나레이션도 같이 멈추고, 다시 누르면 같이 이어짐
        js(was ? 'if(window.__mlHeld){window.__mlHeld=0;VO.play()}' : 'if(!VO.paused){window.__mlHeld=1;VO.pause()}');
      });
      lull.current = p;
    }
    lull.current.setActiveForLockScreen(true, { title: '말랑동화' });
    lull.current.play();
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
    else if (m.t === 'lull') setLull(!!m.on);
    else if (m.t === 'theme') setDark(!!m.dark);
    else if (m.t === 'open' && OPEN_OK.includes(m.url)) WebBrowser.openBrowserAsync(m.url).catch(() => {});
    else if (m.t === 'exit')
      Alert.alert(m.en ? 'Exit Mallang Tales?' : '말랑동화를 종료할까요?', undefined, [
        { text: m.en ? 'Cancel' : '취소', style: 'cancel' },
        { text: m.en ? 'Exit' : '종료', onPress: () => BackHandler.exitApp() },
      ], { cancelable: true });
    else if (m.t === 'mail') Linking.openURL('mailto:' + CONTACT).catch(() => {});
    else if (m.t === 'manageSub') Linking.openURL(`https://play.google.com/store/account/subscriptions?sku=${PRODUCTS.sub}&package=com.mallangtales.app`).catch(() => {});
    else if (m.t === 'logout') {
      await supabase.auth.signOut();
      await refresh('logout');
    } else if (m.t === 'restore') await refresh('restored');
    else if (m.t === 'fullscreen') {
      setFull(!!m.on);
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

  // Android back: go back a page inside the app; on the shelf ask before leaving
  useEffect(() => {
    const h = BackHandler.addEventListener('hardwareBackPress', () => {
      if (onShelf.current) {
        web.current?.injectJavaScript(
          `window.ReactNativeWebView.postMessage(JSON.stringify({t:'exit',en:document.documentElement.lang==='en'}));true;`,
        );
        return true;
      }
      if (canBack.current) {
        web.current?.goBack();
        return true;
      }
      return false;
    });
    return () => h.remove();
  }, []);

  // stop narration when the app goes to the background (잠자리 모드로 읽는 중이면 화면이 꺼져도 계속)
  useEffect(() => {
    const s = AppState.addEventListener('change', (st) => {
      if (st !== 'active')
        web.current?.injectJavaScript(
          `try{if(!(window.__mlNight&&window.__mlNight())){window.VO&&VO.pause();document.querySelectorAll('audio').forEach(function(a){a.pause()})}}catch(e){}true;`,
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
    <View style={[styles.root, { paddingTop: full ? 0 : RNStatusBar.currentHeight ?? 0, backgroundColor: dark ? DARK : PAPER }]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <WebView
        ref={web}
        source={{ uri }}
        originWhitelist={['*']}
        allowFileAccess
        allowFileAccessFromFileURLs
        allowingReadAccessToURL={uri.replace(/index\.html$/, '')}
        injectedJavaScriptBeforeContentLoaded="window.__mlNative=true;true;"
        domStorageEnabled
        javaScriptEnabled
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        overScrollMode="never"
        textZoom={100}
        style={[styles.root, { backgroundColor: dark ? DARK : PAPER }]}
        onMessage={onMessage}
        onNavigationStateChange={(n: { canGoBack: boolean; url: string }) => {
          canBack.current = n.canGoBack;
          onShelf.current = (n.url || '').split(/[?#]/)[0].endsWith(uri.split('/').slice(-2).join('/'));
        }}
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
});
