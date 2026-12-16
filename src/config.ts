export const SUPABASE_URL = 'https://dtqlwcyycqhdkybcvfqe.supabase.co';
// publishable key: safe to ship in the app (database rules protect the data)
export const SUPABASE_KEY = 'sb_publishable_ceDlkDObCaKzmwa3OntkCg_p9CZZ26l';

// Google Play products (create these in Play Console with the same IDs)
export const PRODUCTS = {
  book: 'book_single', // 1권 ₩490 — consumable; the server remembers which book
  pick10: 'pick10', // 10권 고르기 ₩4,500 — consumable; the server keeps the pick count
  sub: 'sub_monthly', // 한 달 구독 ₩5,900 — auto-renewing subscription
} as const;

export const FREE_BOOKS = ['deco', 'gdeco', 'pdeco'];
export const STATE_KEY = 'storybook_app_v2';
