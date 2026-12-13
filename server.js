// ==========================================================================
// NOGIKU 予約サーバー (server.js)
// Node.js 標準機能のみ（追加インストール不要 / fetch は Node18+ 内蔵）
//
//   /health   動作確認
//   /setup    Squareトークン登録（1回だけ）
//   /inspect  Squareの登録内容（メニュー/スタッフのID）を確認【後で撤去する一時用】
// ==========================================================================

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ENV_PATH = path.join(__dirname, '.env');
const SQUARE_BASE = 'https://connect.squareup.com';

// ---- .env 読み込み ----
function loadConfig() {
  const cfg = {};
  try {
    const txt = fs.readFileSync(ENV_PATH, 'utf8');
    txt.split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) cfg[m[1]] = m[2];
    });
  } catch (e) {}
  return cfg;
}
let config = loadConfig();
function isConfigured() { return !!(config.SQUARE_ACCESS_TOKEN && config.SQUARE_LOCATION_ID); }
function saveConfig(token, locationId) {
  fs.writeFileSync(ENV_PATH,
    'SQUARE_ACCESS_TOKEN=' + token + '\n' + 'SQUARE_LOCATION_ID=' + locationId + '\n',
    { mode: 0o600 });
  config = loadConfig();
}

// ---- Square API ヘルパー ----
async function sq(method, apiPath, body) {
  try {
    const res = await fetch(SQUARE_BASE + apiPath, {
      method,
      headers: {
        'Authorization': 'Bearer ' + config.SQUARE_ACCESS_TOKEN,
        'Content-Type': 'application/json',
        'Square-Version': '2025-07-16'
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000)
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: { error: String(e && e.message ? e.message : e) } };
  }
}

// ==========================================================================
// メニュー対応表（/inspect で取得したSquareの実データ）
//   plan: amaterasu120 / tsukuyomi120 / ryokan180_amaterasu / ryokan180_tsukuyomi
//   120分は「平日」と「土日祝・特日」で料金メニューが分かれる
// ==========================================================================
const MENU = {
  amaterasu120: {
    label: '天照 120分貸切',
    weekday: { 1:'YVJRCWQIX4SXB4NEDPCWL6VL',2:'7LP2A5PUFRRZUI6E2VBRBHID',3:'SEO7DVQQMTNYIKTPBLSY3T53',4:'3X564SXFJ3JER3XMO67AOJ4M',5:'WT7XXVSIS7UMTKTUOEGPDKU2' },
    holiday: { 1:'T7GNHDJA62UK6BI24GEEBC2B',2:'4QSL5OYITODPQ54CZWZVAKDK',3:'NRLFIOC26QLKDUPWVM6CA7ZI',4:'SP7PHX4ZGMWDTFSWDRZJSRRJ',5:'TKOUU5MSZ2NVMJAIJC4KDYFV' }
  },
  tsukuyomi120: {
    label: '月読 120分貸切',
    weekday: { 1:'TIJUIW7GE4MXZEXNGUXEAXC6',2:'AIUVFZW34M3Z2NTADXY4I6B4',3:'2WEFEGGZKPL2GWLPL3LKYNK3',4:'UAVFOTCGW62OERW7NPVPJ5JM',5:'MSHYH6EN3TLE7AVG4UC5Q3EE' },
    holiday: { 1:'6RUMOXUGE7JQLUBFTXXHVIKQ',2:'SR62JOXUEXSQ7SVXB5ZB3YBP',3:'GNPJMNVXCROGY5A3B5QRWEIF',4:'3L72QN23TDOEPVQCEVZUH3R4',5:'WAFI7J47OVOLMUA7ZQTTLSEL' }
  },
  ryokan180_amaterasu: {
    label: '180分旅館【天照】',
    weekday: { 1:'4CZZJQGB76AA352SLPKRZ4HA',2:'O3MAUOBVO3BTH6VJ3G7IYTAA',3:'W2KMMKTDJMZJEMFIVJPLAIAA',4:'L7WJRIVOSLDT7JH6STGN5XDJ',5:'NQXWVHUPCABZ3KN4LEQJE5Q5' },
    holiday: null // 曜日にかかわらず同料金
  },
  ryokan180_tsukuyomi: {
    label: '180分旅館【月読】',
    weekday: { 1:'KULD6NPUA5TF2TPNVADNMOWG',2:'4DPZL6GJUB7TEQQNPHUCGWXN',3:'LE7SJ5JFH3HUVHGGZGOJRNAD',4:'QRWEQ5L4SLIZ3MFBM6XUJHIQ',5:'YY7IJ5LFKR623NG6HDCBG2WP' },
    holiday: null
  }
};

// 日本の祝日（土日祝・特日の判定用）。名前は昔のままだが、2027年分も入れてある（2026-11追加）
//   2028年分は、内閣府が2027年2月ごろに発表したら追加する
const HOLIDAYS_2026 = new Set([
  '2026-01-01','2026-01-12','2026-02-11','2026-02-23','2026-03-20',
  '2026-04-29','2026-05-03','2026-05-04','2026-05-05','2026-05-06',
  '2026-07-20','2026-08-11','2026-09-21','2026-09-22','2026-09-23',
  '2026-10-12','2026-11-03','2026-11-23',
  '2027-01-01','2027-01-11','2027-02-11','2027-02-23','2027-03-21','2027-03-22',
  '2027-04-29','2027-05-03','2027-05-04','2027-05-05',
  '2027-07-19','2027-08-11','2027-09-20','2027-09-23',
  '2027-10-11','2027-11-03','2027-11-23'
]);
// 特日（お盆など、お店が「土日祝扱い」にしたい日。必要に応じて追加）
const SPECIAL_DAYS = new Set([ '2026-08-13','2026-08-14','2026-08-15' ]);

// UTCの日時文字列 → 日本時間の日付(YYYY-MM-DD)と判定
function jstDateStr(isoUtc) {
  const d = new Date(new Date(isoUtc).getTime() + 9 * 3600000);
  return d.toISOString().slice(0, 10);
}
function isHolidayJST(isoUtc) {
  const ds = jstDateStr(isoUtc);
  const dow = new Date(ds + 'T00:00:00Z').getUTCDay(); // 0=日,6=土
  return dow === 0 || dow === 6 || HOLIDAYS_2026.has(ds) || SPECIAL_DAYS.has(ds);
}
// プラン＋人数＋日時 → 使うメニュー(variation)を決める
//   ※年末年始（NENMATSU_FROM〜NENMATSU_TO）は平日も「土日祝用」を使う
//     （Squareの勤務予定で、期間中は土日祝用のスタッフだけが勤務しているため）。
//     ここで決まるのは「空きを調べる・予備で予約を入れる」ためのメニュー。
//     お支払いの金額と予約に使うメニューは nenmatsuVariation で年末年始用に差し替える
function pickVariation(plan, people, startAtUtc) {
  const m = MENU[plan];
  if (!m) return null;
  const table = (m.holiday && (isHolidayJST(startAtUtc) || isNenmatsu(startAtUtc))) ? m.holiday : m.weekday;
  return table[people] || null;
}

// ==========================================================================
// 年末年始の特別料金（2026-12追加）
//   ・期間中（日本時間の NENMATSU_FROM〜NENMATSU_TO）の120分・180分旅館は、
//     Squareに登録した「年末年始」のサービス（オンライン予約OFF）で決済し、予約もそのサービスで入れる
//       『天照』(年末年始) 120分貸切／『月読』(年末年始) 120分貸切
//       180分旅館【天照】(年末年始)／180分旅館【月読】(年末年始)
//     サービス名の「年末年始」「天照／月読」「120分／180分」と、種類名の「◯名」で見つける
//   ・空きの確認は、今までのサービス（120分は土日祝用・180分旅館）で行う（今までと同じ動き）
//   ・年末年始のサービスで予約を入れられなかった時だけ、今までのサービスで入れる（料金は年末年始で決済済み）
//   ・年末年始のサービスが見つからない時は、期間中の予約を受け付けない（間違った料金で売らないため）
//   ・期間中、270分貸切＋喫茶室は売らない
//   ・NENMATSU_PUBLIC が false の間は、期間中の日は一般のお客様に売らない（「受付前」と表示）。
//     管理画面と同じ合言葉（key）を付けた試運転だけ予約・決済ページまで進める
// ==========================================================================
const NENMATSU_PUBLIC = true;               // 2026-12-13 公開（予約ページから年末年始料金で予約できる）
const NENMATSU_FROM = '2026-12-28';
const NENMATSU_TO = '2027-01-03';
const NENMATSU_LABEL = '年末年始（12月28日〜1月3日）';
const NENMATSU_CLOSED_MSG = '年末年始（12月28日〜1月3日）のご予約は、まもなく受付を開始します。';
// 試運転用の日（2026-12-13追加）：合言葉付きの時だけ、この日も年末年始あつかいにし、決済は¥10にする
//   （お客様には、この日はいつもどおりの料金）。公開（スイッチON）の時に空にする
const NENMATSU_TEST_DAYS = [];   // 2026-12-20 の試運転は終了
function isNenmatsuDate(ds) { return typeof ds === 'string' && ds >= NENMATSU_FROM && ds <= NENMATSU_TO; }
function isNenmatsuTestDay(ds, q) { return NENMATSU_TEST_DAYS.indexOf(ds) !== -1 && adminKeyOk(q); }
function isNenmatsu(isoUtc) {
  if (!isoUtc || isNaN(new Date(isoUtc).getTime())) return false;
  return isNenmatsuDate(jstDateStr(isoUtc));
}
function adminKeyOk(q) {
  const k = config.ADMIN_KEY || '';
  return k.length >= 16 && !!q && q.get('key') === k;
}
function nenmatsuAllowed(q) { return NENMATSU_PUBLIC || adminKeyOk(q); }
// Squareに登録した年末年始のサービスを名前で探す（10分間覚えておく）
//   戻り値：{ amaterasu120: { name, vars: { 1: { id, price } … } }, tsukuyomi120: {…}, ryokan180_amaterasu: {…}, ryokan180_tsukuyomi: {…} }
let nenmatsuCache = null, nenmatsuCachedAt = 0;
async function findNenmatsu() {
  if (nenmatsuCache && Date.now() - nenmatsuCachedAt < 10 * 60000) return nenmatsuCache;
  const out = {};
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const r = await sq('GET', '/v2/catalog/list?types=ITEM' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    if (!r.ok) break;
    (r.data.objects || []).forEach(o => {
      const name = (o.item_data && o.item_data.name) || '';
      if (o.is_deleted || name.indexOf('年末年始') === -1) return;
      const room = name.indexOf('天照') !== -1 ? 'amaterasu' : (name.indexOf('月読') !== -1 ? 'tsukuyomi' : '');
      const n = toHalfDigits(name);
      const kind = n.indexOf('180分') !== -1 ? '180' : (n.indexOf('120分') !== -1 ? '120' : '');
      if (!room || !kind) return;
      const plan = kind === '180' ? 'ryokan180_' + room : room + '120';
      const vars = {};
      ((o.item_data && o.item_data.variations) || []).forEach(v => {
        const vd = v.item_variation_data || {};
        const m = toHalfDigits(vd.name || '').match(/([1-5])\s*名/);
        if (m && !v.is_deleted && !vars[m[1]]) vars[m[1]] = { id: v.id, price: vd.price_money ? vd.price_money.amount : null };
      });
      if (!out[plan] || Object.keys(vars).length > Object.keys(out[plan].vars).length) out[plan] = { name, vars };
    });
    cursor = r.data.cursor || '';
    if (!cursor) break;
  }
  if (Object.keys(out).length) { nenmatsuCache = out; nenmatsuCachedAt = Date.now(); }
  return out;
}
// 期間中のお支払い・予約に使う年末年始のメニュー（見つからなければ null）
async function nenmatsuVariation(plan, people) {
  const cat = await findNenmatsu().catch(() => ({}));
  const it = cat[plan];
  const v = it && it.vars[String(people)];
  if (!v || !v.id || v.price == null) return null;
  return { id: v.id, price: v.price, name: it.name };
}

// ==========================================================================
// 【平日限定】270分貸切＋喫茶室（2026-12追加）
//   ・平日だけ。2〜5名。120分の枠を2つ続けて使う（間の30分もご利用可）
//   ・お支払いは、Squareに登録した「【平日限定】270分貸切＋喫茶室【天照／月読】」の商品で1回だけ
//   ・空きの確認は、120分（平日用）の枠が2つ続けて空いているかで行う
//   ・Squareのカレンダーには、まず270分の予約を1つで書き込み、断られたら2つに分けて書き込む（createBookings270）
//   ・KISSA270_PUBLIC を false にすると、管理画面と同じ合言葉（key）を付けた時しか予約できなくなる（試運転用）
// ==========================================================================
const KISSA270_PUBLIC = true;              // 2026-12-05 公開（予約ページ booking.html から予約できる）
const KISSA270_PLANS = { kissa270_amaterasu: 'amaterasu', kissa270_tsukuyomi: 'tsukuyomi' };
const KISSA270_STARTS = { amaterasu: ['11:00', '13:30', '16:00'], tsukuyomi: ['09:30', '12:00', '14:30'] };
const KISSA270_GAP_MIN = 150;            // 1枠目の開始から2枠目の開始まで（120分＋清掃30分）
const KISSA270_LABEL = '【平日限定】270分貸切＋喫茶室';
function kissa270Allowed(q) {
  if (KISSA270_PUBLIC) return true;
  const k = config.ADMIN_KEY || '';
  return k.length >= 16 && q.get('key') === k;
}
// 2枠の開始時刻（世界時間の文字列）
function kissa270Segs(startAt) {
  const t = new Date(startAt).getTime();
  return [new Date(t).toISOString(), new Date(t + KISSA270_GAP_MIN * 60000).toISOString()];
}
// Squareに登録した270分の商品を名前で探す（10分間覚えておく）
//   戻り値：{ amaterasu: { name, vars: { 2: { id, price } … } }, tsukuyomi: {…}, amaterasu_2nd: { name, id }（あれば） }
let kissa270Cache = null, kissa270CachedAt = 0;
async function findKissa270() {
  if (kissa270Cache && Date.now() - kissa270CachedAt < 10 * 60000) return kissa270Cache;
  const out = {};
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const r = await sq('GET', '/v2/catalog/list?types=ITEM' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    if (!r.ok) break;
    (r.data.objects || []).forEach(o => {
      const name = (o.item_data && o.item_data.name) || '';
      if (o.is_deleted || name.indexOf('270分貸切') === -1) return;
      const room = name.indexOf('天照') !== -1 ? 'amaterasu' : (name.indexOf('月読') !== -1 ? 'tsukuyomi' : '');
      if (!room) return;
      if (name.indexOf('2枠目') !== -1) {     // 2枠目用の0円サービス（予約が1つで入らなかった時だけ使う）
        const v0 = ((o.item_data && o.item_data.variations) || []).find(v => !v.is_deleted);
        if (v0) out[room + '_2nd'] = { name, id: v0.id };
        return;
      }
      const vars = {};
      ((o.item_data && o.item_data.variations) || []).forEach(v => {
        const vd = v.item_variation_data || {};
        const m = toHalfDigits(vd.name || '').match(/([2-5])\s*名/);
        if (m && !v.is_deleted) vars[m[1]] = { id: v.id, price: vd.price_money ? vd.price_money.amount : null };
      });
      out[room] = { name, vars };
    });
    cursor = r.data.cursor || '';
    if (!cursor) break;
  }
  if (out.amaterasu || out.tsukuyomi) { kissa270Cache = out; kissa270CachedAt = Date.now(); }
  return out;
}

// ==========================================================================
// パウダールーム（追加オプション・2026-12追加）
//   ・120分プランで1〜2名のご予約だけ、「ご一緒にいかがですか？」で追加できる
//   ・Squareに登録した「パウダールーム45分」「パウダールーム45分＋おでん缶・ドリンク2本」の商品を名前で探す
//     （商品を2つに分けても、1つの商品に種類を2つ入れても、どちらでも見つけられる）
//   ・決済ページに「パウダールーム × 人数」の行を足す。人数は予約の人数で固定（選べない）
//   ・POWDER_PUBLIC が false の間は、管理画面と同じ合言葉（key）を付けた試運転だけ。
//     試運転のときは、決済ページの120分の行を「【テスト】120分貸切 ¥10」に置き換える（Squareのサービスは変えない）
// ==========================================================================
const POWDER_PUBLIC = false;
const POWDER_PLANS = { amaterasu120: 1, tsukuyomi120: 1 };
const POWDER_MAX_PEOPLE = 2;
function powderKeyOk(q) {
  const k = config.ADMIN_KEY || '';
  return k.length >= 16 && q.get('key') === k;
}
let powderCache = null, powderCachedAt = 0;
async function findPowder() {
  if (powderCache && Date.now() - powderCachedAt < 10 * 60000) return powderCache;
  const out = {};
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const r = await sq('GET', '/v2/catalog/list?types=ITEM' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    if (!r.ok) break;
    (r.data.objects || []).forEach(o => {
      const name = (o.item_data && o.item_data.name) || '';
      if (o.is_deleted || name.indexOf('パウダールーム') === -1) return;
      ((o.item_data && o.item_data.variations) || []).forEach(v => {
        if (v.is_deleted) return;
        const vd = v.item_variation_data || {};
        const vname = vd.name || '';
        const kind = (name + ' ' + vname).indexOf('おでん') !== -1 ? 'set' : 'room';
        if (out[kind]) return;
        const shown = (vname && vname !== 'Regular' && vname !== '通常' && vname.indexOf('パウダールーム') === -1 && name.indexOf(vname) === -1) ? name + '（' + vname + '）' : name;
        out[kind] = { id: v.id, name: shown, price: vd.price_money ? vd.price_money.amount : null };
      });
    });
    cursor = r.data.cursor || '';
    if (!cursor) break;
  }
  if (out.room || out.set) { powderCache = out; powderCachedAt = Date.now(); }
  return out;
}

// ---- 予約可能な「部屋」(スタッフ)だけを使う（オーナー等の個人カレンダーを除外） ----
let bookableTeamCache = null;
let bookableTeamCachedAt = 0;
const BOOKABLE_TEAM_TTL_MS = 60 * 60 * 1000; // 1時間ごとに取り直す（部屋を追加しても再起動不要）
async function getBookableTeam() {
  if (bookableTeamCache && Date.now() - bookableTeamCachedAt < BOOKABLE_TEAM_TTL_MS) return bookableTeamCache;
  const r = await sq('GET', '/v2/bookings/team-member-booking-profiles');
  const set = new Set();
  (r.data.team_member_booking_profiles || []).forEach(t => {
    if (t.is_bookable) set.add(t.team_member_id);
  });
  if (set.size) { bookableTeamCache = set; bookableTeamCachedAt = Date.now(); return set; }
  return bookableTeamCache || set;   // 取り直しに失敗したら、前回の一覧をそのまま使う
}

// ---- 空き検索（「部屋」のスタッフだけに絞って Square に問い合わせる） ----
//   2026-09-30：部屋ではない個人スタッフも同じメニューを担当できる設定になっており、
//   同じ時間に両方が空いていると Square がどちらか一方をランダムに返すため、
//   部屋の空き枠が表示されないことがあった。team_member_id_filter で部屋だけに絞る。
//   ・絞り込み用の一覧が空なら、今まで通り絞らずに検索する
//   ・絞り込み付きの検索がエラーになったら、絞らずにもう一度検索する
async function searchAvailability(startAt, endAt, locId, variation, teamIds) {
  const seg = { service_variation_id: variation };
  const ids = (teamIds || []).filter(Boolean);
  if (ids.length) seg.team_member_id_filter = { any: ids };
  const body = { query: { filter: {
    start_at_range: { start_at: startAt, end_at: endAt },
    location_id: locId,
    segment_filters: [seg]
  } } };
  let r = await sq('POST', '/v2/bookings/availability/search', body);
  const failed = !r.ok || (r.data.errors && r.data.errors.length);
  if (ids.length && failed) {
    console.error('空き検索（部屋に絞り込み）でエラー。絞り込みなしで再検索:', JSON.stringify(r.data.errors || r.data));
    delete seg.team_member_id_filter;
    r = await sq('POST', '/v2/bookings/availability/search', body);
  }
  return r;
}


// ==========================================================================
// 予約率（2026-11追加・11/8 数え方を変更）
//   売れる枠 ＝ 営業日 × 8枠 − 売り止めの枠
//     ・休館日：管理画面の「入力」タブで入れた日。8枠すべてを外す
//     ・休館日明けの月読9:30：自動で外す（入力タブで「売る」に戻すこともできる）
//     ・そのほか前もって売らないと決めた枠：入力タブで自由に入れた枠を外す
//     ・前日20時までに予約がなく、当日の9:30を売り止めにした枠は入力しない（＝売れなかった枠として分母に残す）
//   予約が入った枠 ＝ Squareのカレンダーの予約（電話予約をSquareに入れた分も含む。キャンセルは除く）
//     部屋（予約できる担当者）の予約だけ数え、長い予約（2枠プランなど）は時間の長さに応じて2枠と数える
//   Squareの予約は30分ごとに読み込み、管理画面は覚えておいた結果を表示するだけ
// ==========================================================================
const SLOT_DEFS = [   // 1日の8枠（部屋・開始時刻）
  { room: '天照', time: '11:00' }, { room: '天照', time: '13:30' }, { room: '天照', time: '16:00' }, { room: '天照', time: '18:30' },
  { room: '月読', time: '09:30' }, { room: '月読', time: '12:00' }, { room: '月読', time: '14:30' }, { room: '月読', time: '17:00' }
];
const SLOTS_PER_DAY = SLOT_DEFS.length;
const SLOT_UNIT_MIN = 150;        // 1枠＝2時間＋準備30分。予約の長さをこれで割って何枠分かを決める
const AUTO_BLOCK = { room: '月読', time: '09:30' };   // 休館日明けに自動で外す枠
const CALENDAR_PATH = path.join(__dirname, 'calendar.json');   // { closed:[日付], blocked:["日付|部屋|時刻"], unblocked:[同] }
let occCache = { booked: {}, at: 0, error: '' };
function loadCalendar() {
  try { const c = JSON.parse(fs.readFileSync(CALENDAR_PATH, 'utf8')) || {}; return { closed: c.closed || [], blocked: c.blocked || [], unblocked: c.unblocked || [] }; }
  catch (e) { return { closed: [], blocked: [], unblocked: [] }; }
}
function saveCalendar(c) { fs.writeFileSync(CALENDAR_PATH, JSON.stringify(c)); }
function jstToday() { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }
function addDaysStr(ds, n) { return new Date(new Date(ds + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10); }
const slotKey = (d, room, time) => d + '|' + room + '|' + time;
// その枠が売り止めか（kind：'manual' 入力した／'auto' 休館日明け／'' 売る）
function slotBlock(cal, closedSet, d, room, time) {
  const k = slotKey(d, room, time);
  if (cal.blocked.indexOf(k) !== -1) return 'manual';
  if (room === AUTO_BLOCK.room && time === AUTO_BLOCK.time && closedSet.has(addDaysStr(d, -1)) && !closedSet.has(d)
      && cal.unblocked.indexOf(k) === -1) return 'auto';
  return '';
}

async function listRoomBookings(fromIso, toIso, locId, rooms) {
  const out = [];
  // Squareの予約一覧は1回で31日分まで。区切って取る
  let a = new Date(fromIso).getTime();
  const end = new Date(toIso).getTime();
  while (a < end) {
    const b = Math.min(end, a + 30 * 86400000);
    let cursor = '';
    for (let page = 0; page < 20; page++) {
      const qs = new URLSearchParams({ limit: '100', location_id: locId, start_at_min: new Date(a).toISOString(), start_at_max: new Date(b).toISOString() });
      if (cursor) qs.set('cursor', cursor);
      const r = await sq('GET', '/v2/bookings?' + qs.toString());
      if (!r.ok) throw new Error('予約一覧の取得に失敗（' + r.status + '）' + JSON.stringify(r.data.errors || '').slice(0, 200));
      (r.data.bookings || []).forEach(bk => out.push(bk));
      cursor = r.data.cursor || '';
      if (!cursor) break;
    }
    a = b;
  }
  const seen = new Set();
  const res = [];
  out.forEach(bk => {
    if (!bk || seen.has(bk.id)) return;
    seen.add(bk.id);
    if (['ACCEPTED', 'PENDING', 'NO_SHOW'].indexOf(bk.status) === -1) return;   // キャンセル・お断りは数えない
    const segs = (bk.appointment_segments || []).filter(sg => rooms.has(sg.team_member_id));
    if (!segs.length) return;
    const minutes = segs.reduce((t, sg) => t + (sg.duration_minutes || 120), 0);
    res.push({ date: jstDateStr(bk.start_at), slots: Math.max(1, Math.round(minutes / SLOT_UNIT_MIN)) });
  });
  return res;
}

async function refreshOccupancy() {
  if (!isConfigured()) return;
  try {
    const locId = await getLocationId();
    const rooms = await getBookableTeam();
    const today = jstToday();
    const booked = {};
    const bks = await listRoomBookings(new Date(addDaysStr(today, -100) + 'T00:00:00+09:00').toISOString(),
                                       new Date(addDaysStr(today, 70) + 'T00:00:00+09:00').toISOString(), locId, rooms);
    bks.forEach(x => { booked[x.date] = (booked[x.date] || 0) + x.slots; });
    occCache = { booked, at: Date.now(), error: '' };
  } catch (e) {
    occCache.error = String(e && e.message ? e.message : e);
    console.error('予約率の更新に失敗:', occCache.error);
  }
}
setTimeout(refreshOccupancy, 15 * 1000);
setInterval(refreshOccupancy, 30 * 60 * 1000);

// 期間の予約率
// kind：'all' 全体／'weekday' 平日だけ／'holiday' 土日祝（特日を含む）だけ。判定は予約画面の料金と同じ
function occRange(from, to, kind) {
  const cal = loadCalendar();
  const closedSet = new Set(cal.closed);
  let total = 0, booked = 0;
  const closedDays = [], blockedSlots = [];
  for (let d = from; d <= to; d = addDaysStr(d, 1)) {
    if (kind === 'weekday' || kind === 'holiday') {
      const hol = isHolidayJST(d + 'T03:00:00Z');
      if ((kind === 'holiday') !== hol) continue;
    }
    if (closedSet.has(d)) { closedDays.push(d); continue; }
    let cap = 0;
    SLOT_DEFS.forEach(sd => {
      const b = slotBlock(cal, closedSet, d, sd.room, sd.time);
      if (b) blockedSlots.push({ d, room: sd.room, time: sd.time, kind: b }); else cap++;
    });
    total += cap;
    booked += Math.min(occCache.booked[d] || 0, SLOTS_PER_DAY);
  }
  return { total, booked, closedDays, blockedSlots, rate: total ? Math.round(booked / total * 1000) / 10 : 0 };
}

// ---- 正しい Location ID を Square から取得（入力ミス対策・キャッシュ） ----
let cachedLocationId = null;
async function getLocationId() {
  if (cachedLocationId) return cachedLocationId;
  const r = await sq('GET', '/v2/locations');
  const locs = (r.data.locations || []);
  if (locs.length) { cachedLocationId = locs[0].id; return cachedLocationId; }
  return config.SQUARE_LOCATION_ID;
}

// ==========================================================================
// 仮押さえ管理（D案）
//  「はい、進む」を押した時点では Square には何も入れず、
//  サーバー内で 10分間だけ枠を確保する（＝この間はメールもSMSも飛ばない）。
//  決済が完了した瞬間に Square へ予約を登録し、そこで確認メール/SMSが届く。
// ==========================================================================
const PENDING_PATH = path.join(__dirname, 'pending.json');
const HOLD_MINUTES = 10; // 仮押さえの有効時間（分）

function loadPending() { try { return JSON.parse(fs.readFileSync(PENDING_PATH, 'utf8')); } catch (e) { return []; } }
function savePending(list) { try { fs.writeFileSync(PENDING_PATH, JSON.stringify(list)); } catch (e) {} }

// 期限切れを取り除いた、有効な仮押さえだけを返す
//   superseded（同じお客様が予約し直したため使わなくなった古い決済ページの記録）は、枠をふさがない。
//   ただし「支払われていないか」の見張りは sweepPending が続ける（2026-10-31）
function activeHolds() {
  const now = Date.now();
  return loadPending().filter(h => !h.done && !h.superseded && (now - h.created_at) / 60000 < HOLD_MINUTES);
}
// その枠が今、他の人に仮押さえされているか（mineId＝そのお客様自身の仮押さえは除く）
function isHeld(startAt, team, mineId) {
  return activeHolds().some(h => holdCovers(h, startAt, team) && (!mineId || h.id !== mineId));
}
// その仮押さえが、この枠をふさいでいるか（270分プランは2枠分をふさぐ）
function holdCovers(h, startAt, team) {
  if (h.start_at === startAt && h.team === team) return true;
  return (h.segs || []).some(s => s.start_at === startAt && s.team === team);
}
// 仮押さえの番号（お客様の端末に保存される「引換券」。推測されにくい乱数で作る）
function newHoldId() {
  return Date.now().toString(36) + crypto.randomBytes(8).toString('hex');
}
function validHoldId(v) { return typeof v === 'string' && /^[a-z0-9]{6,40}$/.test(v); }

// ---- 同じお客様が予約し直したときの「古い決済ページ」の後始末（2026-10-31追加） ----
//   ① まず支払い済みか確認する（支払い済みなら消さない＝"paid"）
//   ② 未払いなら決済ページを削除し、念のためもう一度支払い状況を確認する
//      （削除の直前に支払いが完了していた場合を取りこぼさないため）
//   戻り値：'paid' / 'deleted' / 'failed' / 'none'
async function retireOldLink(h) {
  if (!h || !h.order_id || !h.link_id) return 'none';
  const checkPaid = async () => {
    const or = await sq('GET', '/v2/orders/' + h.order_id);
    if (!or.ok) return null;                       // 確認できなかった
    return await isReallyPaid(or.data.order || {});
  };
  try {
    const before = await checkPaid();
    if (before === null) return 'failed';
    if (before) return 'paid';
    const del = await sq('DELETE', '/v2/online-checkout/payment-links/' + h.link_id);
    const after = await checkPaid();
    if (after) return 'paid';
    return del.ok ? 'deleted' : 'failed';
  } catch (e) { return 'failed'; }
}
// 後始末の結果に合わせて、仮押さえの一覧を直す
//   paid    → 記録は残す（sweepPending が本予約を作る）。枠をふさぐ扱いにも戻す
//   deleted → 記録を消す
//   failed  → 「使わない記録」として残し、見張りを続ける＋お店に知らせる
async function retireAndRecord(h, why) {
  const r = await retireOldLink(h);
  const list = loadPending();
  const cur = list.find(x => x.id === h.id);
  if (r === 'deleted') {
    savePending(list.filter(x => x.id !== h.id));
  } else if (r === 'paid') {
    if (cur) { delete cur.superseded; savePending(list); }
  } else if (r === 'failed') {
    if (cur) { cur.superseded = true; savePending(list); }
    notifyRetireFailure(h, why);
  }
  return r;
}

// ---- 空き枠の短時間キャッシュ ----
//  Squareの空き検索は同じ質問でも結果がぶれるため、一度「空き」と分かった枠を
//  少しの間だけ覚えておき、表示がちらつかないようにする。
//  （※予約確定の直前に改めて空きを確認するので、埋まった枠が通ることはない）
const SLOT_CACHE_MS = 90 * 1000;
const slotCache = new Map();
function rememberSlots(key, list) {
  let m = slotCache.get(key);
  if (!m) { m = new Map(); slotCache.set(key, m); }
  const now = Date.now();
  list.forEach(s => m.set(s.start_at + '|' + s.team, { start_at: s.start_at, team: s.team, at: now }));
  for (const [k, v] of m) if (now - v.at > SLOT_CACHE_MS) m.delete(k);
  if (slotCache.size > 200) slotCache.clear();
  return [...m.values()];
}

// 決済が終わった仮押さえを Square の予約に変える
// 本当に支払いが完了したかを確認する（未払い残高0＋各支払いがCOMPLETED）
async function isReallyPaid(order) {
  if (!order) return false;
  const due = (order.net_amount_due_money && typeof order.net_amount_due_money.amount === 'number')
    ? order.net_amount_due_money.amount : null;
  if (due === null || due > 0) return false;
  const tenders = order.tenders || [];
  if (tenders.length === 0) return false;
  for (const t of tenders) {
    if (!t.payment_id) return false;
    try {
      const pr = await sq('GET', '/v2/payments/' + t.payment_id);
      if (!pr.data.payment || pr.data.payment.status !== 'COMPLETED') return false;
    } catch (e) { return false; }
  }
  return true;
}

// 全角の数字を半角に
function toHalfDigits(v) { return String(v || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)); }
// 電話番号を、Squareと同じ「世界共通の書き方（+国番号…）」にそろえる（2026-10-10）
//   予約ページは「国を選ぶ欄＋番号」で、+81… の形で送ってくる。古いページの「0から始まる日本の番号」も受け付ける。
//   正しくない番号なら null（お支払いの前に断る）。display はお店向けの表示（日本の番号は 0 から始まる形）。
function normalizeTel(v) {
  const raw = toHalfDigits(v).replace(/[\s\-‐－ー―()（）.]/g, '');
  let e164 = null;
  if (/^\+\d+$/.test(raw)) {
    const d = raw.slice(1);
    if (d.startsWith('81')) {
      const n = d.slice(2).replace(/^0/, '');      // +81 0 90… と書かれた場合も同じ番号
      if (/^[1-9]\d{8,9}$/.test(n) && (/^[2-9]0/.test(n) ? n.length === 10 : n.length === 9)) e164 = '+81' + n;
    } else if (/^[1-9]\d{7,14}$/.test(d)) {
      e164 = '+' + d;
    }
  } else if (/^0[1-9]\d{8,9}$/.test(raw) && (/^0[2-9]0/.test(raw) ? raw.length === 11 : raw.length === 10)) {
    e164 = '+81' + raw.slice(1);                      // 古いページ：0から始まる日本の番号
  }
  if (!e164) return null;
  const display = e164.startsWith('+81') ? '0' + e164.slice(3) : e164;
  return { e164, display };
}

// 決済の確認は、同時に2つ走らないようにする。
//   （20秒ごとの確認と、お客様が決済から戻った時の確認が重なると、
//     同じ予約を2回作ろうとして、2回目が「予約できなかった」扱いになるため）
let sweepRunning = null;
function sweepPending() {
  if (sweepRunning) return sweepRunning;          // 実行中なら、その終わりを待つだけ
  sweepRunning = sweepPendingOnce().finally(() => { sweepRunning = null; });
  return sweepRunning;
}
async function sweepPendingOnce() {
  const list = loadPending();
  if (!list.length) return;
  const now = Date.now();
  const keep = [];
  for (const h of list) {
    if (h.done) continue;                                   // 済み → 破棄
    const ageMin = (now - h.created_at) / 60000;
    // 入力画面だけの仮押さえ（まだ決済ページに進んでいない）
    if (!h.order_id) {
      if (ageMin < HOLD_MINUTES) keep.push(h);
      continue;
    }
    try {
      const or = await sq('GET', '/v2/orders/' + h.order_id);
      const order = or.data.order || {};
      const paid = await isReallyPaid(order);
      if (paid) {
        // 統計：決済完了
        const pp = planParts(h.plan);
        const jp = jstParts(h.start_at);
        const total = (order.total_money && order.total_money.amount) || '';
        // 先に本予約を作る（この中でお客様照合が走り、h.repeat に 新規/リピーター が入る）
        if (h.segs && h.segs.length) await createBookings270(h);   // ★270分プラン → 120分の予約を2つ作成
        else await createBookingFromHold(h);                // ★決済完了 → 本予約を作成
        logEvent([jstNow(), '③決済完了', pp.name, pp.room, h.people,
                  jp.date, jp.time, isHolidayJST(h.start_at) ? '土日祝' : '平日',
                  prefOnly(h.addr), total, h.id,
                  h.repeat || '', h.src || '', daysAhead(h.start_at), h.dev || ''],
                  { '市区町村': cityOnly(h.addr), '支払い方法': 'Web事前決済', '最初の流入': h.first || '', '最後の流入': h.last || '',
                    'オプション': h.powder ? h.powder.name + '×' + h.people + (h.powderTest ? '（試運転）' : '') : '' });
        continue;
      }
    } catch (e) {}
    if (ageMin >= HOLD_MINUTES) {
      // 統計：時間切れ（決済されなかった）
      const pp = planParts(h.plan);
      const jp = jstParts(h.start_at);
      logEvent([jstNow(), '×時間切れ', pp.name, pp.room, h.people || '',
                jp.date, jp.time, isHolidayJST(h.start_at) ? '土日祝' : '平日',
                prefOnly(h.addr), '', h.id], cityOnly(h.addr));
      try { await sq('DELETE', '/v2/online-checkout/payment-links/' + h.link_id); } catch (e) {}
      continue;                                             // 期限切れ → 仮押さえ解除
    }
    keep.push(h);                                           // まだ有効 → 継続
  }
  // 確認している間に、ほかのお客様が新しく仮押さえ・決済ページへ進んだ分を消さないように、
  // 最新の一覧から「今回の確認で終わった分（予約済み・時間切れ）」だけを取り除いて保存する
  const keepIds = new Set(keep.map(h => h.id));
  const dropIds = new Set(list.filter(h => !keepIds.has(h.id)).map(h => h.id));
  savePending(loadPending().filter(h => !dropIds.has(h.id)));
}

// 仮押さえの情報から、Square に本予約を登録する
async function createBookingFromHold(h) {
  try {
    const locId = await getLocationId();
    const co = await sq('GET', '/v2/catalog/object/' + h.variation);
    const version = co.data.object && co.data.object.version;
    if (!version) return;

    // お客様情報（同じ電話番号があれば、その方に紐づける＝リピーター対応）
    let customerId = null;
    const address = h.addr ? { address_line_1: h.addr, country: 'JP' } : undefined;
    if (address && h.zip) address.postal_code = h.zip;
    if (h.telE164) {
      const search = await sq('POST', '/v2/customers/search', {
        limit: 1, query: { filter: { phone_number: { exact: h.telE164 } } }
      });
      const found = (search.data.customers || [])[0];
      h.repeat = found ? 'リピーター' : '新規';   // 統計用
      if (found) {
        customerId = found.id;
        const upd = (h.lastName || h.firstName)
          ? { family_name: h.lastName || '', given_name: h.firstName || '' }
          : { given_name: h.name };
        if (h.email) upd.email_address = h.email;
        if (address) upd.address = address;
        const ur = await sq('PUT', '/v2/customers/' + customerId, upd);
        // 検索では見つかったのに、実際には消えている・統合されているお客様だった場合は、新しく作る
        if (!ur.ok && (ur.status === 404 || JSON.stringify(ur.data.errors || []).includes('NOT_FOUND'))) {
          console.error('[やり直し] 検索で見つかったお客様が存在しないため、新しく作ります');
          customerId = null;
        }
      }
    }
    if (!customerId) {
      const custBody = {
        idempotency_key: 'cus-' + h.id,
        note: 'Webサイト予約'
      };
      if (h.lastName || h.firstName) {
        custBody.family_name = h.lastName || '';
        custBody.given_name = h.firstName || '';
      } else {
        custBody.given_name = h.name;
      }
      if (h.telE164) custBody.phone_number = h.telE164;
      if (h.email) custBody.email_address = h.email;
      if (address) custBody.address = address;
      const cr = await sq('POST', '/v2/customers', custBody);
      customerId = cr.data.customer && cr.data.customer.id;
    }

    const booking = {
      location_id: locId,
      start_at: h.start_at,
      customer_note: h.note || '',
      seller_note: 'Webサイト予約【決済済み】' + (h.nenmatsu ? '【年末年始料金】' : '') + h.label + ' ' + h.people + '名'
        + (h.powder ? ' 【パウダールーム利用あり（' + h.people + '名）：' + h.powder.name + '】' : '')
        + (h.powderTest || h.nenTest ? '【試運転】' : '')
        + ' / ' + h.name + '様 / TEL:' + h.tel
        + (h.email ? ' / ' + h.email : '') + (h.addr ? ' / ご住所:' + h.addr : '')
        + ' / 規約・キャンセルポリシー同意:済(' + (h.terms_agreed_at || '日時不明') + ')',
      appointment_segments: [{
        team_member_id: h.team,
        service_variation_id: h.variation,
        service_variation_version: version
      }]
    };
    if (customerId) booking.customer_id = customerId;
    let br = await sq('POST', '/v2/bookings', {
      idempotency_key: 'bk-' + h.id,   // 同じ仮押さえから二重に作らないための鍵
      booking
    });
    // ★2026-10-07追加：「お客様が見つからない（customer_id not found）」で失敗した場合のやり直し
    //   Squareのお客様情報は、作った直後や、統合・削除された直後に、予約の側からまだ見えないことがある。
    //   その場合は少し待ってもう一度、それでもだめなら、お客様情報を新しく作り直して予約する。
    const isCustomerError = r => !r.ok && JSON.stringify(r.data.errors || []).includes('customer_id');
    if (isCustomerError(br)) {
      console.error('[やり直し] customer_id が見つからないため、3秒後に再試行します');
      await new Promise(r => setTimeout(r, 3000));
      br = await sq('POST', '/v2/bookings', { idempotency_key: 'bk-' + h.id + '-r1', booking });
    }
    if (isCustomerError(br)) {
      console.error('[やり直し] お客様情報を作り直して予約します');
      const nb = {
        idempotency_key: 'cus2-' + h.id,
        note: 'Webサイト予約'
      };
      if (h.lastName || h.firstName) { nb.family_name = h.lastName || ''; nb.given_name = h.firstName || ''; }
      else nb.given_name = h.name;
      if (h.telE164) nb.phone_number = h.telE164;
      if (h.email) nb.email_address = h.email;
      if (address) nb.address = address;
      const cr2 = await sq('POST', '/v2/customers', nb);
      const newId = cr2.data.customer && cr2.data.customer.id;
      if (newId) {
        booking.customer_id = newId;
        await new Promise(r => setTimeout(r, 2000));
        br = await sq('POST', '/v2/bookings', { idempotency_key: 'bk-' + h.id + '-r2', booking });
        if (isCustomerError(br)) {
          await new Promise(r => setTimeout(r, 5000));
          br = await sq('POST', '/v2/bookings', { idempotency_key: 'bk-' + h.id + '-r3', booking });
        }
      }
    }
    // 年末年始：年末年始のサービス（オンライン予約OFF）で入れられなかった時は、
    //   空きを確認した今までのサービスで入れ直す（お支払いは年末年始の料金で済んでいる）
    if (!br.ok && h.nenmatsu && h.baseVariation && h.baseVariation !== h.variation) {
      console.error('[年末年始] 年末年始のサービスで予約できなかったため、今までのサービスで入れ直します:', JSON.stringify(br.data.errors || br.data).slice(0, 300));
      const cb = await sq('GET', '/v2/catalog/object/' + h.baseVariation);
      const bver = cb.data.object && cb.data.object.version;
      if (bver) {
        booking.appointment_segments = [{ team_member_id: h.team, service_variation_id: h.baseVariation, service_variation_version: bver }];
        booking.seller_note = booking.seller_note.replace('【年末年始料金】', '【年末年始料金・決済済み（カレンダーは通常メニューで登録）】');
        br = await sq('POST', '/v2/bookings', { idempotency_key: 'bk-' + h.id + '-base', booking });
      }
    }
    if (br.ok) {
      notifyStore(h);          // お店へ予約通知（Squareは API 経由だと通知を送らないため）
      // ※「注文の自動完了」はここでは行わない。
      //   決済直後に注文を変更すると、お客様の画面に「ご注文が完了しませんでした」と
      //   誤ったエラーが出てしまうため。完了処理は10分後に安全に行う（下記）。
      const oid = h.order_id;
      setTimeout(() => { completeOrder(oid); }, 10 * 60 * 1000);
    }
    if (!br.ok) {
      // ★万一この枠が埋まっていた場合（要対応：返金や別時間のご案内）
      console.error('[要対応] 決済済みだが予約作成に失敗:', h.name, h.tel, h.start_at,
        JSON.stringify(br.data.errors || br.data));
      // 連絡に必要な項目だけ保存する（住所・ご要望など不要な個人情報は保存しない）
      const fails = loadFailures();
      fails.push({
        at: new Date().toISOString(),
        name: h.name, tel: h.tel, email: h.email,
        label: h.label, people: h.people, start_at: h.start_at,
        errors: br.data.errors || null
      });
      saveFailures(fails);
      notifyFailure(h, '決済は完了しましたが、Squareに予約を作成できませんでした（その枠がすでに埋まっていた等）。');
    }
  } catch (e) {
    console.error('[要対応] 予約作成で例外:', String(e));
    // 通信エラーなどで、予約が作れたかどうか分からない場合も、お店に確認してもらう
    try {
      const fails = loadFailures();
      fails.push({
        at: new Date().toISOString(),
        name: h.name, tel: h.tel, email: h.email,
        label: h.label, people: h.people, start_at: h.start_at,
        errors: [{ detail: '予約作成中にエラー（作成できたか不明）: ' + String(e).slice(0, 200) }]
      });
      saveFailures(fails);
    } catch (e2) {}
    notifyFailure(h, '予約の作成中にエラーが起きたため、予約が作れたかどうか分かりません。Squareのカレンダーを確認してください。');
  }
}

// 270分プラン：お支払いのあと、Squareに予約を作る（2026-12追加・12/4 作り方を変更）
//   ① まず「270分貸切＋喫茶室」の予約を1つ（4時間半）で入れる
//      → カレンダーに正しい名前と金額で出て、お客様への確認メールも1通になる
//   ② Squareに断られたら（間の清掃30分にぶつかる等）、2つに分けて入れる
//      1枠目：270分のサービス（120分に縮めて）／だめなら120分（平日用）のサービス　… お客様を結びつける
//      2枠目：「（2枠目）」の0円サービス／なければ120分（平日用）のサービス　… お客様を結びつけない（確認メールを2通にしないため）
//   お客様情報の探し方・作り方は、ふつうの予約（createBookingFromHold）と同じ
async function createBookings270(h) {
  const segLabel = i => h.label + '（' + (i + 1) + '枠目）';
  const failSeg = (i, errors, reason) => {
    try {
      const fails = loadFailures();
      fails.push({ at: new Date().toISOString(), name: h.name, tel: h.tel, email: h.email,
        label: segLabel(i), people: h.people, start_at: h.segs[i].start_at, errors: errors || null });
      saveFailures(fails);
    } catch (e) {}
    notifyFailure(Object.assign({}, h, { start_at: h.segs[i].start_at, label: segLabel(i) }), reason);
  };
  let okCount = 0;
  try {
    const locId = await getLocationId();
    let customerId = null;
    const address = h.addr ? { address_line_1: h.addr, country: 'JP' } : undefined;
    if (address && h.zip) address.postal_code = h.zip;
    const custFields = () => {
      const b = {};
      if (h.lastName || h.firstName) { b.family_name = h.lastName || ''; b.given_name = h.firstName || ''; }
      else b.given_name = h.name;
      if (h.telE164) b.phone_number = h.telE164;
      if (h.email) b.email_address = h.email;
      if (address) b.address = address;
      return b;
    };
    if (h.telE164) {
      const search = await sq('POST', '/v2/customers/search', { limit: 1, query: { filter: { phone_number: { exact: h.telE164 } } } });
      const found = (search.data.customers || [])[0];
      h.repeat = found ? 'リピーター' : '新規';
      if (found) {
        customerId = found.id;
        const upd = custFields(); delete upd.phone_number;
        const ur = await sq('PUT', '/v2/customers/' + customerId, upd);
        if (!ur.ok && (ur.status === 404 || JSON.stringify(ur.data.errors || []).includes('NOT_FOUND'))) customerId = null;
      }
    }
    if (!customerId) {
      const cr = await sq('POST', '/v2/customers', Object.assign({ idempotency_key: 'cus-' + h.id, note: 'Webサイト予約' }, custFields()));
      customerId = cr.data.customer && cr.data.customer.id;
    }
    const isCustomerError = r => !r.ok && JSON.stringify(r.data.errors || []).includes('customer_id');
    let remadeCustomer = false;
    const versionOf = async vid => {
      if (!vid) return null;
      const co = await sq('GET', '/v2/catalog/object/' + vid);
      return (co.data.object && co.data.object.version) || null;
    };
    const noteBase = ' / ' + h.name + '様 / TEL:' + h.tel + (h.email ? ' / ' + h.email : '') + (h.addr ? ' / ご住所:' + h.addr : '')
      + ' / 規約・キャンセルポリシー同意:済(' + (h.terms_agreed_at || '日時不明') + ')';
    // 予約を1つ作る（お客様を結びつける時は、お客様が見つからないエラーのやり直しもする）
    const tryBook = async (key, start, team, vid, minutes, withCustomer, sellerNote, customerNote) => {
      const version = await versionOf(vid);
      if (!version) return { ok: false, data: { errors: [{ detail: 'メニューが見つかりません: ' + vid }] } };
      const seg = { team_member_id: team, service_variation_id: vid, service_variation_version: version };
      if (minutes) seg.duration_minutes = minutes;
      const booking = { location_id: locId, start_at: start, seller_note: sellerNote, customer_note: customerNote || '', appointment_segments: [seg] };
      if (withCustomer && customerId) booking.customer_id = customerId;
      let br = await sq('POST', '/v2/bookings', { idempotency_key: key, booking });
      if (withCustomer && isCustomerError(br)) {
        await new Promise(r => setTimeout(r, 3000));
        br = await sq('POST', '/v2/bookings', { idempotency_key: key + '-r1', booking });
      }
      if (withCustomer && isCustomerError(br) && !remadeCustomer) {
        remadeCustomer = true;
        const cr2 = await sq('POST', '/v2/customers', Object.assign({ idempotency_key: 'cus2-' + h.id, note: 'Webサイト予約' }, custFields()));
        const newId = cr2.data.customer && cr2.data.customer.id;
        if (newId) {
          customerId = newId; booking.customer_id = newId;
          await new Promise(r => setTimeout(r, 2000));
          br = await sq('POST', '/v2/bookings', { idempotency_key: key + '-r2', booking });
        }
      }
      return br;
    };

    // ① 270分の予約を1つで入れる
    const s0 = h.segs[0];
    const one = await tryBook('bk-' + h.id + '-one', s0.start_at, s0.team, h.variation, 0, true,
      'Webサイト予約【決済済み】' + h.label + ' ' + h.people + '名 / 4時間半（2枠分・間の30分もご利用可）' + noteBase, h.note || '');
    if (one.ok) { okCount = 2; }
    else {
      console.error('270分プラン：1つの予約では入らなかったため、2つに分けて入れます:', JSON.stringify(one.data.errors || one.data).slice(0, 300));
      // ② 2つに分けて入れる
      const cat = await findKissa270().catch(() => ({}));
      const room = KISSA270_PLANS[h.plan];
      const second = cat[room + '_2nd'];
      for (let i = 0; i < h.segs.length; i++) {
        const s = h.segs[i];
        const note = 'Webサイト予約【決済済み】' + h.label + '（' + (i + 1) + '枠目／2枠セット）' + h.people + '名'
          + (i === 1 ? ' / お支払いは1枠目にまとめて済み' : '') + noteBase;
        let br;
        try {
          if (i === 0) {
            br = await tryBook('bk-' + h.id + '-s0a', s.start_at, s.team, h.variation, 120, true, note, h.note || '');
            if (!br.ok) br = await tryBook('bk-' + h.id + '-s0', s.start_at, s.team, s.variation, 0, true, note, h.note || '');
          } else {
            br = second ? await tryBook('bk-' + h.id + '-s1a', s.start_at, s.team, second.id, 120, false, note, '') : { ok: false, data: {} };
            if (!br.ok) br = await tryBook('bk-' + h.id + '-s1', s.start_at, s.team, s.variation, 0, false, note, '');
          }
        } catch (e) {
          console.error('[要対応] 270分プラン：' + (i + 1) + '枠目の予約作成で例外:', String(e));
          failSeg(i, [{ detail: '予約作成中にエラー（作成できたか不明）: ' + String(e).slice(0, 200) }],
            '270分プランの' + (i + 1) + '枠目の予約作成中にエラーが起きたため、予約が作れたかどうか分かりません。Squareのカレンダーを確認してください。');
          continue;
        }
        if (br.ok) okCount++;
        else {
          console.error('[要対応] 270分プラン：決済済みだが' + (i + 1) + '枠目の予約作成に失敗:', h.name, s.start_at, JSON.stringify(br.data.errors || br.data));
          failSeg(i, br.data.errors, '決済は完了しましたが、270分プランの' + (i + 1) + '枠目を、Squareに予約できませんでした（その枠がすでに埋まっていた等）。');
        }
      }
    }
  } catch (e) {
    console.error('[要対応] 270分プラン：予約作成で例外:', String(e));
    failSeg(0, [{ detail: '予約作成中にエラー（作成できたか不明）: ' + String(e).slice(0, 200) }],
      '270分プランの予約作成中にエラーが起きたため、予約が作れたかどうか分かりません。Squareのカレンダーで確認してください。');
  }
  if (okCount > 0) {
    notifyStore(h);
    const oid = h.order_id;
    setTimeout(() => { completeOrder(oid); }, 10 * 60 * 1000);
  }
}

// 決済済みなのに予約が作れなかった時、お店にすぐ「要対応」メールを送る
//   （データ画面の赤い警告だけでは、画面を開くまで気づけないため）
function notifyFailure(h, reason) {
  try {
    const jp = jstParts(h.start_at);
    const body = [
      '【NOGIKU・要対応】お支払い済みのご予約で問題が起きました',
      '',
      reason,
      '',
      'プラン : ' + (h.label || ''),
      '人数   : ' + (h.people || '') + '名',
      '日時   : ' + jp.date + ' ' + jp.time + '〜',
      '',
      'お名前 : ' + (h.name || '') + ' 様',
      'お電話 : ' + (h.tel || ''),
      'メール : ' + (h.email || '（未入力）'),
      '',
      '▼ 対応のお願い',
      '1. Squareのカレンダーで、この日時に予約が入っているか確認してください。',
      '2. 入っていない場合は、お客様に連絡し、別の時間のご案内か、',
      '   Squareの「お取引」からの返金をお願いします。',
      '※ データ画面の上部にも、赤い警告として表示されています。'
    ].join('\n');
    const subject = '【NOGIKU・要対応】決済済みの予約で問題（' + jp.date + ' ' + jp.time + '）';
    sendStoreAlert(subject, body);
  } catch (e) { console.error('要対応メールのエラー:', String(e)); }
}

// 予約し直しで古い決済ページを消せなかった時、お店に知らせる（2026-10-31追加）
//   二重払いが起きる可能性があるため。起きなければ対応は不要。
function notifyRetireFailure(h, why) {
  try {
    const jp = jstParts(h.start_at);
    const body = [
      '【NOGIKU・確認のお願い】古い決済ページを無効にできませんでした',
      '',
      'お客様が予約をし直した際、前に開いた決済ページを自動で消せませんでした（' + (why || '') + '）。',
      'このお客様が古いページでも支払った場合、同じ予約で2回お支払いが発生する可能性があります。',
      '',
      'プラン : ' + (h.label || ''),
      '人数   : ' + (h.people || '') + '名',
      '日時   : ' + jp.date + ' ' + jp.time + '〜',
      'お名前 : ' + (h.name || '') + ' 様',
      'お電話 : ' + (h.tel || ''),
      '',
      '▼ 対応のお願い',
      'Squareの「お取引」で、このお客様の同じ日時のお支払いが2件ないか確認してください。',
      '2件あれば、1件を返金してください。1件だけなら対応は不要です。'
    ].join('\n');
    const subject = '【NOGIKU・確認】決済ページの二重化の可能性（' + jp.date + ' ' + jp.time + '）';
    sendStoreAlert(subject, body);
  } catch (e) { console.error('確認メールのエラー:', String(e)); }
}

// ==========================================================================
// 行動ログ（個人が特定できない統計用。名前・電話・メールは記録しません）
//   どの枠が選ばれたか／どこまで進んだか／どの地域からか
// ==========================================================================
const LOG_PATH = path.join(__dirname, 'analytics.csv');
const LOG_HEADER = '記録日時(JST),段階,プラン,部屋,人数,予約日,予約時刻,曜日区分,都道府県,金額,セッションID,新規/リピーター,流入元,何日前,端末,市区町村,支払い方法,最初の流入,最後の流入,返金額,オプション\n';
const LOG_NAMES = LOG_HEADER.trim().split(',');
const LOG_COLS = LOG_NAMES.length;
// 2026-09-28に「市区町村」列を追加。古いanalytics.csvの見出し行に列名が無ければ、最初の1回だけ見出しを付け足す
// （データの行はそのまま。古い行の市区町村は空欄として扱われる）
let logHeaderChecked = false;
function ensureLogHeader() {
  if (logHeaderChecked) return;
  logHeaderChecked = true;
  try {
    if (!fs.existsSync(LOG_PATH)) return;
    const csv = fs.readFileSync(LOG_PATH, 'utf8');
    const nl = csv.indexOf('\n');
    const first = (nl >= 0 ? csv.slice(0, nl) : csv).replace(/\r$/, '');
    // 後から追加した列（市区町村・支払い方法）のうち、見出しに無いものを右端に付け足す
    const have = first.replace(/^\ufeff/, '').split(',');
    const missing = ['市区町村', '支払い方法', '最初の流入', '最後の流入', '返金額', 'オプション'].filter(c => have.indexOf(c) === -1);
    if (!missing.length) return;
    fs.writeFileSync(LOG_PATH, first + ',' + missing.join(',') + (nl >= 0 ? csv.slice(nl) : '\n'));
  } catch (e) {}
}
ensureLogHeader();
// extras に { 市区町村: '由布市', 支払い方法: '…' } のように渡すと、列の数をそろえた上で該当の列に入れる
//   （文字列を渡した場合は「市区町村」として扱う：以前の呼び出し方との互換）
function logEvent(row, extras) {
  try {
    if (!fs.existsSync(LOG_PATH)) fs.writeFileSync(LOG_PATH, '﻿' + LOG_HEADER);
    else ensureLogHeader();
    if (typeof extras === 'string') extras = { '市区町村': extras };
    const keys = Object.keys(extras || {}).filter(k => extras[k] !== undefined && extras[k] !== null && extras[k] !== '');
    if (keys.length) {
      row = row.slice();
      while (row.length < LOG_COLS) row.push('');
      keys.forEach(k => { const i = LOG_NAMES.indexOf(k); if (i >= 0) row[i] = extras[k]; });
      while (row.length && row[row.length - 1] === '') row.pop();
    }
    const esc = v => {
      let s = String(v == null ? '' : v);
      if (/^[=+@\t\r]/.test(s) || /^-[^0-9]/.test(s)) s = "'" + s;  // 表計算ソフトで数式として動かないように
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    fs.appendFileSync(LOG_PATH, row.map(esc).join(',') + '\n');
  } catch (e) {}
}
function jstNow() {
  return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
}
// analytics.csv を読み込んで、1行=1オブジェクトの配列にする（ダッシュボード表示・キャンセル処理で共用）
function loadAnalyticsRows() {
  let rows = [];
  try {
    const csv = fs.readFileSync(LOG_PATH, 'utf8').replace(/^﻿/, '');
    const lines = csv.split('\n').filter(l => l.trim());
    const head = lines.shift().split(',');
    rows = lines.map(line => {
      // 簡易CSVパース（"..." の中のカンマに対応）
      const cells = []; let cur = ''; let q = false;
      for (const ch of line) {
        if (ch === '"') q = !q;
        else if (ch === ',' && !q) { cells.push(cur); cur = ''; }
        else cur += ch;
      }
      cells.push(cur);
      const o = {};
      head.forEach((h, i) => o[h] = (cells[i] || '').trim());
      return o;
    });
  } catch (e) {}
  return applyBookingEdits(rows);
}
// ---- 予約の変更（2026-11追加） ----
//   管理画面で利用日・時刻・部屋・プラン・人数・金額を直すと、「⑦予約変更」の行を足す（元の行は消さない）
//   読み込むときに、その予約の一番新しい「⑦予約変更」を元の③決済完了の行に当てる。「⑦変更を戻す」なら元のまま
//   Squareのカレンダーは変わらない（Squareで別に直す）
const EDIT_FIELDS = ['予約日', '予約時刻', 'プラン', '部屋', '人数', '金額', '曜日区分'];
function applyBookingEdits(rows) {
  const last = {};
  rows.forEach(r => {
    if ((r['段階'] === '⑦予約変更' || r['段階'] === '⑦変更を戻す') && r['セッションID']) last[r['セッションID']] = r;
  });
  rows.forEach(r => {
    if (r['段階'] !== '③決済完了' || !r['セッションID']) return;
    const e = last[r['セッションID']];
    if (!e || e['段階'] !== '⑦予約変更') return;
    const orig = {};
    EDIT_FIELDS.forEach(f => { orig[f] = r[f]; if (e[f] !== undefined && e[f] !== '') r[f] = e[f]; });
    r._orig = orig;
    r._editedAt = e['記録日時(JST)'] || '';
  });
  return rows;
}
function escHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
// キャンセル処理・取り消しの確認画面（共通の簡単なテンプレート）
function simpleConfirmPage(heading, bodyHtml, actionHref, actionLabel, backHref) {
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escHtml(heading)} - NOGIKU 予約データ</title>
<style>
  body{margin:0;background:#efe8d4;color:#2b2620;font-family:"Hiragino Sans","Yu Gothic",-apple-system,sans-serif;line-height:1.8;}
  .wrap{max-width:520px;margin:60px auto;padding:0 20px;}
  .card{background:#fff;border:1px solid #d9cfae;border-radius:16px;padding:28px 24px;}
  h1{font-size:18px;margin:0 0 16px;}
  p{font-size:14px;margin:0 0 12px;}
  .btn{display:inline-block;padding:11px 22px;border-radius:100px;text-decoration:none;font-weight:800;font-size:14px;margin:6px 8px 0 0;}
  .btn.go{background:#a33;color:#fff;}
  .btn.back{background:#fff;color:#2b2620;border:1px solid #d9cfae;}
</style></head>
<body><div class="wrap"><div class="card">
  <h1>${escHtml(heading)}</h1>
  ${bodyHtml}
  <div style="margin-top:20px;">
    ${actionHref ? `<a class="btn go" href="${actionHref}">${escHtml(actionLabel)}</a>` : ''}
    <a class="btn back" href="${backHref}">戻る</a>
  </div>
</div></div></body></html>`;
}
// キャンセル・一部返金で「お客様に返した金額」を入れる画面（2026-11-03追加）
//   kind：'cancel'（キャンセルにする）／'partial'（キャンセルせず一部だけ返す）
//   入れるのは「返した金額」。Squareで返金するときに打ち込む数字と同じにして、書き写しやすくしている
function refundFormPage(kind, target, id, key, current) {
  const amt = parseInt(target['金額'] || '0', 10) || 0;
  const isCancel = kind === 'cancel';
  const heading = isCancel ? 'キャンセルの記録' : '一部返金の記録';
  const action = isCancel ? '/do-cancel' : '/do-refund';
  const half = Math.round(amt / 2);
  const cur = (current === undefined || current === null) ? null : current;
  // 最初に選んでおく項目（すでに記録があれば、その内容）
  let sel = isCancel ? 'full' : 'custom';
  if (cur !== null) sel = (isCancel && cur === amt) ? 'full' : (isCancel && cur === half) ? 'half' : 'custom';
  const v = cur !== null && sel === 'custom' ? cur : '';
  const chk = m => (sel === m ? ' checked' : '');
  const opts = isCancel ? `
      <label class="opt"><input type="radio" name="mode" value="full"${chk('full')}> 全額を返した（¥${amt.toLocaleString()}）</label>
      <label class="opt"><input type="radio" name="mode" value="half"${chk('half')}> 半額を返した（¥${half.toLocaleString()}）</label>
      <label class="opt"><input type="radio" name="mode" value="custom"${chk('custom')}> 金額を入力する</label>`
    : `<input type="hidden" name="mode" value="custom">`;
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escHtml(heading)} - NOGIKU 予約データ</title>
<style>
  body{margin:0;background:#efe8d4;color:#2b2620;font-family:"Hiragino Sans","Yu Gothic",-apple-system,sans-serif;line-height:1.8;}
  .wrap{max-width:520px;margin:60px auto;padding:0 20px;}
  .card{background:#fff;border:1px solid #d9cfae;border-radius:16px;padding:28px 24px;}
  h1{font-size:18px;margin:0 0 16px;}
  p{font-size:14px;margin:0 0 12px;}
  .opt{display:block;padding:10px 12px;border:1px solid #d9cfae;border-radius:10px;margin:0 0 8px;font-size:14px;cursor:pointer;}
  .amt{display:flex;align-items:center;gap:8px;margin:4px 0 14px;font-size:14px;}
  .amt input{width:140px;padding:9px 10px;border:1px solid #d9cfae;border-radius:8px;font-size:16px;font-family:inherit;}
  .left{background:#f6f1e3;border-radius:10px;padding:12px 14px;font-size:14px;margin:0 0 6px;}
  .left b{font-size:18px;}
  .btn{display:inline-block;padding:11px 22px;border-radius:100px;text-decoration:none;font-weight:800;font-size:14px;margin:6px 8px 0 0;border:none;cursor:pointer;font-family:inherit;}
  .btn.go{background:#a33;color:#fff;}
  .btn.back{background:#fff;color:#2b2620;border:1px solid #d9cfae;}
</style></head>
<body><div class="wrap"><div class="card">
  <h1>${escHtml(heading)}</h1>
  <p>${escHtml(target['予約日'])} ${escHtml(target['予約時刻'])}〜<br>
  ${escHtml(target['プラン'])} ${escHtml(target['部屋'])} / ${escHtml(target['人数'])}名<br>
  お支払い金額：¥${amt.toLocaleString()}</p>
  <form method="get" action="${action}" id="f">
    <input type="hidden" name="id" value="${escHtml(id)}">
    <input type="hidden" name="key" value="${escHtml(key)}">
    <p style="font-weight:700;margin-top:18px;">お客様に返した金額</p>
    ${opts}
    <div class="amt" id="amtRow"><span>¥</span><input type="number" name="refund" id="refund" min="0" max="${amt}" step="1" inputmode="numeric" value="${v}" placeholder="例：5000"></div>
    <div class="left">売上として残る金額：<b id="left">—</b></div>
    <p style="font-size:12.5px;color:#83795f;">※ ここで記録しても、お客様への返金は行われません。返金はSquareで行い、そのとき返した金額をここに入れてください。${isCancel ? '<br>※ 後から「返金額を直す」「キャンセルを取り消す」で直せます。' : '<br>※ 0を入れると「一部返金なし」に戻ります。'}</p>
    <div style="margin-top:16px;">
      <button type="submit" class="btn go">この内容で記録する</button>
      <a class="btn back" href="/dashboard?key=${encodeURIComponent(key)}">戻る</a>
    </div>
  </form>
</div></div>
<script>
  (function(){
    var amt = ${amt}, half = ${half};
    var f = document.getElementById('f'), inp = document.getElementById('refund'), row = document.getElementById('amtRow'), left = document.getElementById('left');
    function mode(){ var m = f.querySelector('input[name="mode"]:checked') || f.querySelector('input[name="mode"]'); return m ? m.value : 'custom'; }
    function back(){ var m = mode(); if (m === 'full') return amt; if (m === 'half') return half; var n = parseInt(inp.value, 10); return isNaN(n) ? null : n; }
    function upd(){
      row.style.display = mode() === 'custom' ? '' : 'none';
      var b = back();
      if (b === null) { left.textContent = '—'; return; }
      if (b < 0 || b > amt) { left.textContent = '金額が正しくありません（0〜' + amt.toLocaleString() + '円）'; return; }
      left.textContent = '¥' + (amt - b).toLocaleString();
    }
    f.addEventListener('change', upd); inp.addEventListener('input', upd);
    f.addEventListener('submit', function(e){
      var b = back();
      if (b === null || b < 0 || b > amt) { e.preventDefault(); alert('返した金額を、0〜' + amt.toLocaleString() + '円で入力してください'); inp.focus(); }
    });
    upd();
  })();
</script>
</body></html>`;
}
// 返金額の入力を読み取る（全額・半額・金額指定）。正しくなければ null
function readRefund(q, amt) {
  const mode = q.get('mode');
  if (mode === 'full') return amt;
  if (mode === 'half') return Math.round(amt / 2);
  const raw = String(q.get('refund') || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[^0-9]/g, '');
  if (raw === '') return null;
  const n = parseInt(raw, 10);
  return (n >= 0 && n <= amt) ? n : null;
}
function jstParts(isoUtc) {
  const d = new Date(new Date(isoUtc).getTime() + 9 * 3600000);
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
}
const ROOM_LABEL = { amaterasu: '天照', tsukuyomi: '月読' };
function planParts(plan) {
  if (!plan) return { name: '', room: '' };
  if (plan.startsWith('ryokan180_')) return { name: '180分旅館', room: ROOM_LABEL[plan.replace('ryokan180_', '')] || '' };
  if (KISSA270_PLANS[plan]) return { name: '270分貸切＋喫茶室', room: ROOM_LABEL[KISSA270_PLANS[plan]] || '' };
  return { name: '120分', room: ROOM_LABEL[plan.replace('120', '')] || '' };
}
// どこから来たお客様か（Instagram・検索・直接など）
// 流入元の名前をそろえる（2026-10-13）
//   アプリによっては日本語の目印が「Google%E3%83%9E…」のように記号のまま届くので、日本語に戻す
function normSrc(k) {
  let u = String(k == null ? '' : k);
  for (let i = 0; i < 3 && /%[0-9A-Fa-f]{2}/.test(u); i++) {
    try { const d = decodeURIComponent(u); if (d === u) break; u = d; } catch (e) { break; }
  }
  return u;
}
// Squareの決済ページから戻ってきた人（すでに支払い済み）は、新しく来た人として数えない
const isCheckoutReturn = k => /checkout\.square\.site|square\.link/i.test(String(k || ''));

function sourceLabel(ref, utm) {
  if (utm) return normSrc(utm).slice(0, 40);  // ?utm=... が付いていればそれを優先
  if (!ref) return '直接・不明';
  const r = String(ref).toLowerCase();
  if (r.includes('instagram') || r.includes('l.instagram')) return 'Instagram';
  if (r.includes('google')) return 'Google検索';
  if (r.includes('yahoo')) return 'Yahoo検索';
  if (r.includes('t.co') || r.includes('twitter') || r.includes('x.com')) return 'X(Twitter)';
  if (r.includes('facebook')) return 'Facebook';
  if (r.includes('line')) return 'LINE';
  if (r.includes('tiktok')) return 'TikTok';
  if (r.includes('nogiku')) return 'サイト内';
  try { return new URL(ref).hostname; } catch (e) { return 'その他'; }
}
// 30日間覚えている「最初に来た場所」「最後に来た場所」（予約ページから fu/fr・lu/lr で届く）
function touchLabels(q) {
  const lab = (u, r) => (u || r) ? sourceLabel(r || '', u || '') : '直接・不明';
  const has = k => !!(q.get(k + 'u') || q.get(k + 'r'));
  return { first: has('f') ? lab(q.get('fu'), q.get('fr')) : '', last: has('l') ? lab(q.get('lu'), q.get('lr')) : '' };
}
// スマホかパソコンか
function deviceLabel(ua) {
  if (!ua) return '';
  const u = String(ua).toLowerCase();
  if (u.includes('ipad') || (u.includes('android') && !u.includes('mobile'))) return 'タブレット';
  if (u.includes('iphone') || u.includes('android') || u.includes('mobile')) return 'スマホ';
  return 'パソコン';
}
// 予約日の何日前に申し込まれたか
function daysAhead(startAtUtc) {
  const days = (new Date(startAtUtc).getTime() - Date.now()) / 86400000;
  return Math.max(0, Math.round(days));
}

// 住所から都道府県だけ取り出す（市区町村以下は記録しない）
function prefOnly(addr) {
  if (!addr) return '';
  const m = String(addr).match(/^(北海道|東京都|京都府|大阪府|.{2,3}[県])/);
  return m ? m[1] : '';
}

// 住所から市区町村の名前だけ取り出す（番地・建物名は記録しない）
//   例：「大分県由布市湯布院町川上…」→「由布市」／「福岡県福岡市博多区…」→「福岡市」（区は記録しない）
//       「大分県玖珠郡九重町…」→「九重町」（郡は省く）／「東京都新宿区…」→「新宿区」（東京23区は区まで）
//   名前の途中に「市・町・村」が入る地名は、下の一覧で先に判定する
const CITY_SPECIAL = ['四日市市', '廿日市市', '野々市市', '大町市', '十日町市', '武蔵村山市', '東村山市', '村山市',
  '村上市', '田村市', '大村市', '羽村市', '町田市', '市川市', '市原市', '市川三郷町', '市貝町'];
function cityOnly(addr) {
  if (!addr) return '';
  let s = String(addr).replace(/\s/g, '');
  const pref = prefOnly(s);
  if (pref) s = s.slice(pref.length);
  const sp = CITY_SPECIAL.find(c => s.startsWith(c));
  if (sp) return sp;
  // 「〇〇郡△△町」は郡を省いて町村名だけ
  const g = s.match(/^(.{1,4}?)郡(.{1,6}?[町村])/);
  if (g) return g[2];
  // 1文字目以降で最初に出てくる「市」「町」「村」（東京都だけは「区」も）までを市区町村名とみなす
  const re = pref === '東京都' ? /^(.{1,7}?[市区町村])/ : /^(.{1,7}?[市町村])/;
  const m = s.match(re);
  return m ? m[1] : '';
}

// ==========================================================================
// 「注文」を自動で完了にする
//   サウナの予約では商品の受け渡し管理は不要なので、
//   決済＆予約作成が済んだら注文を完了扱いにして、通知バッジを残さない
// ==========================================================================
async function completeOrder(orderId) {
  if (!orderId) return;
  try {
    const or = await sq('GET', '/v2/orders/' + orderId);
    const order = or.data.order;
    if (!order) return;
    const locId = order.location_id || await getLocationId();

    // 受け渡し情報（fulfillment）があれば完了にする
    const fulfillments = order.fulfillments || [];
    if (fulfillments.length) {
      const updated = fulfillments
        .filter(f => f.state !== 'COMPLETED' && f.state !== 'CANCELED')
        .map(f => ({ uid: f.uid, state: 'COMPLETED' }));
      if (updated.length) {
        await sq('PUT', '/v2/orders/' + orderId, {
          idempotency_key: 'ful-' + orderId,
          order: { location_id: locId, version: order.version, fulfillments: updated }
        });
      }
    }

    // 注文そのものも「完了」にする
    const fresh = await sq('GET', '/v2/orders/' + orderId);
    const ver = (fresh.data.order && fresh.data.order.version) || order.version;
    if ((fresh.data.order || order).state !== 'COMPLETED') {
      await sq('PUT', '/v2/orders/' + orderId, {
        idempotency_key: 'cmp-' + orderId,
        order: { location_id: locId, version: ver, state: 'COMPLETED' }
      });
    }
  } catch (e) { console.error('注文完了処理エラー:', String(e)); }
}

// ==========================================================================
// お店への予約通知
//   SquareはAPI経由の予約だとお店に通知を送らないため、こちらから知らせる
//   （サーバーの mail コマンドを使用。届かない場合は notifications.json に残る）
// ==========================================================================
const STORE_EMAIL = 'nogikusauna@gmail.com';

// ---- お店への緊急連絡（Googleの仕組み経由で Gmail に届ける）（2026-11-02追加） ----
//   以前はサーバーから直接メールを送っていたが、Gmail に「送り主の身元が確認できない」として
//   すべて拒否されていた（550-5.7.26）。そのため Google Apps Script の URL に内容を送り、
//   Google から nogikusauna@gmail.com に届けてもらう。
//   URL は alert_url.txt（このファイルと同じ場所・GitHubには置かない）に1行で保存する。
const ALERT_PATH = path.join(__dirname, 'alert_url.txt');
function sendStoreAlert(subject, body) {
  let url = '';
  try { url = fs.readFileSync(ALERT_PATH, 'utf8').trim(); } catch (e) {}
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) {
    console.error('[お店への連絡が未設定] ' + subject);
    return;
  }
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
               body: JSON.stringify({ subject: subject, body: body }), redirect: 'follow' })
    .then(r => { if (!r.ok) console.error('お店への連絡に失敗:', r.status, subject); })
    .catch(e => console.error('お店への連絡に失敗:', String(e), subject));
}
const NOTIFY_PATH = path.join(__dirname, 'notifications.json');
function notifyStore(h) {
  // 新しい予約のお知らせメールは送らない（2026-11-02変更）
  //   Square から同じ内容の通知が届くため。以前のメールは Gmail に拒否されて届かず、
  //   お客様情報を含む返送メールがサーバー内にたまる原因になっていた。
  //   ここでは、お客様情報を含まない記録（日時・プラン・人数）だけを残す。
  const jp = jstParts(h.start_at);
  try {
    let list = [];
    try { list = JSON.parse(fs.readFileSync(NOTIFY_PATH, 'utf8')); } catch (e) {}
    list.push({ at: jstNow(), date: jp.date, time: jp.time, plan: h.label, people: h.people });
    if (list.length > 200) list = list.slice(-200);
    fs.writeFileSync(NOTIFY_PATH, JSON.stringify(list, null, 2));
  } catch (e) {}
}

// 決済済みなのに予約が作れなかったケースの記録（お店が確認するため）
//   ※ 連絡に必要な氏名・電話・メールのみ保存し、住所などは保存しない。
//     30日を過ぎた記録は読み込み時に自動で削除する（対応済みのはずのため）
const FAIL_PATH = path.join(__dirname, 'failures.json');
const FAILURE_RETENTION_MS = 30 * 24 * 3600 * 1000;
function loadFailures() {
  try {
    const list = JSON.parse(fs.readFileSync(FAIL_PATH, 'utf8'));
    const cutoff = Date.now() - FAILURE_RETENTION_MS;
    const kept = list.filter(f => new Date(f.at).getTime() > cutoff);
    if (kept.length !== list.length) saveFailures(kept);
    return kept;
  } catch (e) { return []; }
}
function saveFailures(list) { try { fs.writeFileSync(FAIL_PATH, JSON.stringify(list, null, 2)); } catch (e) {} }

setInterval(sweepPending, 20 * 1000); // 20秒ごとに確認（決済後すぐ予約を作るため）
setTimeout(sweepPending, 10 * 1000);  // 起動直後にも1回

// ==========================================================================
// データ分析ダッシュボード（お店の判断に使う画面）
// ==========================================================================
// ==========================================================================
// サイトに来た人の数（日ごと・流入元ごとの合計だけを残す。個人は記録しない）
//   visits.json = { "2026-10-06": { "Instagram": 12, "Googleマップ": 3 }, ... }
// ==========================================================================
const VISITS_PATH = path.join(__dirname, 'visits.json');
// 1日1人として数えた「来た人」（2026-11追加）。同じ人が同じ日に何回来ても1人。形は visits.json と同じ
//   見分けはお客様の端末に残した「最後に数えた日付」だけで行い、サーバーには個人を記録しない
const VISITORS_PATH = path.join(__dirname, 'visitors.json');
function loadVisits(p) { try { return JSON.parse(fs.readFileSync(p || VISITS_PATH, 'utf8')) || {}; } catch (e) { return {}; } }
function addVisit(src, p) {
  try {
    const file = p || VISITS_PATH;
    const v = loadVisits(file);
    const d = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const day = v[d] || (v[d] = {});
    if (!(src in day) && Object.keys(day).length >= 300) src = 'その他';  // いたずらで種類が増えすぎないように
    day[src] = (day[src] || 0) + 1;
    fs.writeFileSync(file, JSON.stringify(v));
  } catch (e) {}
}
// 期間内の合計（from/to は 'YYYY-MM-DD'、空なら制限なし）
function sumVisits(from, to, p) {
  const v = loadVisits(p), m = {};
  Object.keys(v).forEach(d => {
    if (from && d < from) return;
    if (to && d > to) return;
    Object.entries(v[d] || {}).forEach(([k, n]) => {
      if (isCheckoutReturn(k)) return;          // 決済から戻ってきた人は除く（これまでの分も）
      const kk = normSrc(k);                    // 記号のままの「Googleマップ」もまとめる
      m[kk] = (m[kk] || 0) + n;
    });
  });
  return m;
}
// 予約ページの中で見られたもの（180分旅館とは？／部屋の写真・動画）。日ごと・項目ごとの人数だけを残す
//   views.json = { "2026-10-17": { "r180": 3, "ama_photo": 5, ... } }
const VIEWS_PATH = path.join(__dirname, 'views.json');
const VIEW_KEYS = { r180: '180分旅館とは？', ama_photo: 'アマテラス　写真', ama_video: 'アマテラス　動画', tsu_photo: 'ツクヨミ　写真', tsu_video: 'ツクヨミ　動画', k270: '270分貸切とは？', pw_room: 'パウダールーム　詳しく見る', pw_set: 'パウダールーム＋おでん缶　詳しく見る',
  top_ama: 'トップ「天照を詳しく見る」', top_tsu: 'トップ「月読を詳しく見る」', top_r180: 'トップ「180分旅館を詳しく見る」',
  r180p_ama: '180分旅館ページ「天照を詳しく見る」', r180p_tsu: '180分旅館ページ「月読を詳しく見る」' };
const VIEW_CLICK = { top_ama: 1, top_tsu: 1, top_r180: 1, r180p_ama: 1, r180p_tsu: 1 };  // これは「押された回数」で数える
function loadViews() { try { return JSON.parse(fs.readFileSync(VIEWS_PATH, 'utf8')) || {}; } catch (e) { return {}; } }
function addView(k) {
  if (!VIEW_KEYS[k]) return;                     // 決まった5つ以外は数えない
  try {
    const v = loadViews();
    const d = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const day = v[d] || (v[d] = {});
    day[k] = (day[k] || 0) + 1;
    fs.writeFileSync(VIEWS_PATH, JSON.stringify(v));
  } catch (e) {}
}
function sumViews(from, to) {
  const v = loadViews(), m = {};
  Object.keys(v).forEach(d => {
    if (from && d < from) return;
    if (to && d > to) return;
    Object.entries(v[d] || {}).forEach(([k, n]) => { m[k] = (m[k] || 0) + n; });
  });
  return m;
}
const BOT_UA = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|embedly|curl|wget|python|monitor/i;

function dashboardPage(rows, failures, period, from, to, key, allRows, msg, visitCounts, viewCounts, uniqueCounts, calParam) {
  period = period || 'day';   // 2026-11：開いたときは「今日」を表示
  from = from || '';
  to = to || '';
  key = key || '';
  const keyQS = 'key=' + encodeURIComponent(key);
  const periodLabel = (from || to)
    ? ((from || '最初') + ' 〜 ' + (to || '今日'))
    : (period === 'day' ? '今日' : period === 'yesterday' ? '昨日' : period === 'week' ? '今週' : period === 'month' ? '今月' : '全期間');
  const esc = v => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // 期間の絞り込み用に、日付だけ取り出す
  const clicks = rows.filter(r => r['段階'] === '①時間を選択');
  const forms  = rows.filter(r => r['段階'] === '②決済ページへ');
  const dropForm = rows.filter(r => r['段階'] === '×入力画面で中断');
  const dropTime = rows.filter(r => r['段階'] === '×時間切れ');

  // キャンセル状態の判定：③決済完了のあとに「④キャンセル」「④キャンセル取消」が
  // 追記されていたら、同じセッションIDの中で一番新しい記録を「今の状態」とする
  //   ※ 2026-09-30修正：期間で絞り込む前の「全部の記録」から判定する。
  //     （以前は、予約した月とキャンセルした月が違うと、キャンセルが反映されなかった）
  const stateRows = allRows || rows;
  const cancelStatus = {};
  const cancelRefundRaw = {};   // キャンセル時にお客様へ返した金額（2026-11-03追加。空欄＝昔の記録＝全額返金）
  const partialRefund = {};     // キャンセルせずに一部だけ返した金額（2026-11-03追加。一番新しい記録が今の金額）
  const extraCancelled = {};
  stateRows.forEach(r => {
    const sid = r['セッションID'];
    if (!sid) return;
    if (r['段階'] === '④キャンセル' || r['段階'] === '④キャンセル取消') cancelStatus[sid] = (r['段階'] === '④キャンセル');
    if (r['段階'] === '④キャンセル') cancelRefundRaw[sid] = (r['返金額'] || '');
    if (r['段階'] === '⑥一部返金') partialRefund[sid] = (parseInt(r['返金額'] || '0', 10) || 0);
    if (r['段階'] === '⑤追加売上取消') extraCancelled[sid] = true;
  });
  const isCancelledRow = r => !!(r['セッションID'] && cancelStatus[r['セッションID']]);
  const yen = v => (parseInt(v || '0', 10) || 0);
  // キャンセルした予約で、お客様に返した金額（記録が無い昔のキャンセルは全額返金とみなす）
  const cancelRefundOf = r => {
    const raw = cancelRefundRaw[r['セッションID']];
    const amt = yen(r['金額']);
    if (raw === undefined || raw === '') return amt;
    return Math.min(amt, yen(raw));
  };
  const cancelFeeOf = r => isCancelledRow(r) ? Math.max(0, yen(r['金額']) - cancelRefundOf(r)) : 0;    // 残ったキャンセル料
  const partialOf = r => (!isCancelledRow(r) && r['セッションID']) ? Math.min(yen(r['金額']), partialRefund[r['セッションID']] || 0) : 0;
  const netOf = r => isCancelledRow(r) ? cancelFeeOf(r) : yen(r['金額']) - partialOf(r);   // 売上として残る金額

  const paidAll = rows.filter(r => r['段階'] === '③決済完了');
  const paid = paidAll.filter(r => !isCancelledRow(r));           // キャンセル済みは集計から除外
  const cancelledList = paidAll.filter(r => isCancelledRow(r));
  const isPhone = r => r['流入元'] === '電話';
  const paidOnline = paid.filter(r => !isPhone(r));               // ネット予約だけ（成約率・進み具合に使う）
  const phoneCount = paid.length - paidOnline.length;

  const bookingSales = paid.reduce((a, r) => a + netOf(r), 0);              // キャンセルしていない予約の売上（一部返金を引いた後）
  const cancelFeeSales = cancelledList.reduce((a, r) => a + cancelFeeOf(r), 0);  // キャンセル料として残った売上
  const sales = bookingSales + cancelFeeSales;                                 // 予約の売上（返金した分を除く）
  const refundTotal = cancelledList.reduce((a, r) => a + cancelRefundOf(r), 0) + paid.reduce((a, r) => a + partialOf(r), 0);
  const extraList = rows.filter(r => r['段階'] === '⑤追加売上' && !extraCancelled[r['セッションID']]);
  // 追加売上込みの客単価・追加売上は、追加売上を月ごとに入れる仕組みのため「今月」「全期間」「期間指定」で表示する
  //  （「今日」「今週」では、月末日付の追加売上が紛れ込まないように数えない）
  const showCust = (from || to) || period === 'month' || period === 'all';
  const extraSales = showCust ? extraList.reduce((a, r) => a + yen(r['金額']), 0) : 0;   // 追加売上（月ごとの合計）
  const totalSales = sales + extraSales;
  const cvr = clicks.length ? Math.round(paidOnline.length / clicks.length * 1000) / 10 : 0;
  const avg = paid.length ? Math.round(bookingSales / paid.length) : 0;
  const custAvg = paid.length ? Math.round(totalSales / paid.length) : 0;
  const cancelRate = paidAll.length ? Math.round(cancelledList.length / paidAll.length * 1000) / 10 : 0;
  // 追加売上の入力済み一覧（期間に関係なく、新しい月から）
  const extraAll = stateRows.filter(r => r['段階'] === '⑤追加売上' && !extraCancelled[r['セッションID']])
    .sort((a, b) => (a['予約日'] < b['予約日'] ? 1 : -1));
  const MSGS = {
    phone_ok: ['ok', '電話予約を追加しました。'],
    phone_ng: ['ng', '電話予約を追加できませんでした。日付・時間・人数・金額を確認してください。'],
    extra_ok: ['ok', '追加売上を追加しました。'],
    extra_ng: ['ng', '追加売上を追加できませんでした。月と金額を確認してください。'],
    extra_cancel: ['ok', '追加売上を取り消しました。'],
    cancel_ok: ['ok', 'キャンセルを記録しました。'],
    cancel_ng: ['ng', 'キャンセルを記録できませんでした。返金した金額を確認してください。'],
    refund_ok: ['ok', '一部返金を記録しました。'],
    refund_ng: ['ng', '一部返金を記録できませんでした。返金した金額を確認してください。'],
    cal_ok: ['ok', '休館日・売り止めを更新しました。'],
    edit_ok: ['ok', '予約の内容を変更しました。日にちや時刻を変えた場合は、Squareのカレンダーも直してください。'],
    edit_undo: ['ok', '予約を最初の内容に戻しました。'],
    edit_ng: ['ng', '予約の内容を変更できませんでした。入力内容を確認してください。'],
    cal_ng: ['ng', '休館日・売り止めを更新できませんでした。']
  };
  const flash = MSGS[msg];
  const thisMonth = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
  const todayJ = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);

  // 集計のしかた
  const countBy = (list, key, mapper) => {
    const m = {};
    list.forEach(r => {
      const k = mapper ? mapper(r) : (r[key] || '（不明）');
      if (!k) return;
      m[k] = (m[k] || 0) + 1;
    });
    return Object.entries(m).sort((a, b) => b[1] - a[1]);
  };

  // 棒グラフのHTMLを作る
  const box = (title, data, unit) => (data.length ? '<div class="card"><h3>' + title + '</h3>' + bars(data, unit) + '</div>' : '');
  const bars = (data, unit) => {
    if (!data.length) return '<p class="empty">まだデータがありません</p>';
    const max = data[0][1];
    return data.map(([k, v]) => `
      <div class="bar-row">
        <div class="bar-label">${esc(k)}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${max ? v / max * 100 : 0}%"></div></div>
        <div class="bar-value">${v}${unit || '件'}</div>
      </div>`).join('');
  };

  const planData   = countBy(paid, 'プラン');
  const roomData   = countBy(paid, '部屋');
  const peopleData = countBy(paid, null, r => (r['人数'] ? r['人数'] + '名' : ''));
  const timeData   = countBy(paid, '予約時刻');
  const wdData     = countBy(paid, '曜日区分');
  const prefData   = countBy(paid, '都道府県');
  const cityData   = countBy(paid, null, r => (r['市区町村'] ? (r['都道府県'] || '') + r['市区町村'] : ''));
  const srcClick   = countBy(clicks, '流入元');
  // サイトに来た人 × 時間を選んだ人 × 予約した人 を、流入元ごとに並べる
  const vc = visitCounts || {};
  const uc = uniqueCounts || {};
  const uTotal = Object.values(uc).reduce((a, b) => a + b, 0);
  const uStart = Object.keys(loadVisits(VISITORS_PATH)).sort()[0] || '';   // 1日1人で数え始めた日
  const clickMap = Object.fromEntries(srcClick), paidMap = Object.fromEntries(countBy(paid, '流入元'));
  const srcKeys = Array.from(new Set([].concat(Object.keys(vc), Object.keys(uc), Object.keys(clickMap), Object.keys(paidMap))))
    .sort((a, b) => ((vc[b] || 0) - (vc[a] || 0)) || ((clickMap[b] || 0) - (clickMap[a] || 0)));
  const vTotal = Object.values(vc).reduce((a, b) => a + b, 0);
  const visitTableHtml = srcKeys.length ? `<div class="card" style="overflow-x:auto;margin-bottom:26px;"><table>
    <tr><th>どこから来たか</th><th style="text-align:right;">訪問の回数</th><th style="text-align:right;">来た人（1日1人）</th><th style="text-align:right;">時間を選んだ人</th><th style="text-align:right;">予約した人</th></tr>
    ${srcKeys.map(k => `<tr><td>${esc(k)}</td><td style="text-align:right;">${vc[k] || 0}回</td><td style="text-align:right;">${uc[k] || 0}人</td><td style="text-align:right;">${clickMap[k] || 0}人</td><td style="text-align:right;">${paidMap[k] || 0}件</td></tr>`).join('')}
    <tr style="font-weight:700;"><td>合計</td><td style="text-align:right;">${vTotal}回</td><td style="text-align:right;">${uTotal}人</td><td style="text-align:right;">${clicks.length}人</td><td style="text-align:right;">${paid.length}件</td></tr>
  </table>
  <details class="help"><summary>数え方の説明</summary><p class="fnote">※「訪問の回数」は、画面を開いてから閉じるまでを1回として数えています（同じ人でも、開き直せばまた1回）。2026年10月6日から数え始めました。<br>
  ※「来た人（1日1人）」は、同じ人が同じ日に何回来ても1人として数えます（日が変われば、また1人）。${uStart ? esc(uStart.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, '$1年$2月$3日')) + 'から数え始めました。数え始めた日は、古いページと新しいページが混ざるため、少なめに出ます。' : 'まだデータがありません。'}スマホとパソコン、アプリの中の画面と普通のブラウザなど、見る場所が違うと別の人として数えます。どこから来たかは、その日に最初に来たときの入口で数えます。<br>
  ※電話予約は「電話」として、予約した人にだけ入ります。2026年10月18日から、リンクの印を30日間覚えるようにしました（一度閉じて後日ほかの所から予約した人も、30日以内に押したリンク（いちばん新しいもの）の方に入ります。インフルエンサーの印〈pr_〜〉は、ほかのリンクでは上書きしません）。</p></details></div>`
    : '<div class="card" style="margin-bottom:26px;"><p class="empty">まだデータがありません</p></div>';
  // 予約ページの中で見られたもの（ふだんは閉じておき、押したら開く）
  const vw = viewCounts || {};
  const viewsHtml = `<details class="card" style="margin-bottom:26px;"><summary style="cursor:pointer;font-weight:700;">ページ内で見られたもの（${esc(periodLabel)}）</summary>
    <table style="margin-top:12px;">
    <tr><th>見たもの</th><th style="text-align:right;">数</th></tr>
    ${Object.keys(VIEW_KEYS).map(k => `<tr${VIEW_CLICK[k] && !VIEW_CLICK[Object.keys(VIEW_KEYS)[Object.keys(VIEW_KEYS).indexOf(k) - 1]] ? ' style="border-top:2px solid #cbbd9c;"' : ''}><td>${VIEW_KEYS[k]}</td><td style="text-align:right;">${vw[k] || 0}${VIEW_CLICK[k] ? '回' : '人'}</td></tr>`).join('')}
    </table>
    <details class="help"><summary>数え方の説明</summary><p class="fnote">※ 上の5つは予約ページ（通常）で数えています。「180分旅館とは？」は開いた人。部屋の写真＝スワイプして写真を1枚以上見た人、動画＝▶を押して再生した人（部屋は、開いただけで閉じた人は入りません）。1回の訪問で、同じものは1人として数えます。下の「詳しく見る」は、トップページと180分旅館ページで押された回数です（同じ人が2回押したら2回）。2026年10月17日から数え始めました。</p></details>
  </details>`;
  const srcPaid    = countBy(paid, '流入元');
  const repeatData = countBy(paid, '新規/リピーター');
  const devData    = countBy(clicks, '端末');
  const aheadData  = countBy(paid, null, r => {
    const d = parseInt(r['何日前'] || '', 10);
    if (isNaN(d)) return '';
    if (d === 0) return '当日';
    if (d <= 3) return '1〜3日前';
    if (d <= 7) return '4〜7日前';
    if (d <= 14) return '8〜14日前';
    return '15日以上前';
  });

  // 決済完了の予約一覧（支払いがあった新しい順。キャンセルがしやすいように、最近の動きとは別に表示）
  // 最初と最後に来た場所が、決め手（流入元）と違うときだけ小さく出す
  const srcPath = r => {
    const f = normSrc(r['最初の流入'] || ''), l = normSrc(r['最後の流入'] || ''), m = r['流入元'] || '';
    if (!f && !l) return '';
    if (f === m && l === m) return '';
    return '<br><span style="font-size:11px;color:#8a7f6e;">最初：' + esc(f || '―') + ' ／ 最後：' + esc(l || '―') + '</span>';
  };
  // 金額欄：キャンセル・一部返金があれば、返した金額と残った金額も出す
  const amountHtml = r => {
    const amt = yen(r['金額']);
    if (isCancelledRow(r)) {
      const back = cancelRefundOf(r), fee = cancelFeeOf(r);
      return '<s>¥' + amt.toLocaleString() + '</s><br><span class="rf">返金 −¥' + back.toLocaleString() + '</span>'
        + (fee ? '<br><b>残り ¥' + fee.toLocaleString() + '</b>' : '');
    }
    const pr = partialOf(r);
    if (pr) return '<s>¥' + amt.toLocaleString() + '</s><br><span class="rf">一部返金 −¥' + pr.toLocaleString() + '</span><br><b>残り ¥' + (amt - pr).toLocaleString() + '</b>';
    return '¥' + amt.toLocaleString();
  };
  // 状態・操作欄
  const actionHtml = r => {
    const sid = r['セッションID'] || '';
    const idq = encodeURIComponent(sid) + '&' + keyQS;
    if (isCancelledRow(r)) {
      const fee = cancelFeeOf(r);
      return '<span style="color:#a33;font-weight:700;">' + (fee ? 'キャンセル（一部返金）' : 'キャンセル（全額返金）') + '</span><br>'
        + '<a class="uncancel-link" href="/confirm-cancel?id=' + idq + '">（返金額を直す）</a><br>'
        + '<a class="uncancel-link" href="/confirm-uncancel?id=' + idq + '">（キャンセルを取り消す）</a>';
    }
    return (r._editedAt ? '<span class="badge tmr">変更あり</span><br>' : '')
      + '<a class="edit-link" href="/confirm-edit?id=' + idq + '">編集</a><br>'
      + '<a class="cancel-link" href="/confirm-cancel?id=' + idq + '">キャンセルにする</a><br>'
      + '<a class="uncancel-link" href="/confirm-refund?id=' + idq + '">' + (partialOf(r) ? '（一部返金を直す）' : '（一部返金を記録）') + '</a>';
  };
  const SHOW_FIRST = 20;   // 長い一覧は最初に20件だけ出し、残りは「もっと見る」で出す
  const moreCls = i => (i >= SHOW_FIRST ? ' class="more"' : '');
  const moreBtn = n => (n > SHOW_FIRST ? '<button type="button" class="more-btn">もっと見る（残り' + (n - SHOW_FIRST) + '件）</button>' : '');
  const paidSorted = paidAll.slice().sort((a, b) => (a['記録日時(JST)'] < b['記録日時(JST)'] ? 1 : -1));
  const paidListHtml = paidSorted.map((r, i) => {
    const cancelled = isCancelledRow(r);
    const action = actionHtml(r);
    const st = cancelled ? 'opacity:' + (cancelFeeOf(r) ? '.75' : '.5') + ';' : '';
    return `
    <tr${moreCls(i)}${st ? ' style="' + st + '"' : ''}>
      <td data-label="支払日時">${esc(r['記録日時(JST)'] || '')}</td>
      <td data-label="利用日時">${esc(r['予約日'] || '')} ${esc(r['予約時刻'] || '')}</td>
      <td data-label="プラン">${esc(r['プラン'] || '')} ${esc(r['部屋'] || '')}${r['オプション'] ? '<br><span style="font-size:11px;color:#8a5a2b;font-weight:700;">＋' + esc(r['オプション']) + '</span>' : ''}</td>
      <td data-label="人数">${esc(r['人数'] || '')}${r['人数'] ? '名' : ''}</td>
      <td data-label="金額">${amountHtml(r)}</td>
      <td data-label="流入元">${esc(r['流入元'] || '')}${srcPath(r)}</td>
      <td data-label="地域">${esc((r['都道府県'] || '') + (r['市区町村'] || ''))}</td>
      <td data-label="操作" class="act">${action}</td>
    </tr>`;
  }).join('');

  // これからの予約（期間に関係なく、利用日が今日以降のもの。利用日が近い順。キャンセル済みは出さない）（2026-11追加）
  const tomorrowJ = new Date(Date.now() + 33 * 3600000).toISOString().slice(0, 10);
  const upcoming = stateRows.filter(r => r['段階'] === '③決済完了' && (r['予約日'] || '') >= todayJ && !isCancelledRow(r))
    .sort((a, b) => ((a['予約日'] || '') + (a['予約時刻'] || '') < (b['予約日'] || '') + (b['予約時刻'] || '') ? -1 : 1));
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const dayBadge = d => d === todayJ ? '<span class="badge today">今日</span>' : d === tomorrowJ ? '<span class="badge tmr">明日</span>' : '';
  const dateJa = d => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ''); if (!m) return esc(d || ''); return (+m[2]) + '/' + (+m[3]) + '（' + WD[new Date(d + 'T00:00:00Z').getUTCDay()] + '）'; };
  const upcomingHtml = upcoming.map((r, i) => `
    <tr class="${[r['予約日'] === todayJ ? 'is-today' : '', i >= SHOW_FIRST ? 'more' : ''].join(' ').trim()}">
      <td data-label="利用日時">${dayBadge(r['予約日'])}${dateJa(r['予約日'])} ${esc(r['予約時刻'] || '')}</td>
      <td data-label="プラン">${esc(r['プラン'] || '')} ${esc(r['部屋'] || '')}${r['オプション'] ? '<br><span style="font-size:11px;color:#8a5a2b;font-weight:700;">＋' + esc(r['オプション']) + '</span>' : ''}</td>
      <td data-label="人数">${esc(r['人数'] || '')}${r['人数'] ? '名' : ''}</td>
      <td data-label="金額">${amountHtml(r)}</td>
      <td data-label="流入元">${esc(r['流入元'] || '')}</td>
      <td data-label="支払日時" class="dim">${esc(r['記録日時(JST)'] || '')}</td>
      <td data-label="操作" class="act">${actionHtml(r)}</td>
    </tr>`).join('');
  // 予約率（週ごと・月ごと）
  const occRow = (label, sub, from, to, kind) => {
    const o = occRange(from, to, kind);
    const notes = [];
    if (o.closedDays.length) notes.push('休館' + o.closedDays.length + '日');
    if (o.blockedSlots.length) notes.push('売り止め' + o.blockedSlots.length + '枠');
    const w = Math.min(100, o.rate);
    return `<tr><td class="occ-l">${label}<br><span class="dim">${sub}</span></td>
      <td class="occ-b"><div class="occ-track"><div class="occ-fill" style="width:${w}%"></div></div><span class="dim">${o.booked} / ${o.total}枠${notes.length ? '・' + notes.join('・') : ''}</span></td>
      <td class="occ-r">${o.total ? o.rate + '%' : '—'}</td></tr>`;
  };
  const md = ds => (+ds.slice(5, 7)) + '/' + (+ds.slice(8, 10));
  const dowJ = new Date(todayJ + 'T00:00:00Z').getUTCDay();
  const monJ = addDaysStr(todayJ, -((dowJ + 6) % 7));          // 今週の月曜
  const weekRows = kind => [['先週', -7], ['今週', 0], ['来週', 7], ['再来週', 14]].map(w => {
    const a = addDaysStr(monJ, w[1]), b = addDaysStr(a, 6);
    return occRow(w[0], md(a) + '〜' + md(b), a, b, kind);
  }).join('');
  const monthStart = (y, m) => new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const ty = +todayJ.slice(0, 4), tm = +todayJ.slice(5, 7) - 1;
  const monthRows = kind => [['先月', -1], ['今月', 0], ['来月', 1]].map(mm => {
    const a = monthStart(ty, tm + mm[1]), b = addDaysStr(monthStart(ty, tm + mm[1] + 1), -1);
    return occRow(mm[0], (+a.slice(5, 7)) + '月', a, b, kind);
  }).join('');
  // 週ごと／月ごと × 全体／平日／土日祝 の6つの表を作っておき、ボタンで切り替える
  const occTables = ['all', 'weekday', 'holiday'].map(k =>
    '<table class="occ occ-pane' + (k === 'all' ? ' on' : '') + '" id="occ-week-' + k + '">' + weekRows(k) + '</table>'
    + '<table class="occ occ-pane" id="occ-month-' + k + '">' + monthRows(k) + '</table>').join('');
  // 今月・来月の休館日と売り止めを一覧で見せる（入力が正しいかの確認用）
  const calSummary = [0, 1].map(k => {
    const a = monthStart(ty, tm + k), b = addDaysStr(monthStart(ty, tm + k + 1), -1);
    const o = occRange(a, b);
    const cl = o.closedDays.map(md).join('・') || 'なし';
    const bl = o.blockedSlots.map(x => md(x.d) + ' ' + x.room + x.time + (x.kind === 'auto' ? '（休館日明け）' : '')).join('、') || 'なし';
    return '<p class="cal-sum"><b>' + (+a.slice(5, 7)) + '月</b>　休館日：' + esc(cl) + '　／　売り止め：' + esc(bl) + '</p>';
  }).join('');
  // 入力タブ：休館日・売り止めのカレンダー（月ごと）
  const calMonth = /^\d{4}-\d{2}$/.test(calParam || '') ? calParam : todayJ.slice(0, 7);
  const cy = +calMonth.slice(0, 4), cm = +calMonth.slice(5, 7) - 1;
  const prevM = monthStart(cy, cm - 1).slice(0, 7), nextM = monthStart(cy, cm + 1).slice(0, 7);
  const calNow = loadCalendar(), closedNow = new Set(calNow.closed);
  const WDJ = ['日', '月', '火', '水', '木', '金', '土'];
  const setLink = (q) => '/set-calendar?' + q + '&cal=' + calMonth + '&' + keyQS;
  let calRows = '';
  for (let d = monthStart(cy, cm); d < monthStart(cy, cm + 1); d = addDaysStr(d, 1)) {
    const wd = new Date(d + 'T00:00:00Z').getUTCDay();
    const isClosed = closedNow.has(d);
    const dayCls = isClosed ? 'closed' : (wd === 0 || wd === 6 || HOLIDAYS_2026.has(d)) ? 'hol' : '';
    const slots = isClosed ? '<span class="cal-off">休館日（8枠すべて計算から外れます）</span>' : ['天照', '月読'].map(room =>
      '<span class="cal-grp"><span class="cal-room">' + room + '</span>' + SLOT_DEFS.filter(x => x.room === room).map(x => {
        const b = slotBlock(calNow, closedNow, d, x.room, x.time);
        const act = b === 'manual' ? 'unblock' : b === 'auto' ? 'unblock' : 'block';
        const t = b === 'auto' ? '休館日明けのため自動で売り止め。押すと売る' : b ? '売り止め中。押すと売る' : '押すと売り止め';
        return '<a class="slot ' + b + '" title="' + t + '" href="' + setLink('date=' + d + '&room=' + encodeURIComponent(x.room) + '&time=' + x.time + '&act=' + act) + '">' + x.time.replace(/^0/, '') + '</a>';
      }).join('') + '</span>').join('');
    calRows += '<div class="cal-row ' + dayCls + '"><div class="cal-d">' + (+d.slice(8, 10)) + '日（' + WDJ[wd] + '）</div>'
      + '<a class="cal-close' + (isClosed ? ' on' : '') + '" href="' + setLink('date=' + d + '&act=' + (isClosed ? 'open' : 'close')) + '">' + (isClosed ? '休館日' : '営業') + '</a>'
      + '<div class="cal-slots">' + slots + '</div></div>';
  }
  const calendarHtml = `<details class="card cal-fold" id="cal" style="margin-top:18px;"${calParam ? ' open' : ''}>
    <summary class="cal-sumbar"><span>休館日・売り止めを入力する</span><span class="dim">（予約率の計算用）</span></summary>
    <div class="occ-head" style="margin-top:14px;"><b>${cy}年${cm + 1}月</b>
      <div class="cal-nav"><a href="/dashboard?cal=${prevM}&${keyQS}#nyuryoku">← 前の月</a><a href="/dashboard?cal=${nextM}&${keyQS}#nyuryoku">次の月 →</a></div></div>
    <div class="cal-list">${calRows}</div>
    <details class="help"><summary>入力のしかた</summary><p class="hint">
      「営業」を押すと、その日が休館日になります（もう一度押すと営業に戻ります）。休館日の翌日の月読9:30は、自動で売り止め（斜線）になります。<br>
      時刻を押すと、その枠が売り止めになります（濃い色）。もう一度押すと売る枠に戻ります。休館日明けの9:30も、押せば売る枠に戻せます。<br>
      前日20時までに予約がなく、当日の9:30を売り止めにした場合は、入力しないでください（売れなかった枠として予約率に入れます）。<br>
      ここでの入力は予約率の計算だけに使います。Squareの予約の受付は変わりません。
    </p></details>
  </details>`;
  const occUpdated = occCache.at ? new Date(occCache.at + 9 * 3600000).toISOString().slice(5, 16).replace('T', ' ').replace('-', '/') : '';
  const occHtml = `<div class="card" style="margin-bottom:18px;">
    <div class="occ-head"><h3 style="margin:0;">予約率</h3>
      <div class="occ-segs">
        <div class="seg seg-sm" style="margin:0;"><button type="button" data-occk="all" class="on">全体</button><button type="button" data-occk="weekday">平日</button><button type="button" data-occk="holiday">土日祝</button></div>
        <div class="seg seg-sm" style="margin:0;"><button type="button" data-occ="week" class="on">週ごと</button><button type="button" data-occ="month">月ごと</button></div>
      </div></div>
    ${occCache.error && !occCache.at ? '<p class="empty">Squareから予約率を読み込めませんでした：' + esc(occCache.error) + '</p>'
      : !occCache.at ? '<p class="empty">予約率を準備中です（サーバーを起動してから1分ほどかかります）</p>'
      : `${occTables}${calSummary}`}
    <details class="help"><summary>予約率の数え方</summary><p class="hint">
      予約率＝予約が入っている枠 ÷ 売れる枠。売れる枠＝営業日 × 8枠 − 売り止めの枠です。<br>
      「平日」「土日祝」は、予約画面の料金と同じ分け方です（土日祝には、お盆などの特日も入ります）。<br>
      休館日と売り止めの枠は「入力」タブで入れます。休館日明けの月読9:30は自動で売り止めになります。前日20時までに予約がなく当日の9:30を売り止めにした枠は入力しません（売れなかった枠として数えます）。<br>
      予約はSquareのカレンダーの予約で数えます（電話予約もSquareに入れていれば含みます。キャンセルは除きます）。2枠分の長さの予約は2枠と数えます。<br>
      ${occUpdated ? 'Squareから読み込んだ時刻：' + esc(occUpdated) + '（30分ごとに更新）' : ''}${occCache.error ? '<br>前回の更新でエラー：' + esc(occCache.error) : ''}
    </p></details>
  </div>`;
  const todayCount = upcoming.filter(r => r['予約日'] === todayJ).length;
  const tmrCount = upcoming.filter(r => r['予約日'] === tomorrowJ).length;

  // 最近の動き（新しい順に200件。③決済完了の行にはキャンセル操作のリンクを付ける）
  const RECENT_COUNT = 200;
  //   ※ 2026-09-30：「×入力画面で中断」は数が多く大事な行が埋もれるため一覧には出さない（人数は「どこまで進んだか」に表示）
  const recentRows = rows.filter(r => r['段階'] !== '×入力画面で中断').slice(-RECENT_COUNT).reverse();
  const recent = recentRows.map((r, i) => {
    const stage = r['段階'] || '';
    const sid = r['セッションID'] || '';
    let actionCell = '';
    const amt = yen(r['金額']);
    let amountCell = r['金額'] ? '¥' + amt.toLocaleString() : '';
    if (stage === '④キャンセル' && amt) {
      const back = (r['返金額'] !== undefined && r['返金額'] !== '') ? Math.min(amt, yen(r['返金額'])) : amt;
      amountCell = '<span style="color:#a33;font-weight:700;">返金 −¥' + back.toLocaleString() + '</span>'
        + (back < amt ? '<br><span style="font-size:11px;">（残り ¥' + (amt - back).toLocaleString() + '）</span>' : '');
    }
    if (stage === '⑥一部返金') {
      const back = yen(r['返金額']);
      amountCell = back ? '<span style="color:#a33;font-weight:700;">返金 −¥' + back.toLocaleString() + '</span>' : '<span style="color:#2f6b4a;">（一部返金をなしに戻す）</span>';
    }
    if (stage === '④キャンセル取消' && amt) amountCell = '<span style="color:#2f6b4a;">（¥' + amt.toLocaleString() + ' を戻す）</span>';
    if (stage === '⑤追加売上') {
      amountCell = '<span style="color:#2f6b4a;font-weight:700;">+¥' + amt.toLocaleString() + '</span>';
      actionCell = extraCancelled[sid] ? '<span style="color:#a33;">取り消し済み</span>'
        : '<a class="uncancel-link" href="/cancel-extra?id=' + encodeURIComponent(sid) + '&' + keyQS + '">（取り消す）</a>';
    }
    if (stage === '⑤追加売上取消' && amt) amountCell = '<span style="color:#a33;">−¥' + amt.toLocaleString() + '</span>';
    if (stage === '③決済完了' && sid) actionCell = actionHtml(r);
    return `
    <tr${moreCls(i)}>
      <td>${esc(r['記録日時(JST)'] || '')}</td>
      <td><span class="stage s${esc(stage.charAt(0))}">${esc(stage)}</span></td>
      <td>${stage.charAt(0) === '⑤' ? esc((r['予約日'] || '') + '分') : esc(r['プラン'] || '') + ' ' + esc(r['部屋'] || '')}${r['オプション'] ? '<br><span style="font-size:11px;color:#8a5a2b;font-weight:700;">＋' + esc(r['オプション']) + '</span>' : ''}</td>
      <td>${esc(r['人数'] || '')}${r['人数'] ? '名' : ''}</td>
      <td>${stage.charAt(0) === '⑤' ? '' : esc(r['予約日'] || '') + ' ' + esc(r['予約時刻'] || '')}</td>
      <td>${esc(r['流入元'] || '')}</td>
      <td>${esc((r['都道府県'] || '') + (r['市区町村'] || ''))}</td>
      <td>${amountCell}</td>
      <td>${actionCell}</td>
    </tr>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>NOGIKU 予約データ</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Shippori+Mincho+B1:wght@700&display=swap" rel="stylesheet">
<style>
  :root{--cream:#efe8d4;--paper:#fff;--ink:#2b2620;--sub:#83795f;--line:#d9cfae;
        --ember:#df571d;--ok:#3f7d5c;--font-display:"Shippori Mincho B1",serif;}
  *{box-sizing:border-box;}
  body{margin:0;background:var(--cream);color:var(--ink);
       font-family:"Inter","Hiragino Sans","Yu Gothic",-apple-system,sans-serif;line-height:1.8;}
  .wrap{max-width:960px;margin:0 auto;padding:0 16px 60px;}
  header{text-align:center;padding:30px 0 18px;}
  header h1{font-family:var(--font-display);font-size:22px;margin:0 0 6px;}
  header p{font-size:12.5px;color:var(--sub);margin:0;}

  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:26px;}
  .kpi{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:16px 18px;text-align:center;}
  .kpi .label{font-size:11.5px;color:var(--sub);font-weight:700;}
  .kpi .value{font-size:26px;font-weight:800;color:var(--ember);line-height:1.3;}
  .kpi .unit{font-size:13px;font-weight:700;color:var(--sub);}

  .funnel{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:20px;margin-bottom:26px;}
  .funnel h2{margin-top:0;}
  .fstep{display:flex;align-items:center;gap:12px;margin-bottom:10px;}
  .fstep .fname{width:130px;font-size:13px;font-weight:700;flex:0 0 auto;}
  .fstep .ftrack{flex:1;height:26px;background:var(--cream);border-radius:6px;overflow:hidden;}
  .fstep .ffill{height:100%;background:var(--ok);opacity:.85;}
  .fstep .fnum{width:90px;text-align:right;font-size:13px;font-weight:800;flex:0 0 auto;}
  .fnote{font-size:12px;color:var(--sub);margin:10px 0 0;}

  h2{font-family:var(--font-display);font-size:16px;margin:26px 0 12px;
     padding-left:10px;border-left:4px solid var(--ember);}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;}
  .card{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:18px 20px;}
  .card h3{font-size:14px;margin:0 0 14px;font-weight:800;}

  .bar-row{display:flex;align-items:center;gap:10px;margin-bottom:8px;}
  .bar-label{width:110px;font-size:12.5px;flex:0 0 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .bar-track{flex:1;height:18px;background:var(--cream);border-radius:4px;overflow:hidden;}
  .bar-fill{height:100%;background:var(--ember);opacity:.8;}
  .bar-value{width:52px;text-align:right;font-size:12px;font-weight:800;flex:0 0 auto;}
  .empty{font-size:12.5px;color:var(--sub);margin:0;}

  table{width:100%;border-collapse:collapse;font-size:12px;}
  th,td{padding:7px 8px;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap;}
  th{color:var(--sub);font-size:11px;font-weight:700;}
  .stage{display:inline-block;padding:2px 8px;border-radius:100px;font-size:11px;font-weight:800;}
  .stage.s①{background:#e8eef5;color:#2f5d8a;}
  .stage.s②{background:#f5eee0;color:#a8611f;}
  .stage.s③{background:#e3ede4;color:#2f6b4a;}
  .stage.s×{background:#f3e6e6;color:#a33;}
  .stage.s④{background:#f3e6e6;color:#a33;}
  .stage.s⑤{background:#eef0e0;color:#5b6b1f;}
  .stage.s⑥{background:#f3e6e6;color:#a33;}
  .stage.s⑦{background:#e6eef3;color:#2d5f7d;}
  .edit-link{display:inline-block;font-weight:800;font-size:12.5px;color:#2d5f7d;text-decoration:none;border:1px solid #b9cfdc;border-radius:100px;padding:2px 12px;margin-bottom:3px;background:#fff;}
  .rf{color:#a33;font-size:12px;}
  .kpi .note{font-size:11px;color:var(--sub);line-height:1.5;margin-top:2px;}
  .flash{border-radius:12px;padding:12px 16px;margin-bottom:18px;font-size:13.5px;font-weight:700;}
  .flash.ok{background:#e3ede4;color:#2f6b4a;} .flash.ng{background:#fdecea;color:#a33;}
  .entry{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:13px;}
  .entry label{display:flex;flex-direction:column;font-size:11px;color:var(--sub);font-weight:700;gap:2px;}
  .entry input,.entry select{padding:7px 9px;border:1px solid var(--line);border-radius:8px;font-size:13px;font-family:inherit;background:#fff;color:var(--ink);}
  .entry button{padding:9px 18px;border:none;border-radius:100px;background:#2b2620;color:#fff;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;align-self:flex-end;}
  .hint{font-size:11.5px;color:var(--sub);margin:10px 0 0;line-height:1.7;}
  .cancel-link{color:#a33;text-decoration:none;font-weight:700;font-size:12px;}
  .uncancel-link{font-size:11px;color:#83795f;}
  .scroll{overflow-x:auto;}

  /* ---- 2026-11 見やすく整理 ---- */
  .tabs{display:flex;gap:6px;margin:0 0 20px;border-bottom:2px solid var(--line);}
  .tabs button{flex:1;padding:11px 8px;border:none;background:none;font-family:inherit;font-size:14px;font-weight:800;color:var(--sub);cursor:pointer;border-bottom:3px solid transparent;margin-bottom:-2px;}
  .tabs button.on{color:var(--ink);border-bottom-color:var(--ember);}
  .tab{display:none;} .tab.on{display:block;}
  .periods{display:flex;gap:6px;justify-content:center;flex-wrap:wrap;margin-bottom:10px;}
  .periods a{padding:8px 16px;border-radius:100px;text-decoration:none;font-size:13px;font-weight:700;border:1px solid var(--line);background:#fff;color:var(--ink);}
  .periods a.on{border-color:var(--ember);background:var(--ember);color:#fff;}
  details.range{text-align:center;margin-bottom:18px;font-size:12.5px;color:var(--sub);}
  details.range summary{cursor:pointer;display:inline-block;}
  details.range form{display:flex;gap:8px;justify-content:center;align-items:center;flex-wrap:wrap;margin-top:10px;}
  details.range input{padding:7px 10px;border:1px solid var(--line);border-radius:8px;font-size:13px;font-family:inherit;}
  details.range button{padding:8px 18px;border:none;border-radius:100px;background:#2b2620;color:#fff;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;}
  details.help{margin-top:10px;}
  details.help summary{cursor:pointer;font-size:11.5px;color:var(--sub);display:inline-block;list-style:none;}
  details.help summary::-webkit-details-marker{display:none;}
  details.help summary::before{content:"？";display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;border:1px solid var(--sub);font-size:10px;margin-right:5px;font-weight:800;}
  details.help[open] summary{margin-bottom:4px;}
  details.help .fnote,details.help .hint{margin-top:0;}
  details.more-kpi{margin:-14px 0 26px;}
  details.more-kpi > summary{cursor:pointer;font-size:12.5px;color:var(--sub);font-weight:700;text-align:center;list-style:none;}
  details.more-kpi > summary::-webkit-details-marker{display:none;}
  details.more-kpi > summary::after{content:" ▼";font-size:10px;}
  details.more-kpi[open] > summary::after{content:" ▲";}
  details.more-kpi .kpis{margin:12px 0 0;}
  .kpi.sm .value{font-size:20px;}
  .seg{display:inline-flex;border:1px solid var(--line);border-radius:100px;overflow:hidden;margin:0 0 12px;}
  .seg button{padding:7px 14px;border:none;background:#fff;font-family:inherit;font-size:12.5px;font-weight:700;color:var(--sub);cursor:pointer;}
  .seg button.on{background:var(--ink);color:#fff;}
  .listpane{display:none;} .listpane.on{display:block;}
  .summary-line{font-size:13px;margin:0 0 10px;color:var(--ink);}
  .summary-line b{color:var(--ember);font-size:15px;}
  .badge{display:inline-block;font-size:10.5px;font-weight:800;padding:1px 7px;border-radius:100px;margin-right:6px;vertical-align:1px;}
  .badge.today{background:var(--ember);color:#fff;} .badge.tmr{background:#f5eee0;color:#a8611f;}
  tr.is-today td{background:#fff7f0;}
  td.dim{color:var(--sub);font-size:11px;}
  tr.more{display:none;} .showall tr.more{display:table-row;}
  .more-btn{display:block;margin:12px auto 0;padding:8px 20px;border:1px solid var(--line);border-radius:100px;background:#fff;font-family:inherit;font-size:12.5px;font-weight:700;color:var(--ink);cursor:pointer;}
  .showall .more-btn{display:none;}
  /* スマホ：一覧は1件ずつのカードにする */
  @media (max-width:640px){
    .cards table, .cards tbody{display:block;}
    .cards tr:first-child{display:none;}
    .cards tr{display:block;border:1px solid var(--line);border-radius:12px;padding:8px 12px;margin-bottom:10px;background:#fff;}
    .cards tr.more{display:none;} .showall.cards tr.more{display:block;}
    .cards td{display:block;position:relative;border:none;padding:3px 0 3px 76px;white-space:normal;text-align:right;min-height:24px;}
    .cards td::before{content:attr(data-label);position:absolute;left:0;top:4px;color:var(--sub);font-size:11px;font-weight:700;}
    .cards td.dim{display:none;}
    .cards td.act{border-top:1px dashed var(--line);margin-top:4px;padding-top:7px;}
    .cards td.act::before{top:8px;}
    .cards td.act a{display:inline-block;margin:2px 0;}
    .cards tr.is-today td{background:none;} .cards tr.is-today{border-color:var(--ember);}
    .kpi .value{font-size:22px;}
  }
  .occ-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;}
  table.occ{width:100%;table-layout:fixed;}
  table.occ td{border:none;padding:8px 6px;vertical-align:middle;white-space:normal;overflow-wrap:anywhere;}
  table.occ tr+tr td{border-top:1px solid var(--line);}
  .occ-l{width:90px;font-weight:700;}
  .occ-r{width:68px;text-align:right;font-size:18px;font-weight:800;color:var(--ember);white-space:nowrap !important;overflow-wrap:normal !important;}
  @media (max-width:640px){ .occ-l{width:64px;font-size:12.5px;} .occ-r{width:56px;font-size:16px;} }
  .occ-track{height:12px;border-radius:100px;background:#f2ebdc;overflow:hidden;margin-bottom:4px;}
  .occ-fill{height:100%;background:var(--ember);border-radius:100px;}
  .occ-pane{display:none;} .occ-pane.on{display:table;width:100%;}
  .occ-segs{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;}
  .seg-sm button{padding:5px 11px;font-size:12px;}
  details.cal-fold > summary.cal-sumbar{cursor:pointer;list-style:none;display:flex;gap:8px;align-items:baseline;font-weight:800;font-size:14px;}
  details.cal-fold > summary.cal-sumbar::-webkit-details-marker{display:none;}
  details.cal-fold > summary.cal-sumbar::after{content:"▼";font-size:10px;color:var(--sub);margin-left:auto;}
  details.cal-fold[open] > summary.cal-sumbar::after{content:"▲";}
  .cal-sum{font-size:12px;color:var(--sub);margin:10px 0 0;}
  .cal-nav{display:flex;gap:14px;align-items:center;font-size:13px;}
  .cal-nav a{color:var(--sub);text-decoration:none;font-weight:700;}
  .cal-row{display:flex;align-items:center;gap:10px;padding:7px 0;border-top:1px solid var(--line);flex-wrap:wrap;}
  .cal-row.hol .cal-d{color:#a33;}
  .cal-row.closed{background:#f3efe6;}
  .cal-d{width:74px;font-size:13px;font-weight:700;}
  .cal-close{font-size:11.5px;font-weight:700;padding:4px 10px;border-radius:100px;border:1px solid var(--line);text-decoration:none;color:var(--sub);background:#fff;}
  .cal-close.on{background:#6b6f77;color:#fff;border-color:#6b6f77;}
  .cal-slots{display:flex;align-items:center;gap:4px;flex-wrap:wrap;flex:1;}
  .cal-room{font-size:11px;color:var(--sub);margin:0 2px 0 4px;}
  .cal-grp{display:inline-flex;align-items:center;gap:4px;margin-right:10px;}
  .cal-off{font-size:12px;color:var(--sub);}
  @media (max-width:640px){
    .cal-row{gap:6px 10px;}
    .cal-slots{flex-basis:100%;flex-direction:column;align-items:stretch;gap:5px;}
    .cal-grp{display:flex;margin:0;}
    .cal-grp .slot{flex:1;text-align:center;}
    .cal-room{width:28px;margin:0;}
  }
  .slot{font-size:11.5px;padding:3px 7px;border-radius:6px;border:1px solid var(--line);text-decoration:none;color:var(--ink);background:#fff;}
  .slot.manual{background:var(--ember);color:#fff;border-color:var(--ember);}
  .slot.auto{background:repeating-linear-gradient(45deg,#f3d6c4,#f3d6c4 4px,#fff 4px,#fff 8px);color:#a8611f;border-color:#f3d6c4;}
  .actions{text-align:center;margin:26px 0 0;}
  .actions a{display:inline-block;padding:11px 20px;border-radius:100px;background:var(--ember);
             color:#fff;text-decoration:none;font-size:13px;font-weight:800;margin:0 4px;}
  .actions a.sub{background:var(--paper);color:var(--ink);border:1px solid var(--line);}
</style></head>
<body><div class="wrap">
${(failures && failures.length) ? `
  <div style="background:#fdecea;border:2px solid #c0392b;border-radius:14px;padding:18px 20px;margin-bottom:22px;">
    <div style="font-size:17px;font-weight:800;color:#c0392b;margin-bottom:8px;">⚠️ 至急ご確認ください</div>
    <div style="font-size:14px;color:#2b2620;line-height:1.9;">
      お支払いは完了したのに、ご予約が作成できなかったお客様が <b>${failures.length}件</b> あります。<br>
      お客様は「予約できた」と思っている可能性があります。至急、ご連絡のうえ返金または別のお時間のご案内をお願いします。
    </div>
    <div style="margin-top:12px;font-size:13px;">
      ${failures.slice(-5).reverse().map(f => {
        const jp = f.start_at ? new Date(new Date(f.start_at).getTime() + 9*3600000).toISOString().slice(0,16).replace('T',' ') : '(不明)';
        return `<div style="background:#fff;border-radius:8px;padding:10px 12px;margin-bottom:6px;">
          <b>${esc(f.name || '(お名前不明)')}</b> 様 ／ ${esc(f.tel || '(電話不明)')} ／ ${esc(f.email || '')}<br>
          ご希望：${esc(f.label || '')} ${esc(f.people || '')}名 ／ ${esc(jp)}〜
        </div>`;
      }).join('')}
    </div>
  </div>` : ''}

  <header>
    <h1>NOGIKU 予約データ</h1>
    <p>${new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ')} 現在（${periodLabel}）
      <a href="/dashboard?${(from || to) ? 'from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to) : 'period=' + encodeURIComponent(period)}&${keyQS}" class="keep-tab" style="margin-left:8px;color:#2b2620;font-weight:700;">↻ 更新</a></p>
  </header>

  ${flash ? '<div class="flash ' + flash[0] + '">' + esc(flash[1]) + '</div>' : ''}
  <div class="periods">
    ${[['day','今日'],['yesterday','昨日'],['week','今週'],['month','今月'],['all','全期間']].map(function(p){
      var on = !(from || to) && (period === p[0]);
      return '<a class="keep-tab' + (on ? ' on' : '') + '" href="/dashboard?period=' + p[0] + '&' + keyQS + '">' + p[1] + '</a>';
    }).join('')}
  </div>
  <details class="range"${(from || to) ? ' open' : ''}>
    <summary>期間を指定して見る</summary>
    <form method="get" action="/dashboard">
      <input type="hidden" name="key" value="${esc(key)}">
      <input type="date" name="from" value="${esc(from)}"><span>〜</span><input type="date" name="to" value="${esc(to)}">
      <button type="submit">表示</button>
    </form>
  </details>

  <nav class="tabs">
    <button type="button" data-tab="yoyaku" class="on">予約</button>
    <button type="button" data-tab="bunseki">分析</button>
    <button type="button" data-tab="nyuryoku">入力</button>
  </nav>

  <!-- ================= 予約 ================= -->
  <section class="tab on" id="tab-yoyaku">
  <div class="kpis">
    <div class="kpi"><div class="label">予約件数</div><div class="value">${paid.length}<span class="unit">件</span></div>
      ${phoneCount ? '<div class="note">うち電話予約 ' + phoneCount + '件</div>' : ''}</div>
    <div class="kpi"><div class="label">合計の売上</div><div class="value">¥${totalSales.toLocaleString()}</div>
      ${refundTotal ? '<div class="note">返金 ¥' + refundTotal.toLocaleString() + ' を除く</div>' : ''}</div>
    <div class="kpi"><div class="label">${showCust ? '客単価' : '平均単価'}</div><div class="value">¥${(showCust ? custAvg : avg).toLocaleString()}</div></div>
    <div class="kpi"><div class="label">キャンセル率</div><div class="value" style="color:#a33;">${cancelRate}<span class="unit">%</span></div>
      ${cancelledList.length ? '<div class="note">' + cancelledList.length + '件</div>' : ''}</div>
  </div>
  <details class="more-kpi">
    <summary>くわしい数字を見る</summary>
    <div class="kpis">
      <div class="kpi sm"><div class="label">予約の売上</div><div class="value">¥${sales.toLocaleString()}</div>
        ${cancelFeeSales ? '<div class="note">キャンセル料 ¥' + cancelFeeSales.toLocaleString() + ' を含む</div>' : ''}</div>
      <div class="kpi sm"><div class="label">追加売上</div><div class="value">${showCust ? '¥' + extraSales.toLocaleString() : '—'}</div></div>
      <div class="kpi sm"><div class="label">成約率</div><div class="value">${cvr}<span class="unit">%</span></div></div>
      <div class="kpi sm"><div class="label">平均単価（予約のみ）</div><div class="value">¥${avg.toLocaleString()}</div></div>
      <div class="kpi sm"><div class="label">客単価（追加売上込み）</div><div class="value">${showCust ? '¥' + custAvg.toLocaleString() : '—'}</div></div>
      <div class="kpi sm"><div class="label">キャンセル件数</div><div class="value" style="color:#a33;">${cancelledList.length}<span class="unit">件</span></div></div>
    </div>
    <details class="help"><summary>数字の説明</summary><p class="fnote">
      合計の売上＝予約の売上＋追加売上。予約の売上は、返金した分を引き、キャンセル料として残った分を含みます。<br>
      追加売上と客単価（追加売上込み）は、追加売上を月ごとに入力する仕組みのため、「今月」「全期間」「期間指定」のときだけ表示します。それ以外の期間では、上の「平均単価」は予約の売上 ÷ 予約件数です。<br>
      成約率は、ネット予約で「時間を選んだ人」のうち、決済まで進んだ割合です（電話予約は含みません）。
    </p></details>
  </details>

  ${occHtml}

  <div class="card">
    <div class="seg">
      <button type="button" data-list="upcoming" class="on">これからの予約（${upcoming.length}件）</button>
      <button type="button" data-list="paid">支払いがあった順（${esc(periodLabel)}・${paidAll.length}件）</button>
    </div>
    <div class="listpane on cards" id="list-upcoming">
      <p class="summary-line">今日 <b>${todayCount}</b>組 ／ 明日 <b>${tmrCount}</b>組</p>
      ${upcoming.length ? `<table>
        <tr><th>利用日時</th><th>プラン</th><th>人数</th><th>金額</th><th>流入元</th><th>支払日時</th><th>操作</th></tr>
        ${upcomingHtml}
      </table>${moreBtn(upcoming.length)}` : '<p class="empty">これからの予約はありません</p>'}
    </div>
    <div class="listpane cards" id="list-paid">
      ${paidAll.length ? `<table>
        <tr><th>支払日時</th><th>利用日時</th><th>プラン</th><th>人数</th><th>金額</th><th>流入元</th><th>地域</th><th>操作</th></tr>
        ${paidListHtml}
      </table>${moreBtn(paidAll.length)}` : '<p class="empty">この期間に支払いがあった予約はありません</p>'}
    </div>
    <details class="help"><summary>この一覧について</summary><p class="hint">
      「これからの予約」は、期間のボタンに関係なく、利用日が今日以降の予約を、利用日が近い順に表示します（キャンセル済みは出しません）。<br>
      「支払いがあった順」は、上で選んだ期間に支払いがあった予約です。電話予約は、利用日時を支払日時として表示しています。キャンセル済みの予約は薄い色で表示し、残ったキャンセル料だけを売上に含めます。一部返金した予約は、返した金額を引いて売上に含めます。<br>
      ここで記録しても、お客様への返金は行われません。返金はSquareで行ってください。
    </p></details>
  </div>
  </section>

  <!-- ================= 分析 ================= -->
  <section class="tab" id="tab-bunseki">
  <h2>サイトに来た人（${esc(periodLabel)}）</h2>
  ${visitTableHtml}
  ${viewsHtml}

  <div class="funnel">
    <h2 style="border:none;padding:0;margin:0 0 14px;">お客様がどこまで進んだか</h2>
    <div class="fstep">
      <div class="fname">① 時間を選んだ</div>
      <div class="ftrack"><div class="ffill" style="width:100%"></div></div>
      <div class="fnum">${clicks.length} 人</div>
    </div>
    <div class="fstep">
      <div class="fname">② 決済ページへ</div>
      <div class="ftrack"><div class="ffill" style="width:${clicks.length ? forms.length / clicks.length * 100 : 0}%"></div></div>
      <div class="fnum">${forms.length} 人</div>
    </div>
    <div class="fstep">
      <div class="fname">③ 決済まで完了</div>
      <div class="ftrack"><div class="ffill" style="width:${clicks.length ? Math.min(100, paidOnline.length / clicks.length * 100) : 0}%"></div></div>
      <div class="fnum">${paidOnline.length} 人</div>
    </div>
    <p class="fnote">入力画面で離脱：${dropForm.length}人 ／ 決済ページで離脱（10分切れ）：${dropTime.length}人${phoneCount ? ' ／ 電話予約：' + phoneCount + '件（この表には含みません）' : ''}</p>
    <details class="help"><summary>見方</summary><p class="fnote">②が①より大きく減っていれば「入力が面倒」、③が②より大きく減っていれば「決済で迷っている」サインです。</p></details>
  </div>

  ${(() => { const h = [box('新規 / リピーター', repeatData), box('どこから来たか（予約した人）', srcPaid), box('どこから来たか（時間を選んだ人）', srcClick, '人'), box('都道府県', prefData), box('市区町村（ご記入いただいた方のみ）', cityData), box('端末（時間を選んだ人）', devData, '人'), box('何日前に予約したか', aheadData)].join('');
    return h ? '<h2>お客様のこと</h2><div class="grid">' + h + '</div>' : ''; })()}

  ${(() => { const h = [box('プラン別', planData), box('部屋別（天照 / 月読）', roomData), box('人数別', peopleData), box('人気の時間帯', timeData), box('平日 / 土日祝', wdData)].join('');
    return h ? '<h2>売れ方のこと</h2><div class="grid">' + h + '</div>' : ''; })()}

  <h2>最近の動き（新しい順・入力画面での中断は除く）</h2>
  <div class="card scroll">
    ${recentRows.length ? `<table>
      <tr><th>記録日時</th><th>段階</th><th>プラン</th><th>人数</th><th>予約日時</th><th>流入元</th><th>地域</th><th>金額</th><th>操作</th></tr>
      ${recent}
    </table>${moreBtn(recentRows.length)}` : '<p class="empty">まだデータがありません</p>'}
  </div>
  </section>

  <!-- ================= 入力 ================= -->
  <section class="tab" id="tab-nyuryoku">
  <div class="grid">
    <div class="card">
      <h3>電話予約を追加する</h3>
      <form class="entry" method="get" action="/add-phone">
        <input type="hidden" name="key" value="${esc(key)}">
        <label>利用日<input type="date" name="date" value="${todayJ}" required></label>
        <label>時間<input type="time" name="time" value="11:00" step="1800" required></label>
        <label>プラン<select name="plan"><option>120分</option><option>180分旅館</option></select></label>
        <label>部屋<select name="room"><option>天照</option><option>月読</option></select></label>
        <label>新規／リピーター<select name="repeat" required><option value="" selected disabled>選んでください</option><option>新規</option><option>リピーター</option><option value="不明">わからない</option></select></label>
        <label>人数<select name="people">${[1,2,3,4,5].map(n => '<option value="' + n + '"' + (n === 2 ? ' selected' : '') + '>' + n + '名</option>').join('')}</select></label>
        <label>金額（円）<input type="number" name="amount" min="0" step="100" required style="width:110px;"></label>
        <label>都道府県（任意）<input type="text" name="pref" placeholder="大分県" style="width:90px;"></label>
        <label>市区町村（任意）<input type="text" name="city" placeholder="由布市" style="width:90px;"></label>
        <button type="submit">追加する</button>
      </form>
      <details class="help"><summary>入力について</summary><p class="hint">流入元は「電話」、支払い方法は「当日現地払い」として記録し、利用日の売上として数えます。<br>
      ここに入力しても、Squareのカレンダーには登録されません。カレンダーへの登録はSquareで行ってください。<br>
      間違えた場合は、「予約」の一覧から「キャンセルにする」→「全額を返した」で取り消せます。</p></details>
    </div>
    <div class="card">
      <h3>追加売上（レンタル品・ドリンクなど）を入力する</h3>
      <form class="entry" method="get" action="/add-extra">
        <input type="hidden" name="key" value="${esc(key)}">
        <label>何月分<input type="month" name="month" value="${thisMonth}" required></label>
        <label>合計金額（円）<input type="number" name="amount" min="1" step="1" required style="width:130px;"></label>
        <button type="submit">追加する</button>
      </form>
      <details class="help"><summary>入力について</summary><p class="hint">月末に、その月の合計をまとめて入力してください。同じ月に何回か分けて入力すると、合算されます。</p></details>
      ${extraAll.length ? '<table style="margin-top:10px;"><tr><th>月</th><th>金額</th><th></th></tr>' + extraAll.slice(0, 12).map(r =>
        '<tr><td>' + esc(r['予約日']) + '分</td><td>¥' + yen(r['金額']).toLocaleString() + '</td><td><a class="uncancel-link" href="/cancel-extra?id=' + encodeURIComponent(r['セッションID']) + '&' + keyQS + '">取り消す</a></td></tr>').join('') + '</table>'
        : '<p class="empty" style="margin-top:10px;">まだ入力はありません</p>'}
    </div>
  </div>
  ${calendarHtml}
  </section>

  <div class="actions">
    <a class="sub" href="/analytics.csv?${keyQS}">CSVでダウンロード</a>
  </div>

<script>
(function(){
  // タブ：選んだタブはURLの#に残し、期間を変えても同じタブのまま開く
  var tabs = document.querySelectorAll('.tabs button');
  function show(name){
    if (!document.getElementById('tab-' + name)) name = 'yoyaku';
    tabs.forEach(function(b){ b.classList.toggle('on', b.dataset.tab === name); });
    document.querySelectorAll('.tab').forEach(function(t){ t.classList.toggle('on', t.id === 'tab-' + name); });
    try { history.replaceState(null, '', name === 'yoyaku' ? location.pathname + location.search : '#' + name); } catch (e) {}
  }
  tabs.forEach(function(b){ b.addEventListener('click', function(){ show(b.dataset.tab); }); });
  show((location.hash || '').slice(1) || 'yoyaku');
  document.querySelectorAll('a.keep-tab').forEach(function(a){
    a.addEventListener('click', function(){ var h = location.hash; if (h) a.href = a.href.split('#')[0] + h; });
  });
  // 予約一覧の切り替え（これからの予約／支払いがあった順）
  document.querySelectorAll('.seg button[data-list]').forEach(function(b){
    b.addEventListener('click', function(){
      document.querySelectorAll('.seg button[data-list]').forEach(function(x){ x.classList.toggle('on', x === b); });
      document.querySelectorAll('.listpane').forEach(function(p){ p.classList.toggle('on', p.id === 'list-' + b.dataset.list); });
    });
  });
  // 予約率の切り替え（週ごと／月ごと × 全体／平日／土日祝）
  var occP = 'week', occK = 'all';
  function occShow(){
    document.querySelectorAll('[data-occ]').forEach(function(x){ x.classList.toggle('on', x.dataset.occ === occP); });
    document.querySelectorAll('[data-occk]').forEach(function(x){ x.classList.toggle('on', x.dataset.occk === occK); });
    document.querySelectorAll('.occ-pane').forEach(function(p){ p.classList.toggle('on', p.id === 'occ-' + occP + '-' + occK); });
  }
  document.querySelectorAll('[data-occ]').forEach(function(b){ b.addEventListener('click', function(){ occP = b.dataset.occ; occShow(); }); });
  document.querySelectorAll('[data-occk]').forEach(function(b){ b.addEventListener('click', function(){ occK = b.dataset.occk; occShow(); }); });
  // もっと見る
  document.querySelectorAll('.more-btn').forEach(function(b){
    b.addEventListener('click', function(){ b.parentNode.classList.add('showall'); });
  });
})();
</script>
</div></body></html>`;
}

// ---- 設定ページHTML ----
function setupPage(message, color) {
  const msg = message ? `<div class="msg" style="color:${color || '#2b2620'}">${message}</div>` : '';
  const form = isConfigured() ? '' : `
    <form method="POST" action="/setup">
      <label>Square アクセストークン（本番）</label>
      <input type="password" name="token" placeholder="EAAA... で始まる長い文字列" autocomplete="off" required>
      <label>Square Location ID</label>
      <input type="text" name="location" placeholder="LZJF... のような文字列" autocomplete="off" required>
      <button type="submit">保存してSquareにつなぐ</button>
    </form>`;
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><title>NOGIKU セットアップ</title>
<style>body{font-family:sans-serif;background:#efe8d4;color:#2b2620;margin:0;padding:24px}
.card{max-width:560px;margin:0 auto;background:#fff;border-radius:16px;padding:28px;box-shadow:0 6px 24px rgba(0,0,0,.08)}
h1{font-size:18px;margin:0 0 6px}p{font-size:13px;line-height:1.8;color:#5a5248}
label{display:block;font-size:13px;font-weight:700;margin:16px 0 6px}
input{width:100%;box-sizing:border-box;padding:12px;border:1px solid #d8cfb8;border-radius:8px;font-size:14px}
button{margin-top:20px;width:100%;padding:14px;border:none;border-radius:8px;background:#2b2620;color:#fff;font-size:15px;font-weight:700;cursor:pointer}
.msg{font-size:14px;font-weight:700;margin:12px 0;line-height:1.7}.note{font-size:12px;color:#9a8f7a;margin-top:18px}</style></head>
<body><div class="card"><h1>NOGIKU 予約システム｜Square設定</h1>
<p>パスワードマネージャーからコピーして、下の欄に貼り付けてください。ここで入れた情報はサーバーの中だけに保管され、外からは見えません。</p>
${msg}${form}
<div class="note">※ この画面のURLは他の人に教えないでください。設定は安全のため1回だけ有効です。</div></div></body></html>`;
}

// ---- 同じ相手からの連続アクセスを制限（仮押さえの買い占め・いたずら対策） ----
const RATE = new Map();
function tooMany(ip, kind, max, windowMs) {
  const k = kind + '|' + ip, now = Date.now();
  const arr = (RATE.get(k) || []).filter(t => now - t < windowMs);
  arr.push(now); RATE.set(k, arr);
  if (RATE.size > 5000) RATE.clear();
  return arr.length > max;
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const clientIp = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');
  const LIMITS = { '/hold': 30, '/book': 15, '/paid-check': 30, '/release': 60, '/slots': 200, '/visit': 60, '/view': 60,
    '/slots270': 100, '/hold270': 30, '/book270': 15, '/powder': 100 };
  if (LIMITS[url] && tooMany(clientIp, url, LIMITS[url], 10 * 60000)) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, message: 'アクセスが集中しています。少し時間をおいてお試しください。' }));
    return;
  }

  // ---- CORS: サイトからの呼び出しを許可 ----
  const origin = req.headers.origin || '';
  if (origin === 'https://nogiku-sauna.github.io' || origin === 'https://nogikusauna.com' || origin === 'https://www.nogikusauna.com') {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.statusCode = 204; res.end(); return;
  }

  // ==========================================================================
  // 管理用ページの保護（公開前の安全対策）
  //  ・開発用に作った入口は完全に閉じる
  //  ・お客様の個人情報を含む画面は「合言葉」が必要
  // ==========================================================================
  const ADMIN_KEY = config.ADMIN_KEY || '';
  const CLOSED_PATHS = ['/setup', '/inspect', '/cancel-booking', '/complete-orders', '/paylink', '/availability', '/quote'];
  const SECRET_PATHS = ['/notifications', '/failures', '/dashboard', '/confirm-cancel', '/do-cancel', '/confirm-uncancel', '/do-uncancel',
    '/analytics', '/analytics.csv', '/add-phone', '/add-extra', '/cancel-extra', '/confirm-refund', '/do-refund', '/set-calendar', '/confirm-edit', '/do-edit', '/undo-edit'];
  function notFound() {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Not Found');
  }
  if (CLOSED_PATHS.indexOf(url) !== -1) { notFound(); return; }
  if (SECRET_PATHS.indexOf(url) !== -1) {
    const givenKey = new URLSearchParams(req.url.split('?')[1] || '').get('key');
    if (!ADMIN_KEY || ADMIN_KEY.length < 16 || givenKey !== ADMIN_KEY) { notFound(); return; }
  }

  // ---- サイトに来た人を数える（ページを開いた時に1回だけ呼ばれる。人数を足すだけ） ----
  if (url === '/visit' && (req.method === 'GET' || req.method === 'POST')) {
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    if (!BOT_UA.test(String(req.headers['user-agent'] || '')) && !isCheckoutReturn(q.get('ref'))) {
      const src = sourceLabel(q.get('ref') || '', q.get('utm'));
      // s=0 は「この画面ではもう数えたが、今日の1人目はまだ」の合図。古いページ（s・uなし）は今まで通り訪問の回数だけ数える
      if (q.get('s') !== '0') addVisit(src);
      if (q.get('u') === '1') addVisit(src, VISITORS_PATH);
    }
    res.statusCode = 204; res.end(); return;
  }

  // ---- 予約ページの中で見られたものを数える（項目ごとに1回の訪問で1回だけ呼ばれる） ----
  if (url === '/view' && (req.method === 'GET' || req.method === 'POST')) {
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    if (!BOT_UA.test(String(req.headers['user-agent'] || ''))) addView(String(q.get('k') || ''));
    res.statusCode = 204; res.end(); return;
  }

  if (url === '/health') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: true, service: 'nogiku-booking', configured: isConfigured(), time: new Date().toISOString() }));
    return;
  }

  if (url === '/setup' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(isConfigured() ? setupPage('✅ すでに設定済みです（安全のため、上書きはできません）。', '#1a7f3c') : setupPage('', ''));
    return;
  }

  if (url === '/setup' && req.method === 'POST') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (isConfigured()) { res.statusCode = 403; res.end(setupPage('❌ すでに設定済みのため、変更できません。', '#b00')); return; }
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      const p = new URLSearchParams(body);
      const token = (p.get('token') || '').trim();
      const location = (p.get('location') || '').trim();
      if (!token || !location) { res.end(setupPage('⚠️ トークンとLocation IDの両方を入れてください。', '#b00')); return; }
      config.SQUARE_ACCESS_TOKEN = token; // 検証用に一時セット
      const r = await sq('GET', '/v2/locations');
      if (!r.ok) { config = loadConfig(); res.end(setupPage('❌ Squareに接続できませんでした（トークンが違うかもしれません）。もう一度お試しください。（エラー: ' + r.status + '）', '#b00')); return; }
      saveConfig(token, location);
      const locs = (r.data.locations || []).map(l => '・' + (l.name || '(名称なし)') + ' … ' + l.id).join('<br>');
      res.end(setupPage('✅ 成功！ Squareとつながり、保存できました。<br><br>登録されている店舗：<br>' + locs, '#1a7f3c'));
    });
    return;
  }

  // ---- 一時用：Squareの登録内容を確認 ----
  if (url === '/inspect' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (!isConfigured()) { res.statusCode = 400; res.end(JSON.stringify({ error: 'not configured' })); return; }
    (async () => {
      const out = {};
      const loc = await sq('GET', '/v2/locations');
      out.locations_status = loc.status;
      const cat = await sq('GET', '/v2/catalog/list?types=ITEM');
      out.catalog_status = cat.status;
      out.services = (cat.data.objects || []).map(o => ({
        item_id: o.id,
        name: o.item_data && o.item_data.name,
        product_type: o.item_data && o.item_data.product_type,
        variations: ((o.item_data && o.item_data.variations) || []).map(v => ({
          variation_id: v.id,
          name: v.item_variation_data && v.item_variation_data.name,
          price: v.item_variation_data && v.item_variation_data.price_money,
          service_duration_ms: v.item_variation_data && v.item_variation_data.service_duration,
          team_member_ids: v.item_variation_data && v.item_variation_data.team_member_ids
        }))
      }));
      const team = await sq('GET', '/v2/bookings/team-member-booking-profiles');
      out.team_status = team.status;
      out.team = (team.data.team_member_booking_profiles || []).map(t => ({
        team_member_id: t.team_member_id, display_name: t.display_name, is_bookable: t.is_bookable
      }));
      if (cat.data.errors) out.catalog_errors = cat.data.errors;
      if (team.data.errors) out.team_errors = team.data.errors;
      res.end(JSON.stringify(out, null, 2));
    })();
    return;
  }

  // ---- その日の空き枠（サイトの予約画面が使う） ----
  if (url === '/slots' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (!isConfigured()) { res.statusCode = 400; res.end(JSON.stringify({ error: 'not configured' })); return; }
    const q = new URLSearchParams((req.url.split('?')[1] || ''));
    const plan = q.get('plan');
    const people = parseInt(q.get('people') || '0', 10);
    const date = q.get('date'); // YYYY-MM-DD（日本時間の日付）
    const mineHold = validHoldId(q.get('mine')) ? q.get('mine') : null; // ご本人の仮押さえ（端末に保存された引換券）
    if (!plan || !people || !date) { res.statusCode = 400; res.end(JSON.stringify({ error: 'plan, people, date required' })); return; }
    const noonUtc = date + 'T03:00:00Z'; // その日の正午(JST)で平日/休日を判定
    const variation = pickVariation(plan, people, noonUtc);
    if (!variation) { res.statusCode = 400; res.end(JSON.stringify({ error: 'unknown plan/people' })); return; }
    const nenDay = isNenmatsuDate(date) || isNenmatsuTestDay(date, q);
    if (nenDay && !nenmatsuAllowed(q)) {   // 年末年始：公開前は一般のお客様に売らない
      res.end(JSON.stringify({ holiday: isHolidayJST(noonUtc), nenmatsu: true, closed: true, message: NENMATSU_CLOSED_MSG, slots: [] }));
      return;
    }
    (async () => {
      let nenVar = null;
      if (nenDay) {
        nenVar = await nenmatsuVariation(plan, people);
        if (!nenVar) {   // 年末年始のサービスが見つからない → 間違った料金で売らないよう、枠を出さない
          res.end(JSON.stringify({ holiday: isHolidayJST(noonUtc), nenmatsu: true, closed: true,
            message: '年末年始のご予約は、ただいま準備中です。お手数ですが、お電話（080-3224-3372）でお問い合わせください。', slots: [] }));
          return;
        }
      }
      const dayStart = new Date(date + 'T00:00:00+09:00').getTime();
      const dayEnd = new Date(date + 'T23:59:59+09:00').getTime();
      const now = Date.now();
      if (dayEnd < now) { res.end(JSON.stringify({ holiday: isHolidayJST(noonUtc), slots: [] })); return; }
      const startAt = new Date(Math.max(dayStart, now + 60000)).toISOString();
      const endAt = new Date(dayEnd).toISOString();
      const locId = await getLocationId();
      const bookable = await getBookableTeam();
      const roomIds = [...bookable];
      // 念のため数回問い合わせて結果を合体する（部屋に絞り込んだので、結果のぶれは原則起きない）
      const SEARCH_TRIES = 3;
      let r = { status: 0, data: {} };
      const found = [];
      for (let i = 0; i < SEARCH_TRIES; i++) {
        r = await searchAvailability(startAt, endAt, locId, variation, roomIds);
        (r.data.availabilities || []).forEach(a => {
          (a.appointment_segments || []).forEach(seg => {
            found.push({ start_at: a.start_at, team: seg.team_member_id });
          });
        });
      }
      // 短時間キャッシュに覚えさせ、直近に見つかった枠もあわせて表示（ちらつき防止）
      const stable = rememberSlots(plan + '|' + people + '|' + date, found);
      const seen = new Set();
      const slots = [];
      const nowMs2 = Date.now();
      stable.forEach(av => {
        // 「部屋」(予約可能スタッフ)の枠だけを採用。個人カレンダー由来の枠は除外
        if (!bookable.has(av.team)) return;
        // すでに過ぎた時間は出さない
        if (new Date(av.start_at).getTime() <= nowMs2) return;
        // 他のお客様がお手続き中（仮押さえ）の枠は表示しない（ご本人の仮押さえ＝mine は表示する）
        if (!seen.has(av.start_at) && !isHeld(av.start_at, av.team, mineHold)) {
          seen.add(av.start_at);
          slots.push({ start_at: av.start_at, team: av.team });
        }
      });
      slots.sort((x, y) => (x.start_at < y.start_at ? -1 : 1));
      res.end(JSON.stringify({
        status: r.status,
        holiday: isHolidayJST(noonUtc),
        nenmatsu: nenDay || undefined,
        price: nenVar ? nenVar.price : undefined,
        variation_id: variation,
        errors: r.data.errors || null,
        slots
      }));
    })();
    return;
  }

  // ---- 予約の確保＋決済ページ（★予約はSquareのカレンダーに自動登録される） ----
  // ---- 入力画面を開いた時点の仮押さえ（お客様情報の入力中も枠を守る） ----
  if (url === '/hold' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const q = new URLSearchParams((req.url.split('?')[1] || ''));
    const startAt = q.get('start_at');
    const team = q.get('team');
    const prev = q.get('prev'); // 前の仮押さえ（戻る操作のとき解除する）
    if (!startAt || !team) { res.statusCode = 400; res.end(JSON.stringify({ ok: false })); return; }
    const holdPeople = parseInt(q.get('people') || '0', 10);
    if (!MENU[q.get('plan')] || !(holdPeople >= 1 && holdPeople <= 10) || isNaN(new Date(startAt).getTime())
        || !/^[A-Za-z0-9_-]{1,64}$/.test(team)) {
      res.statusCode = 400; res.end(JSON.stringify({ ok: false })); return;
    }
    if (isNenmatsu(startAt) && !nenmatsuAllowed(q)) {
      res.end(JSON.stringify({ ok: false, message: NENMATSU_CLOSED_MSG })); return;
    }

    let list = loadPending();
    const now = Date.now();
    // 前の仮押さえ（同じお客様の端末に保存されていた引換券）の扱い（2026-10-31変更）
    const prevHold = validHoldId(prev) ? list.find(h => h.id === prev && !h.done) : null;
    if (prevHold && prevHold.order_id) {
      // すでに決済ページまで進んでいた仮押さえ
      if (!prevHold.superseded && prevHold.start_at === startAt && prevHold.team === team
          && (now - prevHold.created_at) / 60000 < HOLD_MINUTES) {
        // 同じ枠に戻ってきたご本人 → そのまま引き継ぐ（古い決済ページは「お支払いへ進む」のときに後始末する）
        prevHold.created_at = now;
        savePending(list);
        res.end(JSON.stringify({ ok: true, hold_id: prevHold.id, minutes: HOLD_MINUTES }));
        return;
      }
      // 別の枠を選び直した → 古い決済ページを後始末（支払い済みなら残す）
      prevHold.superseded = true;
      savePending(list);
      retireAndRecord(prevHold, '別の時間を選び直したため').catch(() => {});
      list = loadPending();
    } else if (prevHold) {
      list = list.filter(h => h.id !== prev);                   // 入力画面だけの仮押さえ → 解除
    }
    const held = list.some(h => !h.done && !h.superseded && holdCovers(h, startAt, team)
      && (now - h.created_at) / 60000 < HOLD_MINUTES);
    if (held) {
      savePending(list);
      res.end(JSON.stringify({ ok: false, message: 'この枠は現在ほかのお客様がお手続き中です。少し時間をおくか、別の時間をお選びください。' }));
      return;
    }
    const holdId = newHoldId();
    const src = sourceLabel(q.get('ref') || '', q.get('utm'));
    const dev = deviceLabel(req.headers['user-agent']);
    const tl = touchLabels(q);
    list.push({ id: holdId, created_at: now, start_at: startAt, team, stage: 'form',
                plan: q.get('plan') || '', people: String(holdPeople),
                src, dev, first: tl.first, last: tl.last });
    savePending(list);
    // 統計：時間枠が選ばれた（入力画面を開いた）
    const pp = planParts(q.get('plan'));
    const jp = jstParts(startAt);
    logEvent([jstNow(), '①時間を選択', pp.name, pp.room, holdPeople,
              jp.date, jp.time, isHolidayJST(startAt) ? '土日祝' : '平日', '', '', holdId,
              '', src, daysAhead(startAt), dev], { '最初の流入': tl.first, '最後の流入': tl.last });
    res.end(JSON.stringify({ ok: true, hold_id: holdId, minutes: HOLD_MINUTES }));
    return;
  }

  // ---- 仮押さえの解除（入力画面を閉じたとき） ----
  if (url === '/release' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const q = new URLSearchParams((req.url.split('?')[1] || ''));
    const id = q.get('id');
    if (id) {
      const h = loadPending().find(x => x.id === id);
      if (h && !h.order_id) {   // 決済ページに進む前にやめた場合だけ記録
        const pp = planParts(h.plan);
        const jp = jstParts(h.start_at);
        logEvent([jstNow(), '×入力画面で中断', pp.name, pp.room, h.people || '',
                  jp.date, jp.time, isHolidayJST(h.start_at) ? '土日祝' : '平日', '', '', id]);
      }
      if (h && h.order_id) {
        // 決済ページまで進んでいた仮押さえ → 記録はすぐ消さず、古い決済ページを後始末する（2026-10-31変更）
        //   （以前は記録だけ消していたため、古いページで支払われると予約が作られない恐れがあった）
        const list2 = loadPending();
        const cur = list2.find(x => x.id === id);
        if (cur) { cur.superseded = true; savePending(list2); }
        retireAndRecord(h, '入力画面を閉じたため').catch(() => {});
      } else {
        savePending(loadPending().filter(x => x.id !== id));
      }
    }
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // ---- たまっている未完了の注文をまとめて完了にする（一時用） ----
  if (url === '/complete-orders' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    (async () => {
      const locId = await getLocationId();
      const q2 = new URLSearchParams((req.url.split('?')[1] || ''));
      const limit = Math.min(parseInt(q2.get('limit') || '5', 10) || 5, 20);
      const r = await sq('POST', '/v2/orders/search', {
        location_ids: [locId],
        query: { filter: { state_filter: { states: ['OPEN'] } } },
        limit
      });
      const orders = r.data.orders || [];
      let done = 0;
      for (const o of orders) {
        const paid = (o.tenders && o.tenders.length > 0);
        // 決済から10分たっていない注文は触らない（お客様の画面にエラーが出るため）
        const ageMin = (Date.now() - new Date(o.created_at).getTime()) / 60000;
        if (paid && ageMin >= 10) { await completeOrder(o.id); done++; }
      }
      res.end(JSON.stringify({
        ok: true, 未完了だった件数: orders.length, 完了にした件数: done,
        残りがあれば: orders.length >= limit ? 'もう一度このページを開いてください' : 'すべて完了しました'
      }));
    })();
    return;
  }

  // ---- 予約通知の履歴（新しい順に表示） ----
  if (url === '/notifications' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    try {
      const list = JSON.parse(fs.readFileSync(NOTIFY_PATH, 'utf8'));
      res.end(list.slice().reverse().map(n =>
        '━━━━━━ ' + n.at + ' ━━━━━━\n' + n.date + ' ' + n.time + '〜 / ' + n.plan + ' / ' + n.people + '名'
      ).join('\n\n') + '\n\n※ お客様のお名前・連絡先はここには保存していません。Squareの予約カレンダーをご確認ください。');
    } catch (e) { res.end('まだ予約通知はありません。'); }
    return;
  }

  // ---- データ分析ダッシュボード ----
  if (url === '/dashboard' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    let rows = [];
    try {
      const csv = fs.readFileSync(LOG_PATH, 'utf8').replace(/^﻿/, '');
      const lines = csv.split('\n').filter(l => l.trim());
      const head = lines.shift().split(',');
      rows = lines.map(line => {
        // 簡易CSVパース（"..." の中のカンマに対応）
        const cells = []; let cur = ''; let q = false;
        for (const ch of line) {
          if (ch === '"') q = !q;
          else if (ch === ',' && !q) { cells.push(cur); cur = ''; }
          else cur += ch;
        }
        cells.push(cur);
        const o = {};
        head.forEach((h, i) => o[h] = (cells[i] || '').trim());
        return o;
      });
    } catch (e) {}
    rows = applyBookingEdits(rows);   // 管理画面で直した予約の内容を当てる
    // キャンセル状態などは期間に関係なく「全部の記録」から判定するため、絞り込む前の一覧を残しておく
    rows.forEach(r => { if (r['流入元']) r['流入元'] = normSrc(r['流入元']); });   // これまでの記録も表示ではまとめる
    const allRows = rows;
    // ---- 期間の絞り込み（今日／今週／今月／全期間） ----
    const dq = new URLSearchParams(req.url.split('?')[1] || '');
    const dashKey = dq.get('key') || '';
    const period = dq.get('period') || 'day';
    const nowJ = new Date(Date.now() + 9 * 3600000);
    const todayStr = nowJ.toISOString().slice(0, 10);
    const monthStr = nowJ.toISOString().slice(0, 7);
    const dowMon = (nowJ.getUTCDay() + 6) % 7;
    const mondayStr = new Date(nowJ.getTime() - dowMon * 86400000).toISOString().slice(0, 10);
    const yesterdayStr = new Date(nowJ.getTime() - 86400000).toISOString().slice(0, 10);
    const fromStr = (dq.get('from') || '').slice(0, 10);
    const toStr = (dq.get('to') || '').slice(0, 10);
    if (fromStr || toStr) {
      rows = rows.filter(r => {
        const d = (r['記録日時(JST)'] || '').slice(0, 10);
        if (!d) return false;
        if (fromStr && d < fromStr) return false;
        if (toStr && d > toStr) return false;
        return true;
      });
    } else if (period !== 'all') {
      rows = rows.filter(r => {
        const d = (r['記録日時(JST)'] || '').slice(0, 10);
        if (!d) return false;
        if (period === 'day') return d === todayStr;
        if (period === 'yesterday') return d === yesterdayStr;
        if (period === 'week') return d >= mondayStr;
        if (period === 'month') return d.slice(0, 7) === monthStr;
        return true;
      });
    }
    let vFrom = '', vTo = '';
    if (fromStr || toStr) { vFrom = fromStr; vTo = toStr; }
    else if (period === 'day') { vFrom = vTo = todayStr; }
    else if (period === 'yesterday') { vFrom = vTo = yesterdayStr; }
    else if (period === 'week') { vFrom = mondayStr; }
    else if (period === 'month') { vFrom = monthStr + '-01'; }
    res.end(dashboardPage(rows, loadFailures(), period, fromStr, toStr, dashKey, allRows, dq.get('msg') || '', sumVisits(vFrom, vTo), sumViews(vFrom, vTo), sumVisits(vFrom, vTo, VISITORS_PATH), dq.get('cal') || ''));
    return;
  }

  // ---- 電話予約の手入力（データ画面から） ----
  //   ※ 予約データの画面に記録するためだけのもの。Squareのカレンダーへの登録は別途Squareで行う
  //   ※ 電話予約は当日現地払いのため、「利用日時」を記録日時にする（＝利用した日の売上として数える）
  if (url === '/add-phone' && req.method === 'GET') {
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const key = q.get('key') || '';
    const back = (m) => { res.statusCode = 302; res.setHeader('Location', '/dashboard?key=' + encodeURIComponent(key) + '&msg=' + m); res.end(); };
    const date = (q.get('date') || '').trim();
    const time = (q.get('time') || '').trim();
    const planName = q.get('plan') === '180分旅館' ? '180分旅館' : '120分';
    const room = q.get('room') === '月読' ? '月読' : '天照';
    const people = parseInt(q.get('people') || '0', 10);
    const amount = parseInt(String(q.get('amount') || '').replace(/[^0-9]/g, ''), 10);
    const pref = (q.get('pref') || '').trim().slice(0, 10);
    const city = (q.get('city') || '').trim().slice(0, 20);
    const repeatIn = q.get('repeat');
    const repeat = (repeatIn === '新規' || repeatIn === 'リピーター') ? repeatIn : '';   // 「わからない」は空欄（集計では（不明））
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time) || !(people >= 1 && people <= 10)
        || !(amount >= 0 && amount <= 1000000)) { back('phone_ng'); return; }
    const visitUtc = new Date(date + 'T' + time + ':00+09:00').toISOString();
    const sid = 'tel' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    logEvent([date + ' ' + time + ':00', '③決済完了', planName, room, people, date, time,
              isHolidayJST(visitUtc) ? '土日祝' : '平日', pref, amount, sid, repeat, '電話', daysAhead(visitUtc), ''],
             { '市区町村': city, '支払い方法': '当日現地払い' });
    back('phone_ok');
    return;
  }

  // ---- 追加売上（レンタル品・ドリンクなど）の月ごとの合計を入力 ----
  //   記録日時はその月の末日にする（「今月」「期間指定」で、その月の売上として数えるため）
  // ---- 休館日・売り止めの入力（2026-11追加。予約率の計算だけに使う） ----
  if (url === '/set-calendar' && req.method === 'GET') {
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const key = q.get('key') || '';
    const date = q.get('date') || '';
    const act = q.get('act') || '';
    const cal = (q.get('cal') || '').slice(0, 7);
    const room = q.get('room') || '', time = q.get('time') || '';
    let msg = 'cal_ng';
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const c = loadCalendar();
      const without = (arr, v) => arr.filter(x => x !== v);
      if (act === 'close' || act === 'open') {
        c.closed = without(c.closed, date);
        if (act === 'close') c.closed.push(date);
        c.closed.sort();
        msg = 'cal_ok';
      } else if ((act === 'block' || act === 'unblock') && SLOT_DEFS.some(x => x.room === room && x.time === time)) {
        const k = slotKey(date, room, time);
        c.blocked = without(c.blocked, k);
        c.unblocked = without(c.unblocked, k);
        if (act === 'block') {
          c.blocked.push(k);
        } else {
          // 休館日明けの自動の売り止めを「売る」に戻すときは、そのことを覚えておく
          const closedSet = new Set(c.closed);
          if (room === AUTO_BLOCK.room && time === AUTO_BLOCK.time && closedSet.has(addDaysStr(date, -1)) && !closedSet.has(date)) c.unblocked.push(k);
        }
        msg = 'cal_ok';
      }
      if (msg === 'cal_ok') saveCalendar(c);
    }
    res.statusCode = 302;
    res.setHeader('Location', '/dashboard?key=' + encodeURIComponent(key) + (/^\d{4}-\d{2}$/.test(cal) ? '&cal=' + cal : '') + '&msg=' + msg + '#nyuryoku');
    res.end();
    return;
  }

  if (url === '/add-extra' && req.method === 'GET') {
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const key = q.get('key') || '';
    const back = (m) => { res.statusCode = 302; res.setHeader('Location', '/dashboard?period=month&key=' + encodeURIComponent(key) + '&msg=' + m); res.end(); };
    const month = (q.get('month') || '').trim();
    const amount = parseInt(String(q.get('amount') || '').replace(/[^0-9]/g, ''), 10);
    if (!/^\d{4}-\d{2}$/.test(month) || !(amount > 0 && amount <= 10000000)) { back('extra_ng'); return; }
    const [yy, mm] = month.split('-').map(Number);
    const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    const sid = 'ex' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    logEvent([month + '-' + String(lastDay).padStart(2, '0') + ' 23:59:00', '⑤追加売上', '追加売上', '', '', month, '', '', '', amount, sid]);
    back('extra_ok');
    return;
  }

  // ---- 追加売上の取り消し（入力ミスの訂正用。確認画面 → 実行） ----
  if (url === '/cancel-extra' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const id = q.get('id') || '';
    const key = q.get('key') || '';
    const keyQS = 'key=' + encodeURIComponent(key);
    const all = loadAnalyticsRows();
    const target = all.find(r => r['セッションID'] === id && r['段階'] === '⑤追加売上');
    const already = all.some(r => r['セッションID'] === id && r['段階'] === '⑤追加売上取消');
    if (!target || already) {
      res.end(simpleConfirmPage('見つかりませんでした', '<p>対象の追加売上が見つからないか、すでに取り消されています。</p>', '', '', '/dashboard?' + keyQS));
      return;
    }
    if (q.get('go') !== '1') {
      res.end(simpleConfirmPage('追加売上の取り消し',
        `<p>${escHtml(target['予約日'])}分の追加売上 ¥${Number(target['金額'] || 0).toLocaleString()} を取り消します。よろしいですか？</p>`,
        '/cancel-extra?id=' + encodeURIComponent(id) + '&go=1&' + keyQS, '取り消す', '/dashboard?' + keyQS));
      return;
    }
    logEvent([jstNow(), '⑤追加売上取消', '追加売上', '', '', target['予約日'] || '', '', '', '', target['金額'] || '', id]);
    res.statusCode = 302;
    res.setHeader('Location', '/dashboard?' + keyQS + '&msg=extra_cancel');
    res.end();
    return;
  }

  // ---- キャンセル処理：確認画面 ----
  if (url === '/confirm-cancel' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const id = q.get('id') || '';
    const key = q.get('key') || '';
    const keyQS = 'key=' + encodeURIComponent(key);
    const rows = loadAnalyticsRows();
    const target = rows.find(r => r['セッションID'] === id && r['段階'] === '③決済完了');
    if (!target) {
      res.end(simpleConfirmPage('見つかりませんでした', '<p>対象の予約データが見つかりませんでした。すでに処理済みか、IDが間違っている可能性があります。</p>', '', '', '/dashboard?' + keyQS));
      return;
    }
    // すでにキャンセル済みなら、その時の返金額を最初から入れておく（「返金額を直す」用）
    let current = null, isCancelled = false;
    rows.forEach(r => {
      if (r['セッションID'] !== id) return;
      if (r['段階'] === '④キャンセル') { isCancelled = true; current = (r['返金額'] !== undefined && r['返金額'] !== '') ? (parseInt(r['返金額'], 10) || 0) : (parseInt(target['金額'] || '0', 10) || 0); }
      if (r['段階'] === '④キャンセル取消') { isCancelled = false; current = null; }
    });
    res.end(refundFormPage('cancel', target, id, key, isCancelled ? current : null));
    return;
  }

  // ---- キャンセル処理：実行 ----
  if (url === '/do-cancel' && req.method === 'GET') {
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const id = q.get('id') || '';
    const key = q.get('key') || '';
    const rows = loadAnalyticsRows();
    const target = rows.find(r => r['セッションID'] === id && r['段階'] === '③決済完了');
    let msg = 'cancel_ng';
    if (target) {
      const refund = readRefund(q, parseInt(target['金額'] || '0', 10) || 0);
      if (refund !== null) {
        logEvent([jstNow(), '④キャンセル', target['プラン'] || '', target['部屋'] || '', target['人数'] || '',
          target['予約日'] || '', target['予約時刻'] || '', target['曜日区分'] || '',
          target['都道府県'] || '', target['金額'] || '', id,
          target['新規/リピーター'] || '', target['流入元'] || '', target['何日前'] || '', target['端末'] || ''],
          { '市区町村': target['市区町村'] || '', '支払い方法': target['支払い方法'] || '', '返金額': String(refund) });
        msg = 'cancel_ok';
      }
    }
    res.statusCode = 302;
    res.setHeader('Location', '/dashboard?key=' + encodeURIComponent(key) + '&msg=' + msg);
    res.end();
    return;
  }

  // ---- 予約の編集：入力画面（2026-11追加） ----
  if (url === '/confirm-edit' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const id = q.get('id') || '';
    const key = q.get('key') || '';
    const keyQS = 'key=' + encodeURIComponent(key);
    const rows = loadAnalyticsRows();
    const t = rows.find(r => r['セッションID'] === id && r['段階'] === '③決済完了');
    if (!t) { res.end(simpleConfirmPage('見つかりませんでした', '<p>対象の予約データが見つかりませんでした。</p>', '', '', '/dashboard?' + keyQS)); return; }
    const hist = rows.filter(r => r['セッションID'] === id && (r['段階'] === '⑦予約変更' || r['段階'] === '⑦変更を戻す'));
    const o = t._orig || t;
    const date = (t['予約日'] || '').slice(0, 10).replace(/\//g, '-');
    const time = (t['予約時刻'] || '').slice(0, 5).padStart(5, '0');
    const opt = (list, cur) => Array.from(new Set(list.concat(cur ? [cur] : []))).map(v => '<option' + (v === cur ? ' selected' : '') + '>' + escHtml(v) + '</option>').join('');
    const line = r => escHtml(r['予約日']) + ' ' + escHtml(r['予約時刻']) + '　' + escHtml(r['プラン']) + ' ' + escHtml(r['部屋']) + '　' + escHtml(r['人数']) + '名　¥' + (parseInt(r['金額'] || '0', 10) || 0).toLocaleString();
    res.end(`<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>予約の編集 - NOGIKU 予約データ</title>
<style>
  body{margin:0;background:#efe8d4;color:#2b2620;font-family:"Hiragino Sans","Yu Gothic",-apple-system,sans-serif;line-height:1.8;}
  .wrap{max-width:520px;margin:40px auto;padding:0 16px;}
  .card{background:#fff;border:1px solid #d9cfae;border-radius:16px;padding:24px 20px;}
  h1{font-size:18px;margin:0 0 12px;}
  p{font-size:13.5px;margin:0 0 10px;}
  .now{background:#f6f1e3;border-radius:10px;padding:10px 12px;font-size:13px;margin-bottom:16px;}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
  label{display:flex;flex-direction:column;font-size:12px;font-weight:700;color:#83795f;gap:4px;}
  input,select{padding:9px 10px;border:1px solid #d9cfae;border-radius:8px;font-size:16px;font-family:inherit;color:#2b2620;background:#fff;}
  .btn{display:inline-block;padding:11px 22px;border-radius:100px;text-decoration:none;font-weight:800;font-size:14px;margin:16px 8px 0 0;border:none;cursor:pointer;font-family:inherit;}
  .btn.go{background:#2d5f7d;color:#fff;} .btn.back{background:#fff;color:#2b2620;border:1px solid #d9cfae;}
  .note{font-size:12px;color:#a33;margin-top:14px;}
  .hist{font-size:12px;color:#83795f;margin-top:18px;border-top:1px dashed #d9cfae;padding-top:10px;}
  .undo{color:#a33;font-weight:700;}
</style></head>
<body><div class="wrap"><div class="card">
  <h1>予約の編集</h1>
  <div class="now">今の内容：${line(t)}${t._editedAt ? '<br>最初の内容：' + line(Object.assign({}, t, o)) : ''}</div>
  <form method="get" action="/do-edit">
    <input type="hidden" name="id" value="${escHtml(id)}"><input type="hidden" name="key" value="${escHtml(key)}">
    <div class="grid">
      <label>利用日<input type="date" name="date" value="${escHtml(date)}" required></label>
      <label>時刻<input type="time" name="time" value="${escHtml(time)}" step="1800" required></label>
      <label>部屋<select name="room">${opt(['天照', '月読'], t['部屋'])}</select></label>
      <label>プラン<select name="plan">${opt(['120分', '180分旅館', '270分貸切＋喫茶室'], t['プラン'])}</select></label>
      <label>人数<select name="people">${[1,2,3,4,5,6,7,8,9,10].map(n => '<option value="' + n + '"' + (String(n) === String(t['人数']) ? ' selected' : '') + '>' + n + '名</option>').join('')}</select></label>
      <label>金額（円）<input type="number" name="amount" min="0" max="1000000" step="1" inputmode="numeric" value="${parseInt(t['金額'] || '0', 10) || 0}" required></label>
    </div>
    <p class="note">※ ここで直すのは、管理画面の記録（一覧・売上・集計）だけです。Squareのカレンダーの予約は変わらないので、日にちや時刻を変えた場合は、Squareでも直してください。<br>
    ※ 金額は「最終的にいただく金額」を入れてください。Squareで一部返金した場合は、編集ではなく「一部返金を記録」を使ってください。</p>
    <button type="submit" class="btn go">この内容で保存する</button>
    <a class="btn back" href="/dashboard?${keyQS}">戻る</a>
  </form>
  ${hist.length ? '<div class="hist"><b>変更の履歴</b><br>' + hist.map(h => escHtml(h['記録日時(JST)']) + '　' + (h['段階'] === '⑦変更を戻す' ? '最初の内容に戻した' : line(h))).join('<br>') + '</div>' : ''}
  ${t._editedAt ? '<p style="margin-top:12px;"><a class="undo" href="/undo-edit?id=' + encodeURIComponent(id) + '&' + keyQS + '" onclick="return confirm(\'最初の内容に戻しますか？\')">変更をやめて、最初の内容に戻す</a></p>' : ''}
</div></div></body></html>`);
    return;
  }

  // ---- 予約の編集：保存／最初の内容に戻す ----
  if ((url === '/do-edit' || url === '/undo-edit') && req.method === 'GET') {
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const id = q.get('id') || '';
    const key = q.get('key') || '';
    const rows = loadAnalyticsRows();
    const t = rows.find(r => r['セッションID'] === id && r['段階'] === '③決済完了');
    let msg = 'edit_ng';
    if (t && url === '/undo-edit') {
      const o = Object.assign({}, t, t._orig || {});
      logEvent([jstNow(), '⑦変更を戻す', o['プラン'] || '', o['部屋'] || '', o['人数'] || '', o['予約日'] || '', o['予約時刻'] || '',
        o['曜日区分'] || '', t['都道府県'] || '', o['金額'] || '', id, t['新規/リピーター'] || '', t['流入元'] || '', t['何日前'] || '', t['端末'] || '']);
      msg = 'edit_undo';
    } else if (t) {
      const date = (q.get('date') || '').trim();
      const time = (q.get('time') || '').trim().slice(0, 5);
      const room = q.get('room') === '月読' ? '月読' : '天照';
      const plan = String(q.get('plan') || '').trim().slice(0, 30) || t['プラン'] || '';
      const people = parseInt(q.get('people') || '0', 10);
      const amount = parseInt(String(q.get('amount') || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[^0-9]/g, ''), 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}$/.test(time) && people >= 1 && people <= 10 && amount >= 0 && amount <= 1000000) {
        const visitUtc = new Date(date + 'T' + time + ':00+09:00').toISOString();
        logEvent([jstNow(), '⑦予約変更', plan, room, people, date, time, isHolidayJST(visitUtc) ? '土日祝' : '平日',
          t['都道府県'] || '', amount, id, t['新規/リピーター'] || '', t['流入元'] || '', t['何日前'] || '', t['端末'] || '']);
        msg = 'edit_ok';
      }
    }
    res.statusCode = 302;
    res.setHeader('Location', '/dashboard?key=' + encodeURIComponent(key) + '&msg=' + msg);
    res.end();
    return;
  }

  // ---- 一部返金（キャンセルはせず、一部だけ返した場合）：入力画面 ----（2026-11-03追加）
  if (url === '/confirm-refund' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const id = q.get('id') || '';
    const key = q.get('key') || '';
    const keyQS = 'key=' + encodeURIComponent(key);
    const rows = loadAnalyticsRows();
    const target = rows.find(r => r['セッションID'] === id && r['段階'] === '③決済完了');
    if (!target) {
      res.end(simpleConfirmPage('見つかりませんでした', '<p>対象の予約データが見つかりませんでした。</p>', '', '', '/dashboard?' + keyQS));
      return;
    }
    let current = null;
    rows.forEach(r => { if (r['セッションID'] === id && r['段階'] === '⑥一部返金') current = parseInt(r['返金額'] || '0', 10) || 0; });
    res.end(refundFormPage('partial', target, id, key, current));
    return;
  }

  // ---- 一部返金：記録（一番新しい記録が今の金額。0を入れると「なし」に戻る） ----
  if (url === '/do-refund' && req.method === 'GET') {
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const id = q.get('id') || '';
    const key = q.get('key') || '';
    const rows = loadAnalyticsRows();
    const target = rows.find(r => r['セッションID'] === id && r['段階'] === '③決済完了');
    let msg = 'refund_ng';
    if (target) {
      const refund = readRefund(q, parseInt(target['金額'] || '0', 10) || 0);
      if (refund !== null) {
        logEvent([jstNow(), '⑥一部返金', target['プラン'] || '', target['部屋'] || '', target['人数'] || '',
          target['予約日'] || '', target['予約時刻'] || '', target['曜日区分'] || '',
          target['都道府県'] || '', target['金額'] || '', id,
          target['新規/リピーター'] || '', target['流入元'] || '', target['何日前'] || '', target['端末'] || ''],
          { '市区町村': target['市区町村'] || '', '支払い方法': target['支払い方法'] || '', '返金額': String(refund) });
        msg = 'refund_ok';
      }
    }
    res.statusCode = 302;
    res.setHeader('Location', '/dashboard?key=' + encodeURIComponent(key) + '&msg=' + msg);
    res.end();
    return;
  }

  // ---- キャンセル取り消し：確認画面 ----
  if (url === '/confirm-uncancel' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const id = q.get('id') || '';
    const key = q.get('key') || '';
    const keyQS = 'key=' + encodeURIComponent(key);
    const rows = loadAnalyticsRows();
    const target = rows.find(r => r['セッションID'] === id && r['段階'] === '③決済完了');
    if (!target) {
      res.end(simpleConfirmPage('見つかりませんでした', '<p>対象の予約データが見つかりませんでした。</p>', '', '', '/dashboard?' + keyQS));
      return;
    }
    const body = `<p>以下の予約の「キャンセル」を取り消し、通常の予約に戻します。よろしいですか？</p>
      <p>${escHtml(target['予約日'])} ${escHtml(target['予約時刻'])}〜<br>
      ${escHtml(target['プラン'])} ${escHtml(target['部屋'])} / ${escHtml(target['人数'])}名</p>`;
    res.end(simpleConfirmPage('キャンセル取り消しの確認', body,
      '/do-uncancel?id=' + encodeURIComponent(id) + '&' + keyQS, '取り消しを戻す',
      '/dashboard?' + keyQS));
    return;
  }

  // ---- キャンセル取り消し：実行 ----
  if (url === '/do-uncancel' && req.method === 'GET') {
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const id = q.get('id') || '';
    const key = q.get('key') || '';
    const rows = loadAnalyticsRows();
    const target = rows.find(r => r['セッションID'] === id && r['段階'] === '③決済完了');
    if (target) {
      logEvent([jstNow(), '④キャンセル取消', target['プラン'] || '', target['部屋'] || '', target['人数'] || '',
        target['予約日'] || '', target['予約時刻'] || '', target['曜日区分'] || '',
        target['都道府県'] || '', target['金額'] || '', id,
        target['新規/リピーター'] || '', target['流入元'] || '', target['何日前'] || '', target['端末'] || ''],
        { '市区町村': target['市区町村'] || '', '支払い方法': target['支払い方法'] || '' });
    }
    res.statusCode = 302;
    res.setHeader('Location', '/dashboard?key=' + encodeURIComponent(key));
    res.end();
    return;
  }

  // ---- 統計データの表示（ブラウザで中身を確認する用） ----
  if (url === '/analytics' && req.method === 'GET') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    try { res.end(fs.readFileSync(LOG_PATH, 'utf8')); }
    catch (e) { res.end('まだデータがありません。'); }
    return;
  }

  // ---- 統計データのダウンロード（CSV） ----
  if (url === '/analytics.csv' && req.method === 'GET') {
    try {
      const csv = fs.readFileSync(LOG_PATH, 'utf8');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="nogiku_analytics.csv"');
      res.end(csv);
    } catch (e) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('まだデータがありません。');
    }
    return;
  }

  // お名前・電話番号などの個人情報は、URLに乗らない POST で受け取る（サーバーの記録に残さないため）。
  // 古いページ（ブラウザに残っているもの）のために、しばらくは GET も受け付ける。
  // ==========================================================================
  // 【平日限定】270分貸切＋喫茶室（2026-12追加）
  //   /slots270 … その日の「4時間半とれる開始時刻」と料金
  //   /hold270  … 入力画面を開いたときの仮押さえ（2枠分）
  //   /book270  … 2枠の空きを確認して、決済ページを作る（予約は決済のあとに2つ作る）
  // ==========================================================================
  if ((url === '/slots270' || url === '/hold270' || url === '/book270') && req.method !== 'GET' && req.method !== 'POST') {
    notFound(); return;
  }
  if (url === '/slots270' || url === '/hold270' || url === '/book270') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const handle270 = (q) => {
      const send = (code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
      if (!isConfigured()) { send(400, { ok: false, message: 'not configured' }); return; }
      if (!kissa270Allowed(q)) { send(403, { ok: false, message: 'このプランは、まだご予約いただけません。' }); return; }
      const plan = q.get('plan') || '';
      const room = KISSA270_PLANS[plan];
      const people = parseInt(q.get('people') || '0', 10);
      if (!room || !(people >= 2 && people <= 5)) { send(400, { ok: false, message: 'プランまたは人数が正しくありません（2〜5名）' }); return; }
      const variation120 = MENU[room + '120'].weekday[people];

      // ---- その日の開始時刻 ----
      if (url === '/slots270') {
        const date = q.get('date') || '';
        const mineHold = validHoldId(q.get('mine')) ? q.get('mine') : null;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { send(400, { ok: false, message: 'date required' }); return; }
        (async () => {
          const cat = await findKissa270().catch(() => ({}));
          const v = cat[room] && cat[room].vars[people];
          const base = { ok: true, holiday: isHolidayJST(date + 'T03:00:00Z'), price: v ? v.price : null, item: cat[room] ? cat[room].name : null, slots: [] };
          if (base.holiday) { send(200, base); return; }                  // 土日祝・特日は売らない
          if (isNenmatsuDate(date)) { base.nenmatsu = true; send(200, base); return; }   // 年末年始は売らない
          const dayStart = new Date(date + 'T00:00:00+09:00').getTime();
          const dayEnd = new Date(date + 'T23:59:59+09:00').getTime();
          const now = Date.now();
          if (dayEnd < now) { send(200, base); return; }
          const locId = await getLocationId();
          const bookable = await getBookableTeam();
          const free = new Map();   // 開始時刻 → 空いている部屋スタッフ
          for (let i = 0; i < 3; i++) {
            const r = await searchAvailability(new Date(Math.max(dayStart, now + 60000)).toISOString(), new Date(dayEnd).toISOString(),
              locId, variation120, [...bookable]);
            (r.data.availabilities || []).forEach(a => (a.appointment_segments || []).forEach(sg => {
              if (!bookable.has(sg.team_member_id)) return;
              const t = new Date(a.start_at).toISOString();
              if (!free.has(t)) free.set(t, new Set());
              free.get(t).add(sg.team_member_id);
            }));
          }
          const cal = loadCalendar();
          const closedSet = new Set(cal.closed);
          const roomJa = ROOM_LABEL[room];
          KISSA270_STARTS[room].forEach(hm => {
            const s1 = new Date(date + 'T' + hm + ':00+09:00').toISOString();
            const [, s2] = kissa270Segs(s1);
            if (new Date(s1).getTime() <= now + 60000) return;
            if (closedSet.has(date) || slotBlock(cal, closedSet, date, roomJa, hm) || slotBlock(cal, closedSet, date, roomJa, jstParts(s2).time)) return;
            const a = free.get(s1), b = free.get(s2);
            if (!a || !b) return;
            const team = [...a].find(t => b.has(t));
            if (!team || isHeld(s1, team, mineHold) || isHeld(s2, team, mineHold)) return;
            base.slots.push({ start_at: s1, team, end_at: new Date(new Date(s2).getTime() + 120 * 60000).toISOString() });
          });
          send(200, base);
        })().catch(e => send(500, { ok: false, message: String(e) }));
        return;
      }

      const startAt = q.get('start_at') || '';
      const team = q.get('team') || '';
      if (isNaN(new Date(startAt).getTime()) || !/^[A-Za-z0-9_-]{1,64}$/.test(team)) { send(400, { ok: false, message: '時間が正しくありません' }); return; }
      const s1 = new Date(startAt).toISOString();
      if (isHolidayJST(s1)) { send(400, { ok: false, message: 'このプランは平日のみです' }); return; }
      if (isNenmatsu(s1)) { send(400, { ok: false, message: '年末年始（12月28日〜1月3日）は、このプランはお休みです' }); return; }
      if (KISSA270_STARTS[room].indexOf(jstParts(s1).time) === -1) { send(400, { ok: false, message: 'この時間からは4時間半をおとりできません' }); return; }
      const segTimes = kissa270Segs(s1);
      const nowMs = Date.now();
      const heldByOthers = (myId) => loadPending().some(h => !h.done && !h.superseded && h.id !== myId
        && (nowMs - h.created_at) / 60000 < HOLD_MINUTES && segTimes.some(t => holdCovers(h, t, team)));

      // ---- 入力画面を開いたときの仮押さえ ----
      if (url === '/hold270') {
        let list = loadPending();
        const prev = q.get('prev');
        const prevHold = validHoldId(prev) ? list.find(h => h.id === prev && !h.done) : null;
        if (prevHold && prevHold.order_id) {
          prevHold.superseded = true; savePending(list);
          retireAndRecord(prevHold, '別の時間を選び直したため').catch(() => {});
          list = loadPending();
        } else if (prevHold) {
          list = list.filter(h => h.id !== prev); savePending(list);
        }
        if (heldByOthers(null)) { send(200, { ok: false, message: 'この時間は現在ほかのお客様がお手続き中です。少し時間をおくか、別の時間をお選びください。' }); return; }
        const holdId = newHoldId();
        const src = sourceLabel(q.get('ref') || '', q.get('utm'));
        const dev = deviceLabel(req.headers['user-agent']);
        const tl = touchLabels(q);
        list = loadPending();
        list.push({ id: holdId, created_at: Date.now(), start_at: s1, team, stage: 'form', plan, people: String(people),
                    segs: segTimes.map(t => ({ start_at: t, team })), src, dev, first: tl.first, last: tl.last });
        savePending(list);
        const pp = planParts(plan), jp = jstParts(s1);
        logEvent([jstNow(), '①時間を選択', pp.name, pp.room, people, jp.date, jp.time, '平日', '', '', holdId,
                  '', src, daysAhead(s1), dev], { '最初の流入': tl.first, '最後の流入': tl.last });
        send(200, { ok: true, hold_id: holdId, minutes: HOLD_MINUTES });
        return;
      }

      // ---- 決済ページを作る ----
      const name = (q.get('name') || '').trim().slice(0, 60);
      const lastName = (q.get('last_name') || '').trim().slice(0, 30);
      const firstName = (q.get('first_name') || '').trim().slice(0, 30);
      const telRaw = (q.get('tel') || '').trim().slice(0, 30);
      const email = (q.get('email') || '').trim().slice(0, 100);
      const note = (q.get('note') || '').trim().slice(0, 500);
      const addr = (q.get('addr') || '').trim().slice(0, 120);
      const zip = (q.get('zip') || '').trim().slice(0, 12);
      if (!name || !telRaw) { send(400, { ok: false, message: 'お名前と電話番号は必須です' }); return; }
      if (q.get('terms') !== '1') { send(400, { ok: false, message: 'ご利用規約・キャンセルポリシーへの同意が必要です' }); return; }
      const telN = normalizeTel(telRaw);
      if (!telN) { send(400, { ok: false, message: '電話番号が正しくありません（例：09012345678）' }); return; }
      const myHoldId = q.get('hold');
      if (heldByOthers(myHoldId)) { send(200, { ok: false, message: 'この時間は現在ほかのお客様がお手続き中です。別の時間をお選びください。' }); return; }
      (async () => {
        const cat = await findKissa270();
        const pay = cat[room] && cat[room].vars[people];
        if (!pay) { send(200, { ok: false, message: 'お支払い用の商品がSquareに見つかりませんでした（' + KISSA270_LABEL + '・' + people + '名）。' }); return; }
        const locId = await getLocationId();
        // 2枠とも、Square側でまだ空いているか確認する（何回か聞いて、一度でも見つかれば空き）
        for (const t of segTimes) {
          const t0 = new Date(t).getTime();
          let avail = { ok: false, data: {} }, stillFree = false;
          for (let i = 0; i < 3 && !stillFree; i++) {
            avail = await searchAvailability(new Date(t0 - 3600000).toISOString(), new Date(t0 + 3600000).toISOString(), locId, variation120, [team]);
            stillFree = (avail.data.availabilities || []).some(a => new Date(a.start_at).getTime() === t0
              && (a.appointment_segments || []).some(sg => sg.team_member_id === team));
          }
          if (avail.ok && !stillFree) { send(200, { ok: false, message: 'この時間はちょうど埋まってしまいました。別の時間をお選びください。' }); return; }
        }
        // ご本人が前に開いた決済ページの後始末（支払い済みなら新しく作らない）
        const oldMine = myHoldId ? loadPending().find(h => h.id === myHoldId && h.order_id) : null;
        if (oldMine) {
          const rr = await retireOldLink(oldMine);
          if (rr === 'paid') {
            const l3 = loadPending(); const c3 = l3.find(x => x.id === oldMine.id);
            if (c3) { delete c3.superseded; savePending(l3); }
            send(200, { ok: false, message: 'このご予約は、すでにお支払いが完了しています。確認のメールをご確認ください。' }); return;
          }
          if (rr === 'failed') {
            const l4 = loadPending(); const c4 = l4.find(x => x.id === oldMine.id);
            if (c4) { c4.id = oldMine.id + 'x'; c4.superseded = true; savePending(l4); }
            notifyRetireFailure(oldMine, '予約し直しのため');
          }
        }
        const when = new Date(new Date(s1).getTime() + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
        const prefill = {};
        if (email && /.+@.+\..+/.test(email)) prefill.buyer_email = email;
        if (/^\+\d{10,15}$/.test(telN.e164)) prefill.buyer_phone_number = telN.e164;
        if (lastName || firstName) {
          prefill.buyer_address = { country: 'JP' };
          if (lastName) prefill.buyer_address.first_name = lastName;
          if (firstName) prefill.buyer_address.last_name = firstName;
        }
        const label = cat[room].name;
        const linkBody = {
          idempotency_key: 'pl270-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
          order: { location_id: locId, line_items: [{ quantity: '1', catalog_object_id: pay.id,
            note: (name ? name + '様 ' : '') + when.slice(5) + ' ' + people + '名（2枠）' }] },
          checkout_options: { redirect_url: 'https://nogikusauna.com/booking.html?paid=1', ask_for_shipping_address: false },
          pre_populated_data: Object.keys(prefill).length ? prefill : undefined,
          payment_note: name + '様 ' + label + ' ' + people + '名 ' + when + '(JST)〜4時間半'
        };
        let pr = await sq('POST', '/v2/online-checkout/payment-links', linkBody);
        let link = pr.data.payment_link || {};
        if (!link.url && linkBody.pre_populated_data) {
          delete linkBody.pre_populated_data;
          linkBody.idempotency_key = 'pl270b-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
          pr = await sq('POST', '/v2/online-checkout/payment-links', linkBody);
          link = pr.data.payment_link || {};
        }
        if (!link.url) { send(200, { ok: false, message: 'お支払いページの作成に失敗しました。時間をおいてお試しください。', errors: pr.data.errors || null }); return; }
        const prevHold = loadPending().find(h => h.id === myHoldId) || oldMine;
        const tl2 = touchLabels(q);
        const src2 = (prevHold && prevHold.src) || sourceLabel(q.get('ref') || '', q.get('utm'));
        const dev2 = (prevHold && prevHold.dev) || deviceLabel(req.headers['user-agent']);
        const first2 = (prevHold && prevHold.first) || tl2.first, last2 = (prevHold && prevHold.last) || tl2.last;
        const holdId = validHoldId(myHoldId) ? myHoldId : newHoldId();
        const plist = loadPending().filter(h => h.id !== myHoldId);
        plist.push({
          id: holdId, created_at: (prevHold && !oldMine) ? prevHold.created_at : Date.now(),
          order_id: link.order_id, link_id: link.id,
          plan, people, start_at: s1, team, variation: pay.id,
          segs: segTimes.map(t => ({ start_at: t, team, variation: variation120 })),
          label, name, lastName, firstName, tel: telN.display, telE164: telN.e164, email, addr, zip, note,
          terms_agreed_at: jstNow(), src: src2, dev: dev2, first: first2, last: last2
        });
        savePending(plist);
        const pp2 = planParts(plan), jp2 = jstParts(s1);
        logEvent([jstNow(), '②決済ページへ', pp2.name, pp2.room, people, jp2.date, jp2.time, '平日',
                  prefOnly(addr), '', holdId, '', src2, daysAhead(s1), dev2], { '市区町村': cityOnly(addr), '最初の流入': first2, '最後の流入': last2 });
        send(200, { ok: true, hold_id: holdId, url: link.url });
      })().catch(e => send(500, { ok: false, message: 'エラーが起きました。時間をおいてお試しください。' }));
    };
    if (req.method === 'POST') {
      let raw = '';
      req.on('data', c => { raw += c; if (raw.length > 20000) req.destroy(); });
      req.on('end', () => handle270(new URLSearchParams(raw)));
    } else {
      handle270(new URLSearchParams(req.url.split('?')[1] || ''));
    }
    return;
  }

  // ---- パウダールームの案内に出す内容（出してよいか・名前・値段） ----
  if (url === '/powder' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const q = new URLSearchParams(req.url.split('?')[1] || '');
    const test = !POWDER_PUBLIC && powderKeyOk(q);
    if (!isConfigured() || (!POWDER_PUBLIC && !test)) { res.end(JSON.stringify({ ok: true, show: false })); return; }
    findPowder().then(p => {
      const opt = k => p[k] && p[k].price != null ? { name: p[k].name, price: p[k].price } : null;
      res.end(JSON.stringify({ ok: true, show: !!(p.room || p.set), test, max_people: POWDER_MAX_PEOPLE, room: opt('room'), set: opt('set') }));
    }).catch(() => res.end(JSON.stringify({ ok: true, show: false })));
    return;
  }

  if (url === '/book' && (req.method === 'GET' || req.method === 'POST')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (!isConfigured()) { res.statusCode = 400; res.end(JSON.stringify({ ok: false, message: 'not configured' })); return; }
    const runBook = (q) => {
    const plan = q.get('plan');
      const people = parseInt(q.get('people') || '0', 10);
      const startAt = q.get('start_at');
      const team = q.get('team');
      const name = (q.get('name') || '').trim().slice(0, 60);
      const lastName = (q.get('last_name') || '').trim().slice(0, 30);
      const firstName = (q.get('first_name') || '').trim().slice(0, 30);
      const telRaw = (q.get('tel') || '').trim().slice(0, 30);
      const email = (q.get('email') || '').trim().slice(0, 100);
      const note = (q.get('note') || '').trim().slice(0, 500);
      const addr = (q.get('addr') || '').trim().slice(0, 120);
      const zip = (q.get('zip') || '').trim().slice(0, 12);
      const termsAgreed = q.get('terms') === '1';
      if (!plan || !people || !startAt || !team || !name || !telRaw) {
        res.statusCode = 400; res.end(JSON.stringify({ ok: false, message: 'お名前と電話番号は必須です' })); return;
      }
      if (!termsAgreed) {
        res.statusCode = 400; res.end(JSON.stringify({ ok: false, message: 'ご利用規約・キャンセルポリシーへの同意が必要です' })); return;
      }
      // ★2026-10-10追加：電話番号が正しくないと、Squareにお客様情報が作れず「支払ったのに予約が入らない」になるため、
      //   お支払いの前に断る（例：最初の0を抜いた「90…」はトルコの番号扱いになっていた）
      const telN = normalizeTel(telRaw);
      if (!telN) {
        res.statusCode = 400; res.end(JSON.stringify({ ok: false, message: '電話番号が正しくありません。国を選んで、番号を正しく入力してください（例：日本 09012345678）' })); return;
      }
      const tel = telN.display;
      const variation = pickVariation(plan, people, startAt);
      if (!variation) { res.statusCode = 400; res.end(JSON.stringify({ ok: false, message: 'プランを認識できませんでした' })); return; }
      const nenTest = !isNenmatsu(startAt) && isNenmatsuTestDay(jstDateStr(startAt), q);   // 試運転の日（¥10）
      const nen = isNenmatsu(startAt) || nenTest;
      if (nen && !nenmatsuAllowed(q)) { res.statusCode = 403; res.end(JSON.stringify({ ok: false, message: NENMATSU_CLOSED_MSG })); return; }
      // パウダールーム（追加オプション）：120分プラン・1〜2名だけ。人数分で固定
      const powderKind = q.get('powder') || '';
      // 試運転（合言葉付き・公開前）の120分のご予約は、追加しない場合も含めて、120分の行を¥10にする（誤って本当の料金を払わないように）
      //   ※年末年始の日は¥10にしない（年末年始の料金が正しく出るかを確かめるため）
      const powderTest = !POWDER_PUBLIC && powderKeyOk(q) && !!POWDER_PLANS[plan] && !nen;
      if (powderKind) {
        if (powderKind !== 'room' && powderKind !== 'set') { res.statusCode = 400; res.end(JSON.stringify({ ok: false, message: 'オプションが正しくありません' })); return; }
        if (!POWDER_PUBLIC && !powderKeyOk(q)) { res.statusCode = 403; res.end(JSON.stringify({ ok: false, message: 'このオプションは、まだお申し込みいただけません。' })); return; }
        if (!POWDER_PLANS[plan] || people < 1 || people > POWDER_MAX_PEOPLE) {
          res.statusCode = 400; res.end(JSON.stringify({ ok: false, message: 'パウダールームは、120分プラン・1〜2名様のご予約でお申し込みいただけます' })); return;
        }
      }
  
      // 自分の仮押さえ（入力画面で確保したもの）は引き継ぐ。他人のものなら断る
      const myHoldId = q.get('hold');
      const nowMs = Date.now();
      const others = loadPending().some(h => !h.done && !h.superseded && h.id !== myHoldId
        && holdCovers(h, startAt, team)
        && (nowMs - h.created_at) / 60000 < HOLD_MINUTES);
      if (others) {
        res.end(JSON.stringify({ ok: false, message: 'この枠は現在ほかのお客様がお手続き中です。少し時間をおくか、別の時間をお選びください。' }));
        return;
      }
  
      (async () => {
        const locId = await getLocationId();
        // 年末年始：お支払い・予約は年末年始のサービスで（見つからなければ受け付けない）
        let nenVar = null;
        if (nen) {
          nenVar = await nenmatsuVariation(plan, people);
          if (!nenVar) { res.end(JSON.stringify({ ok: false, message: '年末年始のご予約は、ただいま準備中です。お手数ですが、お電話（080-3224-3372）でお問い合わせください。' })); return; }
        }
        const payVariation = nenVar ? nenVar.id : variation;
        const planLabel = nenVar ? nenVar.name : MENU[plan].label;
  
        // Square側でまだ空いているか、念のため直前に確認（前後1時間の幅で照合）
        const t0 = new Date(startAt).getTime();
        // Squareの返事はぶれるため、複数回たずねて一度でも見つかれば「空き」とみなす
        //  （本当に埋まっていれば何回聞いても出てこないので、二重予約にはならない）
        const CHECK_TRIES = 3;
        let avail = { ok: false, data: {} };
        let stillFree = false;
        for (let i = 0; i < CHECK_TRIES && !stillFree; i++) {
          avail = await searchAvailability(
            new Date(t0 - 3600000).toISOString(),
            new Date(t0 + 3600000).toISOString(),
            locId, variation, team ? [team] : []);
          stillFree = (avail.data.availabilities || []).some(a =>
            new Date(a.start_at).getTime() === t0 &&
            (a.appointment_segments || []).some(sg => sg.team_member_id === team));
        }
        // 確認できない場合（APIエラー等）は通す。決済後に作成できなければ /failures に記録される
        if (avail.ok && !stillFree) {
          res.end(JSON.stringify({
            ok: false,
            message: 'この枠はちょうど埋まってしまいました。別の時間をお選びください。',
            debug: {
              asked: startAt, team,
              found: (avail.data.availabilities || []).map(a => ({
                start_at: a.start_at, teams: (a.appointment_segments || []).map(x => x.team_member_id)
              }))
            }
          }));
          return;
        }
  
        // ご本人が前に開いた決済ページがあれば、新しく作る前に後始末する（2026-10-31追加）
        //   支払い済みなら新しいページは作らない（二重払いを防ぐ）
        let retireResult = 'none';
        const oldMine = myHoldId ? loadPending().find(h => h.id === myHoldId && h.order_id) : null;
        if (oldMine) {
          retireResult = await retireOldLink(oldMine);
          if (retireResult === 'paid') {
            const l3 = loadPending(); const c3 = l3.find(x => x.id === oldMine.id);
            if (c3) { delete c3.superseded; savePending(l3); }
            res.end(JSON.stringify({ ok: false, message: 'このご予約は、すでにお支払いが完了しています。確認のメールをご確認ください。ご不明な点はお電話（080-3224-3372）でお問い合わせください。' }));
            return;
          }
          if (retireResult === 'failed') {
            // 消せなかった古いページは「使わない記録」として別の番号で残し、支払われないか見張り続ける
            const l4 = loadPending(); const c4 = l4.find(x => x.id === oldMine.id);
            if (c4) { c4.id = oldMine.id + 'x'; c4.superseded = true; savePending(l4); }
            notifyRetireFailure(oldMine, '予約し直しのため');
          }
        }

        // 決済ページを作る（※Squareへの予約登録は、決済が終わってから）
        const jst = new Date(new Date(startAt).getTime() + 9 * 3600000);
        const when = jst.toISOString().slice(0, 16).replace('T', ' ');
        const telE164 = telN.e164;   // Squareへは世界共通の書き方で渡す
        const prefill = {};
        if (email && /.+@.+\..+/.test(email)) prefill.buyer_email = email;
        if (/^\+\d{10,15}$/.test(telE164)) prefill.buyer_phone_number = telE164;
        // 決済ページの「姓」「名」も先に埋めておく
        // Squareの決済ページは左が「姓」、右が「名」なので、first/last を入れ替えて渡す
        if (lastName || firstName) {
          prefill.buyer_address = { country: 'JP' };
          if (lastName) prefill.buyer_address.first_name = lastName;
          if (firstName) prefill.buyer_address.last_name = firstName;
        }
  
        const lineItems = [{
          quantity: '1',
          catalog_object_id: payVariation,
          // 取引一覧でお客様名がすぐ分かるようにする（返金時に探しやすくするため）
          note: (name ? name + '様 ' : '') + when.slice(5) + ' ' + people + '名'
        }];
        let powder = null;
        if (powderKind) {
          const pw = (await findPowder().catch(() => ({})))[powderKind];
          if (!pw) { res.end(JSON.stringify({ ok: false, message: 'パウダールームの商品がSquareに見つかりませんでした。時間をおいてお試しください。' })); return; }
          powder = { kind: powderKind, name: pw.name, id: pw.id };
          lineItems.push({ quantity: String(people), catalog_object_id: pw.id });
        }
        if (nenTest) {
          // 年末年始の試運転の日：決済は¥10（Squareのカレンダーには本物の年末年始のサービスで予約を入れる）
          lineItems[0] = { name: '【テスト】' + nenVar.name + ' ' + people + '名（本来¥' + Number(nenVar.price).toLocaleString('ja-JP') + '）',
                           quantity: '1', base_price_money: { amount: 10, currency: 'JPY' }, note: lineItems[0].note };
        }
        if (powderTest) {
          // 試運転：120分の行は、Squareのサービスを変えずに、その場だけの「【テスト】120分貸切 ¥10」にする
          lineItems[0] = { name: '【テスト】120分貸切', quantity: '1', base_price_money: { amount: 10, currency: 'JPY' }, note: lineItems[0].note };
        }
        const linkBody = {
          idempotency_key: 'pl-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
          order: {
            location_id: locId,
            line_items: lineItems
          },
          checkout_options: {
            redirect_url: 'https://nogikusauna.com/booking.html?paid=1',
            ask_for_shipping_address: false
          },
          pre_populated_data: Object.keys(prefill).length ? prefill : undefined,
          payment_note: name + '様 ' + planLabel + ' ' + people + '名 ' + when + '(JST)' + (powder ? ' ＋' + powder.name + '×' + people : '')
        };
        const pr = await sq('POST', '/v2/online-checkout/payment-links', linkBody);
        let link = pr.data.payment_link || {};
        if (!link.url && Object.keys(prefill).length) {
          delete linkBody.pre_populated_data;
          linkBody.idempotency_key = 'pl2-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
          const retry = await sq('POST', '/v2/online-checkout/payment-links', linkBody);
          link = retry.data.payment_link || {};
        }
        if (!link.url) {
          res.end(JSON.stringify({ ok: false, message: 'お支払いページの作成に失敗しました。時間をおいてお試しください。', errors: pr.data.errors || null }));
          return;
        }
  
        // 仮押さえを「決済待ち」に更新（入力画面で確保した時間から数える）
        const plist = loadPending().filter(h => h.id !== myHoldId);
        const prevHold = loadPending().find(h => h.id === myHoldId) || oldMine;
        const src2 = (prevHold && prevHold.src) || sourceLabel(q.get('ref') || '', q.get('utm'));
        const dev2 = (prevHold && prevHold.dev) || deviceLabel(req.headers['user-agent']);
        const tl2 = touchLabels(q);
        const first2 = (prevHold && prevHold.first) || tl2.first, last2 = (prevHold && prevHold.last) || tl2.last;
        const holdId = validHoldId(myHoldId) ? myHoldId : newHoldId();
        plist.push({
          // 予約し直し（前の決済ページがあった）なら、新しい決済ページのために10分を数え直す
          id: holdId, created_at: (prevHold && !oldMine) ? prevHold.created_at : Date.now(),
          order_id: link.order_id, link_id: link.id,
          plan, people, start_at: startAt, team, variation: payVariation,
          baseVariation: nenVar ? variation : undefined, nenmatsu: nenVar ? true : undefined, nenTest: nenTest || undefined,
          label: planLabel,
          powder: powder || undefined, powderTest: powderTest || undefined,
          name, lastName, firstName, tel, telE164, email, addr, zip, note,
          terms_agreed_at: jstNow(),
          src: src2, dev: dev2, first: first2, last: last2
        });
        savePending(plist);
  
        // 統計：決済ページへ進んだ
        const pp2 = planParts(plan);
        const jp2 = jstParts(startAt);
        logEvent([jstNow(), '②決済ページへ', pp2.name, pp2.room, people,
                  jp2.date, jp2.time, isHolidayJST(startAt) ? '土日祝' : '平日',
                  prefOnly(addr), '', holdId, '', src2, daysAhead(startAt), dev2], { '市区町村': cityOnly(addr), '最初の流入': first2, '最後の流入': last2 });
  
        res.end(JSON.stringify({ ok: true, hold_id: holdId, url: link.url }));
      })();
    };
    if (req.method === 'POST') {
      let raw = '';
      req.on('data', c => { raw += c; if (raw.length > 20000) { req.destroy(); } });
      req.on('end', () => runBook(new URLSearchParams(raw)));
    } else {
      runBook(new URLSearchParams((req.url.split('?')[1] || '')));
    }
    return;
  }

  // ---- 要対応リスト（決済済みなのに予約が作れなかったケース） ----
  if (url === '/failures' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(loadFailures(), null, 2));
    return;
  }

  // ---- 決済完了の即時チェック（決済ページから戻ってきた直後に呼ばれる） ----
  if (url === '/paid-check' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    (async () => { try { await sweepPending(); } catch (e) {} res.end(JSON.stringify({ ok: true })); })();
    return;
  }

  // ---- 予約のキャンセル（テスト予約の削除用・一時的） ----
  if (url === '/cancel-booking' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (!isConfigured()) { res.statusCode = 400; res.end(JSON.stringify({ ok: false })); return; }
    const q = new URLSearchParams((req.url.split('?')[1] || ''));
    const id = q.get('id');
    if (!id) { res.statusCode = 400; res.end(JSON.stringify({ ok: false, message: 'id required' })); return; }
    (async () => {
      const br = await sq('GET', '/v2/bookings/' + id);
      const bk = br.data.booking;
      if (!bk) { res.end(JSON.stringify({ ok: false, message: '予約が見つかりません', errors: br.data.errors || null })); return; }
      const cr = await sq('POST', '/v2/bookings/' + id + '/cancel', { booking_version: bk.version });
      res.end(JSON.stringify({ ok: cr.ok, status: cr.status, booking_status: cr.data.booking && cr.data.booking.status, errors: cr.data.errors || null }));
    })();
    return;
  }

  // ---- 料金の確認（プラン・人数・日時 → 金額とメニュー） ----
  if (url === '/quote' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (!isConfigured()) { res.statusCode = 400; res.end(JSON.stringify({ error: 'not configured' })); return; }
    const q = new URLSearchParams((req.url.split('?')[1] || ''));
    const plan = q.get('plan');
    const people = parseInt(q.get('people') || '0', 10);
    const startAt = q.get('start_at');
    if (!plan || !people || !startAt) { res.statusCode = 400; res.end(JSON.stringify({ error: 'plan, people, start_at required' })); return; }
    const variation = pickVariation(plan, people, startAt);
    if (!variation) { res.statusCode = 400; res.end(JSON.stringify({ error: 'unknown plan/people' })); return; }
    (async () => {
      const r = await sq('GET', '/v2/catalog/object/' + variation);
      const v = r.data.object && r.data.object.item_variation_data;
      res.end(JSON.stringify({
        status: r.status,
        plan, people, start_at: startAt,
        holiday: isHolidayJST(startAt),
        variation_id: variation,
        name: v && v.name,
        price: v && v.price_money,
        errors: r.data.errors || null
      }, null, 2));
    })();
    return;
  }

  // ---- 決済ページ作成（Square Payment Link） ----
  if (url === '/paylink' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (!isConfigured()) { res.statusCode = 400; res.end(JSON.stringify({ error: 'not configured' })); return; }
    const q = new URLSearchParams((req.url.split('?')[1] || ''));
    const plan = q.get('plan');
    const people = parseInt(q.get('people') || '0', 10);
    const startAt = q.get('start_at');
    if (!plan || !people || !startAt) { res.statusCode = 400; res.end(JSON.stringify({ error: 'plan, people, start_at required' })); return; }
    const variation = pickVariation(plan, people, startAt);
    if (!variation) { res.statusCode = 400; res.end(JSON.stringify({ error: 'unknown plan/people' })); return; }
    (async () => {
      const locId = await getLocationId();
      const jst = new Date(new Date(startAt).getTime() + 9 * 3600000);
      const when = jst.toISOString().slice(0, 16).replace('T', ' ');
      const body = {
        idempotency_key: 'nogiku-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        order: {
          location_id: locId,
          line_items: [{ quantity: '1', catalog_object_id: variation }]
        },
        checkout_options: { redirect_url: 'https://nogikusauna.com/booking.html?paid=1' },
        payment_note: MENU[plan].label + ' ' + people + '名 ' + when + '(JST)'
      };
      const r = await sq('POST', '/v2/online-checkout/payment-links', body);
      const link = r.data.payment_link || {};
      res.end(JSON.stringify({
        status: r.status,
        url: link.url || null,
        order_id: link.order_id || null,
        errors: r.data.errors || null
      }, null, 2));
    })();
    return;
  }

  // ---- 空き状況（テスト用） ----
  if (url === '/availability' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (!isConfigured()) { res.statusCode = 400; res.end(JSON.stringify({ error: 'not configured' })); return; }
    const q = new URLSearchParams((req.url.split('?')[1] || ''));
    const variation = q.get('variation');
    const days = Math.min(parseInt(q.get('days') || '7', 10) || 7, 31);
    if (!variation) { res.statusCode = 400; res.end(JSON.stringify({ error: 'variation required' })); return; }
    (async () => {
      const now = new Date();
      const startAt = new Date(now.getTime() + 60 * 1000).toISOString();
      const endAt = new Date(now.getTime() + days * 86400000).toISOString();
      const locId = await getLocationId();
      const body = { query: { filter: {
        start_at_range: { start_at: startAt, end_at: endAt },
        location_id: locId,
        segment_filters: [{ service_variation_id: variation }]
      } } };
      const r = await sq('POST', '/v2/bookings/availability/search', body);
      const slots = (r.data.availabilities || []).map(a => ({
        start_at: a.start_at,
        team: (a.appointment_segments || []).map(s => s.team_member_id)
      }));
      res.end(JSON.stringify({ status: r.status, count: slots.length, errors: r.data.errors || null, slots: slots.slice(0, 300) }, null, 2));
    })();
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ message: 'NOGIKU booking server is running.' }));
});

server.listen(PORT, process.env.HOST || '127.0.0.1', () => console.log('NOGIKU booking server listening on port ' + PORT));
