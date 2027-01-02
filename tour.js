// 店回り：回る店を選んで、出発時刻から閉店に間に合う、いちばん効率のいい回り方を出す
// 店のデータ：data/stores.json（ブックオフは「仕入れマップ」〈MITライセンス、合同会社にしき〉のデータ、古本市場・ふるいちは公式の店舗一覧から）
(function () {
  "use strict";
  const LS = "sc_tour";
  // 家の場所。「家の場所を決める」で押した所をこの端末の中だけ（sc_home）に残す。決めるまでは天神橋筋六丁目の駅
  const EKI = { name: "家（まだ天六の駅）", lat: 34.7107, lng: 135.5115 };
  let HOME0 = EKI;
  try { const m = JSON.parse(localStorage.getItem("sc_home") || "null"); if (m && m.lat && m.lng) HOME0 = { name: "家", lat: m.lat, lng: m.lng }; } catch (e) {}
  const setMyHome = (lat, lng) => {
    HOME0 = { name: "家", lat, lng };
    let ok = true; try { localStorage.setItem("sc_home", JSON.stringify({ lat, lng })); } catch (e) { ok = false; }
    S.home = HOME0; pickMine = false; save(); render();
    toast(ok ? "ここを家にしました。次からもずっとここです" : "家の場所をこの端末に残せませんでした");
  };
  let pickMine = false;
  const AREAS = {
    "北摂": ["豊中市", "吹田市", "茨木市", "高槻市", "箕面市", "池田市", "摂津市", "豊能郡", "三島郡"],
    "北河内": ["枚方市", "寝屋川市", "守口市", "門真市", "大東市", "四條畷市", "交野市"],
    "中河内": ["東大阪市", "八尾市", "柏原市"],
    "南河内": ["松原市", "羽曳野市", "藤井寺市", "富田林市", "河内長野市", "大阪狭山市", "南河内郡"],
    "泉州": ["堺市", "高石市", "泉大津市", "和泉市", "岸和田市", "貝塚市", "泉佐野市", "泉南市", "阪南市", "泉北郡", "泉南郡"],
  };
  const WD = ["日", "月", "火", "水", "木", "金", "土"];
  let ST = null, loading = null, map = null, layer = null, mapEl = null;
  let S = { home: HOME0, mode: "area", pref: "大阪府", cities: [], area: "", center: null, radius: 5, picked: [], off: [], dep: "10:00", stay: 60, speed: 20, back: true, groups: 1, g: 0, my: [], day: null, never: [], date: "", star: [], unstar: [], hand: [], ord: [], ordKey: "", chain: "", fill: true, maxn: 7, arrMode: true };
  try { Object.assign(S, JSON.parse(localStorage.getItem(LS) || "{}")); } catch (e) {}
  if (!S.stay60) { S.stay = 60; S.stay60 = true; } // 1店60分を標準にした（2026-11-13）
  if (!(S.maxn >= 0) || !S.max7) { S.maxn = 7; S.max7 = true; } // 1日に回るのは最大7店を標準にした（2027-01-02）。0は上限なし
  if (/^家/.test((S.home || {}).name || "")) S.home = HOME0;
  S.pickHome = false; S.pickCenter = false; // 「地図で選ぶ」の待ち状態は、開き直したら持ち越さない
  ["never", "star", "unstar", "picked", "off", "my", "cities", "hand", "ord"].forEach((k) => { if (!Array.isArray(S[k])) S[k] = []; });
  // 星：大阪・京都・奈良・兵庫の店は最初から星つき（外したものは unstar に入る）
  const STAR_PREFS = ["大阪府", "京都府", "奈良県", "兵庫県"];
  // 兵庫は姫路の手前（高砂・加古川）まで。姫路市とそれより西は最初は星なし
  const starDefault = (s) => STAR_PREFS.includes(s.pref) && !(s.pref === "兵庫県" && s.lng < 134.76);
  const starred = (s) => S.unstar.includes(s.id) ? false : starDefault(s) || S.star.includes(s.id);
  const toggleStar = (s) => {
    if (starred(s)) { S.star = S.star.filter((x) => x !== s.id); if (starDefault(s)) S.unstar.push(s.id); }
    else { S.unstar = S.unstar.filter((x) => x !== s.id); if (!starDefault(s)) S.star.push(s.id); }
  };
  // ---------- セール・お知らせ（data/news.json。毎週の更新で新しくする） ----------
  let NEWS = null;
  const ymd = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const today = () => ymd(new Date());
  const saleOn = (sale, dstr) => { const d = new Date(dstr + "T00:00:00"); return sale.monthly ? sale.monthly.includes(d.getDate()) : (sale.dates || []).includes(dstr); };
  const salesOf = (s) => NEWS && NEWS.stores && NEWS.stores[s.id] ? NEWS.stores[s.id].map((k) => NEWS.sales.find((x) => x.k === k)).filter(Boolean) : [];
  // これから2週間のセールの日（店ごと）
  function upcoming(days) {
    const out = [];
    if (!NEWS) return out;
    const d0 = new Date(); d0.setHours(0, 0, 0, 0);
    for (let i = 0; i < days; i++) {
      const d = new Date(d0.getTime() + i * 86400000), ds = ymd(d);
      NEWS.sales.forEach((sale) => {
        if (!saleOn(sale, ds)) return;
        const st = all().filter((x) => (NEWS.stores[x.id] || []).includes(sale.k) && starred(x));
        if (st.length) out.push({ ds, d, sale, st });
      });
    }
    return out;
  }
  // ---------- 道路での移動時間（OSRM・無料。電波がないときや使えないときは目安） ----------
  const DUR = new Map(); let durKey = "", durState = "";
  const pid = (p) => p.id || (p.lat.toFixed(4) + "," + p.lng.toFixed(4));
  async function fetchDur(pts) {
    const key = pts.map(pid).join(",") + "|" + S.home.lat + "," + S.home.lng;
    if (key === durKey) return;
    durKey = key; durState = "取得中";
    try {
      const url = "https://router.project-osrm.org/table/v1/driving/" + pts.map((p) => p.lng.toFixed(5) + "," + p.lat.toFixed(5)).join(";") + "?annotations=duration,distance";
      const r = await fetch(url);
      const j = await r.json();
      if (j.code !== "Ok") throw new Error(j.code);
      pts.forEach((a, i) => pts.forEach((b, k) => { if (i !== k) DUR.set(pid(a) + ">" + pid(b), { m: j.durations[i][k] / 60, km: j.distances[i][k] / 1000 }); }));
      durState = "道路";
    } catch (e) { durState = "目安"; }
    if (key === durKey) render();
  }
  const save = () => { try { localStorage.setItem(LS, JSON.stringify(S)); } catch (e) {} };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const toast = (t) => {
    let d = document.getElementById("trToast");
    if (!d) { d = document.createElement("div"); d.id = "trToast"; d.style.cssText = "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#333;color:#fff;padding:8px 14px;border-radius:8px;font-size:13px;z-index:9999;max-width:90%"; document.body.appendChild(d); }
    d.textContent = t; d.hidden = false; clearTimeout(d._t); d._t = setTimeout(() => { d.hidden = true; }, 3500);
  };

  async function load() {
    if (ST) return ST;
    if (!loading) loading = Promise.all([
      fetch("data/stores.json").then((r) => r.json()),
      fetch("data/news.json").then((r) => r.json()).catch(() => null),
    ]).then(([d, n]) => { ST = d.stores; NEWS = n; return ST; });
    return loading;
  }
  const every = () => (ST || []).concat((S.my || []).map((m) => Object.assign({ brand: "自分で足した店", chain: "my" }, m)));
  // 「もう行かない」にした店は、一覧にも地図にも出さない
  const all = () => { const nv = new Set(S.never); return every().filter((s) => !nv.has(s.id)); };

  // 「ブックオフだけ」「古市だけ」で回るとき。候補・穴埋め・地図のピンに効く
  const inChain = (s) => !S.chain || s.chain === S.chain;

  // ---------- 距離と時間 ----------
  const km = (a, b) => {
    const R = 6371, r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r;
    const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  };
  const ROAD = 1.3;   // まっすぐの距離 → 道のりの目安
  const road = (a, b) => DUR.get(pid(a) + ">" + pid(b));
  const mins = (a, b) => { const r = road(a, b); return r ? r.m : (km(a, b) * ROAD / Math.max(5, S.speed)) * 60; };
  const dkm = (a, b) => { const r = road(a, b); return r ? r.km : km(a, b) * ROAD; };
  const toMin = (t) => { const m = String(t || "").match(/(\d{1,2}):(\d{2})/); return m ? +m[1] * 60 + +m[2] : null; };
  const hhmm = (m) => { m = Math.round(m); return Math.floor(m / 60) + ":" + String(m % 60).padStart(2, "0"); };
  function hoursOf(s, day) {
    const h = s.hrs ? s.hrs[WD[day]] : s.hours;
    const m = String(h || "").normalize("NFKC").match(/(\d{1,2}:\d{2})\s*[~〜～-]\s*(\d{1,2}:\d{2})/);
    if (!m) return null;
    let o = toMin(m[1]), c = toMin(m[2]);
    if (c <= o) c += 24 * 60;
    return { o, c, t: m[1] + "〜" + m[2] };
  }

  // ---------- 回る候補 ----------
  let filled = new Set();
  function candidates() {
    const st = all().filter(inChain);
    let c = [];
    if (S.mode === "area") {
      const cs = new Set(S.cities.concat(S.area && AREAS[S.area] ? AREAS[S.area] : []));
      c = st.filter((s) => s.pref === S.pref && (cs.size === 0 || [...cs].some((x) => (s.city || "").startsWith(x) || (s.address || "").includes(x))));
    } else if (S.mode === "radius") {
      const ctr = S.center || S.home;
      c = st.filter((s) => km(ctr, s) <= S.radius);
    } else {
      const p = new Set(S.picked);
      c = st.filter((s) => p.has(s.id));
    }
    const off = new Set(S.off);
    const base = c.filter((s) => !notOpen(s)), left = base.filter((s) => !off.has(s.id));
    // 「今日は外す」で店が足りなくなったら、外した分だけ、選んだ範囲に近い星の店で埋める
    filled = new Set();
    const need = Math.min(S.maxn > 0 ? S.maxn : 99, base.length) - left.length;
    if (S.fill && need > 0) {
      const has = new Set(base.map((s) => s.id));
      st.filter((s) => !has.has(s.id) && !off.has(s.id) && starred(s) && !notOpen(s))
        .map((s) => ({ s, d: Math.min(...base.map((b) => km(b, s))) })).filter((x) => x.d < 15)
        .sort((a, b) => a.d - b.d).slice(0, need).forEach((x) => { left.push(x.s); filled.add(x.s.id); });
    }
    return left;
  }

  // まだ開店していない店（「2027年2月中旬グランドオープン」「12月10日オープン予定」など）は外す
  function notOpen(s) {
    const m = String(s.note || "").match(/(\d{4})年(\d{1,2})月(?:(\d{1,2})日)?/);
    if (!m) return false;
    const d = new Date(+m[1], +m[2] - 1, m[3] ? +m[3] : 28);
    return d > new Date();
  }
  // 近い店どうしでいくつかに分ける（k-means）。名前は家から見た方角
  function split(list, k) {
    if (k <= 1 || list.length <= k) return [list];
    const sorted = list.slice().sort((a, b) => a.lat - b.lat);
    let ctr = Array.from({ length: k }, (_, i) => Object.assign({}, sorted[Math.floor((i + 0.5) * sorted.length / k)]));
    let asg = [];
    for (let it = 0; it < 30; it++) {
      asg = list.map((s) => { let bi = 0, bd = 1e9; ctr.forEach((c, i) => { const d = km(s, c); if (d < bd) { bd = d; bi = i; } }); return bi; });
      ctr = ctr.map((c, i) => { const m = list.filter((_, j) => asg[j] === i); return m.length ? { lat: m.reduce((a, s) => a + s.lat, 0) / m.length, lng: m.reduce((a, s) => a + s.lng, 0) / m.length } : c; });
    }
    const gs = ctr.map((c, i) => ({ c, l: list.filter((_, j) => asg[j] === i) })).filter((g) => g.l.length);
    gs.forEach((g) => { g.name = dirName(g.c, gs); });
    return gs;
  }
  function dirName(c, gs) {
    const lat = gs.reduce((a, g) => a + g.c.lat, 0) / gs.length, lng = gs.reduce((a, g) => a + g.c.lng, 0) / gs.length;
    const dy = c.lat - lat, dx = (c.lng - lng) * Math.cos(lat * Math.PI / 180);
    if (Math.abs(dy) < 0.003 && Math.abs(dx) < 0.003) return "まん中";
    const a = Math.atan2(dy, dx) * 180 / Math.PI;
    return a >= 67.5 && a < 112.5 ? "北側" : a >= 22.5 && a < 67.5 ? "北東側" : a >= -22.5 && a < 22.5 ? "東側" : a >= -67.5 && a < -22.5 ? "南東側" : a >= -112.5 && a < -67.5 ? "南側" : a >= -157.5 && a < -112.5 ? "南西側" : a >= 112.5 && a < 157.5 ? "北西側" : "西側";
  }

  // ---------- 回り方を決める ----------
  // 閉店に間に合う店だけで、なるべく多く回れる順を作る（安く足せる店から順に差し込む → 2-opt で縮める）
  function simulate(order, day) {
    let t = toMin(S.dep) || 600, pos = S.home, rows = [], ok = true;
    const leg = order.length ? mins(S.home, order[0]) : 0;
    if (S.arrMode) t -= leg; // 時刻は「最初の店に着く時刻」。出る時刻はそこから逆算する
    let leave = t;
    for (const s of order) {
      t += mins(pos, s);
      const h = hoursOf(s, day);
      let wait = 0;
      if (h && t < h.o) { wait = h.o - t; t = h.o; }
      if (S.arrMode && !rows.length) { wait = 0; leave = t - leg; } // 開店前に着かないように、出る時刻を遅らせる
      const arr = t;
      const late = !!(h && arr + S.stay > h.c);
      if (late) ok = false;
      rows.push({ s, arr, wait, h, late, km: dkm(pos, s) });
      t += S.stay; pos = s;
    }
    const backMin = S.back ? mins(pos, HOME0) : 0;
    return { ok, rows, leave, leg, end: t + backMin, back: S.back ? dkm(pos, HOME0) : 0 };
  }
  const cost = (order, day) => { const r = simulate(order, day); return r.ok ? r.end + (S.arrMode ? r.leg * 1.02 : 0) : Infinity; };
  function plan(list, day, limitEnd, maxn) {
    let order = [], rest = list.slice();
    const hand = new Set(S.hand); // 地図で自分で押した店は、ほかの店より先に入れる
    const noFit = new Set();
    const lim = limitEnd != null ? limitEnd : 24 * 60 * 2;
    while (rest.length && !(maxn > 0 && order.length >= maxn)) {
      let best = null;
      const hs = rest.filter((x) => hand.has(x.id) && !noFit.has(x.id));
      for (const s of hs.length ? hs : rest) {
        for (let i = 0; i <= order.length; i++) {
          const o = order.slice(0, i).concat([s], order.slice(i));
          const c = cost(o, day);
          if (c < Infinity && c <= lim && (!best || c < best.c)) best = { o, c, s };
        }
      }
      if (!best && hs.length) { hs.forEach((x) => noFit.add(x.id)); continue; }
      if (!best) break;
      order = best.o; rest = rest.filter((x) => x !== best.s);
    }
    // 2-opt
    let improved = true, guard = 0;
    while (improved && guard++ < 50) {
      improved = false;
      for (let i = 0; i < order.length - 1; i++) for (let j = i + 1; j < order.length; j++) {
        const o = order.slice(0, i).concat(order.slice(i, j + 1).reverse(), order.slice(j + 1));
        if (cost(o, day) + 0.01 < cost(order, day)) { order = o; improved = true; }
      }
    }
    return { order, left: list.filter((s) => !order.includes(s)), sim: simulate(order, day) };
  }

  // ---------- 自分で決めた順番 ----------
  // 閉店に間に合わない店があっても止めずに比べる（間に合わない店は大きく不利にする）
  const soft = (order, day) => { const q = simulate(order, day); return q.end + (S.arrMode ? q.leg * 1.02 : 0) + 600 * q.rows.filter((x) => x.late).length; };
  const lates = (order, day) => simulate(order, day).rows.filter((x) => x.late).length;
  // 最初の店を決めて、残りはいちばん効率のいい順にする
  function bestFrom(first, others, day) {
    let o = [first];
    others.forEach((x) => { let b = null; for (let i = 1; i <= o.length; i++) { const t = o.slice(0, i).concat([x], o.slice(i)), c = soft(t, day); if (!b || c < b.c) b = { t, c }; } o = b.t; });
    for (let g = 0, up = true; up && g < 50; g++) {
      up = false;
      for (let i = 1; i < o.length - 1; i++) for (let j = i + 1; j < o.length; j++) { const t = o.slice(0, i).concat(o.slice(i, j + 1).reverse(), o.slice(j + 1)); if (soft(t, day) + 0.01 < soft(o, day)) { o = t; up = true; } }
    }
    return o;
  }
  // 自分で決めた順番を守る。店が減っていたら、空いた分だけ、いちばん遠回りにならない所へ足す
  function planManual(list, day, maxn) {
    const by = new Map(list.map((x) => [x.id, x]));
    let o = S.ord.map((id) => by.get(id)).filter(Boolean);
    let rest = list.filter((x) => !o.includes(x));
    const hs = rest.filter((x) => S.hand.includes(x.id));
    for (const pool of [hs, rest.filter((x) => !hs.includes(x))]) {
      let q = pool.slice();
      while (q.length && !(maxn > 0 && o.length >= maxn)) {
        const n0 = lates(o, day); let b = null;
        for (const x of q) for (let i = 0; i <= o.length; i++) { const t = o.slice(0, i).concat([x], o.slice(i)), c = soft(t, day); if (!b || c < b.c) b = { t, c, x }; }
        if (lates(b.t, day) > n0) break;
        o = b.t; q = q.filter((x) => x !== b.x);
      }
    }
    return { order: o, left: list.filter((x) => !o.includes(x)), sim: simulate(o, day) };
  }

  // ---------- 書き出し ----------
  function csvTS(order, sim) {
    // ツーリングサポーターのMy地点：WKT,名前,説明（カンマ・改行なし、40文字まで）
    const cl = (t) => String(t).replace(/[,\r\n"]/g, " ").slice(0, 40);
    let s = "WKT,名前,説明"; // 改行はLFだけ・最後に空の行を付けない（付くと向こうで読み込めない）
    order.forEach((st, i) => {
      const r = sim.rows[i];
      s += "\nPOINT (" + st.lng + " " + st.lat + ")," + cl(String(i + 1).padStart(2, "0") + " " + st.name) + "," + cl(hhmm(r.arr) + "着 " + (r.h ? "営業" + r.h.t : ""));
    });
    return s;
  }
  // KML（ツーリングサポーターの「地点をインポート」は、ふつうのKMLを読める）
  function kmlTS(order, sim) {
    const cl = (t) => esc(String(t).replace(/[\r\n,]/g, " ").slice(0, 40));
    return '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n<name>店回り</name>\n' + order.map((st, i) => {
      const r = sim.rows[i];
      return "<Placemark><name>" + cl(String(i + 1).padStart(2, "0") + " " + st.name) + "</name><description>" + cl(hhmm(r.arr) + "着 " + (r.h ? "営業" + r.h.t : "")) + "</description><Point><coordinates>" + st.lng + "," + st.lat + ",0</coordinates></Point></Placemark>";
    }).join("\n") + "\n</Document>\n</kml>\n";
  }
  function download(name, text, type) {
    const b = new Blob([text], { type: type || "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(b); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  // Claudeに貼って「ツーリングサポーターに保存して」と頼むための文（家の住所は書かない）
  function askText(order) {
    const d = (S.date || "").split("-"), home = pid(S.home) === pid(HOME0);
    return "この順番で、ツーリングサポーターにルートを保存してください。\n" + (d.length === 3 ? "日にち：" + +d[1] + "月" + +d[2] + "日\n" : "") +
      "出発：" + (home ? "家" : S.home.name + "（" + S.home.lat + "," + S.home.lng + "）") + "\n" +
      order.map((s, i) => i + 1 + ". " + s.name + "（" + (s.address || s.lat + "," + s.lng) + "）").join("\n") + "\n" +
      "最後：" + (S.back ? "家に帰る" : "最後の店で終わり");
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) {}
    const a = document.createElement("textarea");
    a.value = t; a.readOnly = true; a.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.appendChild(a); a.select(); a.setSelectionRange(0, t.length);
    let ok = false; try { ok = document.execCommand("copy"); } catch (e) {}
    a.remove(); return ok;
  }
  function gmapLinks(order, lv) {
    // 位置の数字だけだと近くの別の建物の名前が出るので、店は名前と住所で渡す（自分で足した店だけは位置の数字）
    // リンクは2048文字までなので、長いときは 住所→市区→名前だけ の順に短くする
    lv = lv || 0;
    const nm = (s) => s.chain === "my" || !s.address ? s.lat + "," + s.lng : (s.name + (lv === 0 ? " " + s.address : lv === 1 ? " " + (s.city || "") : "")).replace(/\|/g, " ").trim();
    // Googleマップは経由地9か所まで。多いときは分ける
    const pts = order.map(nm), home = HOME0.lat + "," + HOME0.lng;
    const out = [];
    let start = S.home.lat + "," + S.home.lng, i = 0;
    while (i < pts.length) {
      const chunk = pts.slice(i, i + 9);
      i += chunk.length;
      const last = i >= pts.length;
      const dest = last && S.back ? home : chunk[chunk.length - 1];
      const wps = last && S.back ? chunk : chunk.slice(0, -1);
      out.push("https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=" + encodeURIComponent(start) + "&destination=" + encodeURIComponent(dest) + (wps.length ? "&waypoints=" + encodeURIComponent(wps.join("|")) : ""));
      start = chunk[chunk.length - 1];
    }
    return lv < 2 && out.some((u) => u.length > 2000) ? gmapLinks(order, lv + 1) : out;
  }

  // ---------- 地図 ----------
  function ensureLeaflet() {
    if (window.L) return Promise.resolve();
    return new Promise((res, rej) => {
      const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "leaflet.css"; document.head.appendChild(l);
      const s = document.createElement("script"); s.src = "leaflet.js"; s.onload = res; s.onerror = rej; document.head.appendChild(s);
    });
  }
  let viewKey = null, zoomHome = false, keepOnce = false;
  async function drawMap(el, cands, order, onTap) {
    try { await ensureLeaflet(); } catch (e) { el.innerHTML = '<div class="note">地図を読み込めませんでした（電波がないと地図は出ません）</div>'; return; }
    // 店を押すたびに地図が縮まないよう、範囲を変えていない間は今の位置と大きさのまま描き直す
    const vk = [S.mode, S.pref, S.area, S.cities.join(), S.mode === "radius" ? S.radius + "," + (S.center ? pid(S.center) : "") : "", S.groups, S.g].join("|");
    let keep = null;
    if (map) { try { if (viewKey === vk || keepOnce) keep = { c: map.getCenter(), z: map.getZoom() }; map.remove(); } catch (e) {} map = null; }
    viewKey = vk; keepOnce = false;
    map = L.map(el, { zoomControl: true });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
    layer = L.layerGroup().addTo(map);
    const pts = [[S.home.lat, S.home.lng]];
    // 家の印はいつも家の場所。出発地を変えた日は、別の「出」の印を出す
    L.marker([HOME0.lat, HOME0.lng], { icon: L.divIcon({ className: "tr-pin tr-home", html: "家", iconSize: [26, 26] }), interactive: false }).addTo(layer);
    if (pid(S.home) !== pid(HOME0)) {
      L.marker([S.home.lat, S.home.lng], { icon: L.divIcon({ className: "tr-pin tr-home tr-dep", html: "出", iconSize: [26, 26], iconAnchor: [13, 40] }), interactive: false }).addTo(layer);
      if (S.back) pts.push([HOME0.lat, HOME0.lng]);
    }
    const idx = new Map(order.map((s, i) => [s.id, i + 1]));
    const near = all().filter((s) => inChain(s) && cands.length && cands.some((c) => km(c, s) < 15));
    let show = S.mode === "pick" ? all().filter((s) => inChain(s) && km(S.center || S.home, s) < 40) : near.length ? near : cands;
    const cset = new Set(cands.map((s) => s.id));
    show = show.filter((s) => !S.off.includes(s.id)); // 「今日は外す」にした店は地図にも出さない（押し間違いで戻らないように）
    show.forEach((s) => {
      const n = idx.get(s.id), inC = cset.has(s.id);
      const cls = "tr-pin " + (n ? "tr-on" : inC ? "tr-cand" : "tr-other") + (s.chain === "furuichi" ? " tr-fr" : s.chain === "my" ? " tr-my" : "");
      const m = L.marker([s.lat, s.lng], { icon: L.divIcon({ className: cls, html: n ? String(n) : "", iconSize: n ? [24, 24] : [14, 14] }) }).addTo(layer);
      m.bindTooltip((starred(s) ? "★" : "") + esc(s.name) + (s.note ? "<br>" + esc(s.note) : "") + (salesOf(s).some((x) => saleOn(x, S.date)) ? "<br>この日セール" : ""));
      m.on("click", () => onTap(s));
      if (n || inC) pts.push([s.lat, s.lng]);
    });
    if (order.length) L.polyline([[S.home.lat, S.home.lng]].concat(order.map((s) => [s.lat, s.lng])).concat(S.back ? [[HOME0.lat, HOME0.lng]] : []), { color: "#c0392b", weight: 3, opacity: 0.7 }).addTo(layer);
    if (S.mode === "radius") L.circle([(S.center || S.home).lat, (S.center || S.home).lng], { radius: S.radius * 1000, color: "#1a5fb4", weight: 1, fillOpacity: 0.05 }).addTo(layer);
    map.on("click", (e) => { if (pickMine) setMyHome(e.latlng.lat, e.latlng.lng); else if (S.mode === "radius" && S.pickCenter) { S.center = { lat: e.latlng.lat, lng: e.latlng.lng, name: "地図で選んだ所" }; S.pickCenter = false; save(); render(); } else if (S.pickHome) { S.home = { lat: e.latlng.lat, lng: e.latlng.lng, name: "地図で選んだ出発地" }; S.pickHome = false; save(); render(); toast("出発地を地図で選んだ場所にしました"); }
      else { // ピンは小さいので、少し外れて押しても一番近い店（指1本分まで）を選んだことにする
        let b = null, bd = 24;
        show.forEach((x) => { const d = map.latLngToContainerPoint([x.lat, x.lng]).distanceTo(e.containerPoint); if (d < bd) { bd = d; b = x; } });
        if (b) onTap(b);
      } });
    if (zoomHome) { zoomHome = false; map.setView([HOME0.lat, HOME0.lng], 16, { animate: false }); }
    else if (keep) map.setView(keep.c, keep.z, { animate: false });
    else if (pts.length > 1) map.fitBounds(pts, { padding: [20, 20] }); else map.setView(pts[0], 12);
  }

  // ---------- 画面 ----------
  let host = null, lastOrder = [], saleOpen = false;
  async function render(el) {
    if (el) host = el;
    const main = host;
    if (!main) return;
    if (!ST) { main.innerHTML = '<div class="empty"><b>店のデータを読み込んでいます…</b></div>'; try { await load(); } catch (e) { main.innerHTML = '<div class="empty"><b>店のデータを読み込めませんでした</b><div class="note">一度電波のある所で開いてください。</div></div>'; return; } }
    if (!S.date || S.date < today()) S.date = today();
    if (S.homeDate !== today()) { S.home = HOME0; S.off = []; S.hand = []; S.ord = []; S.homeDate = today(); save(); } // 出発地・「今日は外す」・自分で選んだ店はその日だけ。次の日は元に戻す
    const day = new Date(S.date + "T00:00:00").getDay();
    const cands = candidates();
    const groups = split(cands, S.groups);
    const gi = Math.min(S.g, groups.length - 1);
    let grp = groups.length > 1 ? groups[gi].l : cands;
    const MAX = 40;
    let capped = 0;
    if (grp.length > MAX) { capped = grp.length; grp = grp.slice().sort((a, b) => S.hand.includes(b.id) - S.hand.includes(a.id) || km(S.home, a) - km(S.home, b)).slice(0, MAX); }
    if (grp.length && navigator.onLine !== false) fetchDur((pid(S.home) === pid(HOME0) ? [S.home] : [S.home, HOME0]).concat(grp));
    const ok = [S.mode, S.pref, S.area, S.cities.join(), S.radius, S.date, S.groups, S.g, S.chain].join("|");
    if (S.ordKey !== ok) { S.ord = []; S.ordKey = ok; } // 範囲や日を変えたら、自分で決めた順番は終わり
    const res = S.ord.length ? planManual(grp, day, S.maxn) : plan(grp, day, null, S.maxn);
    if (S.ord.length) { S.ord = res.order.map((s) => s.id); save(); }
    lastOrder = res.order.map((s) => s.id);
    const prefs = [...new Set(all().map((s) => s.pref))].filter(Boolean);
    const cities = [...new Set(all().filter((s) => s.pref === S.pref).map((s) => cityKey(s)))].sort((a, b) => a.localeCompare(b, "ja"));
    let h = '<section class="tr">';
    h += '<details class="tr-box"><summary><b>店回り</b>　出発：' + esc(S.home.name) + '（変える）</summary><div class="note"><button type="button" class="purchbtn" id="trHomeHere">現在地にする</button> <button type="button" class="purchbtn" id="trHomeMap">地図で出発地を選ぶ</button> <button type="button" class="purchbtn" id="trHomeReset">家に戻す</button> <button type="button" class="purchbtn" id="trMyHome">家の場所を決める</button>' +
      '<div class="tr-row"><input type="text" id="trHomeAddr" placeholder="店の名前と地域・住所（例：エナジーモータースタイル 伊丹）" style="flex:1;min-width:12em"> <button type="button" class="purchbtn" id="trHomeSet">探す</button></div><div id="trHomeHits"></div></div></details>';
    // セール・イベントの一覧（星の店だけ）
    const up = upcoming(14);
    if (up.length || (NEWS && NEWS.news && NEWS.news.length)) {
      const evs = [], md = (d) => d.getMonth() + 1 + "/" + d.getDate() + "(" + WD[d.getDay()] + ")";
      up.forEach((u, i) => {
        const k = u.sale.t + "|" + u.st.map((x) => x.id).sort().join();
        let e = evs.find((x) => x.k === k);
        if (!e) evs.push((e = { k, u, days: [] }));
        e.days.push({ d: u.d, i });
      });
      const sd = new Date(S.date + "T00:00:00").toDateString(), now = evs.filter((e) => e.days.some((x) => x.d.toDateString() === sd));
      h += '<details class="tr-box" id="trSale"' + (saleOpen ? " open" : "") + "><summary><b>セール</b>　" + (now.length ? '<span class="tr-sale">この日：' + now.map((e) => esc(e.u.sale.t.replace(/（.*/, "")) + e.u.st.length + "店").join("／") + "</span>" : "この日はなし") + "</summary>";
      evs.forEach((e) => {
        const prefs = {}; e.u.st.forEach((x) => { const k = x.pref.replace(/[府県]$/, "") + " " + cityKey(x).replace(/^大阪市/, ""); prefs[k] = (prefs[k] || 0) + 1; });
        h += '<div class="tr-ev"><b>' + esc(e.u.sale.t) + "</b>　" + e.u.st.length + '店<div class="tr-row"><span class="note">この日に回る：</span>' +
          e.days.map((x) => '<button type="button" class="purchbtn" data-ev="' + x.i + '">' + md(x.d) + "</button>").join("") + '</div><details><summary class="note">店のある所</summary><div class="note">' + Object.entries(prefs).map(([k, n]) => esc(k) + (n > 1 ? "×" + n : "")).join("・") + "</div></details></div>";
      });
      if (NEWS && NEWS.news) NEWS.news.forEach((n) => { h += '<div class="note">' + esc(n.d.slice(5).replace("-", "/")) + " " + esc(n.t) + "</div>"; });
      h += '<div class="note">' + esc((NEWS && NEWS.made) || "") + "時点のブックオフの各店ページから（毎週更新）</div></details>";
    }
    // 範囲
    h += '<div class="tr-box"><div class="tr-tabs">' + [["area", "地域"], ["radius", "中心と半径"], ["pick", "地図で選ぶ"]].map(([k, t]) => '<button type="button" class="purchbtn' + (S.mode === k ? " dcon" : "") + '" data-mode="' + k + '">' + t + "</button>").join("") + "</div>" +
      '<div class="tr-tabs">' + [["", "全部の店"], ["bookoff", "ブックオフだけ"], ["furuichi", "古市だけ"]].map(([k, t]) => '<button type="button" class="purchbtn' + (S.chain === k ? " dcon" : "") + '" data-chain="' + k + '">' + t + "</button>").join("") + "</div>";
    if (S.mode === "area") {
      h += '<div class="tr-row"><select id="trPref">' + prefs.map((p) => '<option' + (p === S.pref ? " selected" : "") + ">" + esc(p) + "</option>").join("") + "</select>";
      if (S.pref === "大阪府") h += Object.keys(AREAS).map((a) => '<button type="button" class="purchbtn' + (S.area === a ? " dcon" : "") + '" data-area="' + a + '">' + a + "</button>").join("");
      h += '</div><details' + (S.cities.length ? " open" : "") + '><summary>市区町村で選ぶ' + (S.cities.length ? "（" + S.cities.length + "）" : "") + '</summary><div class="tr-cities">' + cities.map((c) => '<label><input type="checkbox" data-city="' + esc(c) + '"' + (S.cities.includes(c) ? " checked" : "") + ">" + esc(c) + "</label>").join("") + "</div></details>";
      h += '<div class="note">市区町村を選ばないと、県の全部の店が候補になります。</div>';
    } else if (S.mode === "radius") {
      h += '<div class="tr-row">中心：' + esc((S.center || S.home).name || "") + ' <button type="button" class="purchbtn" id="trCtrMap">地図で選ぶ</button> <button type="button" class="purchbtn" id="trCtrHere">現在地</button> <button type="button" class="purchbtn" id="trCtrHome">出発地</button></div>' +
        '<div class="tr-row">半径 <input type="range" id="trRad" min="1" max="30" step="1" value="' + S.radius + '"> <b>' + S.radius + "km</b></div>";
      if (S.pickCenter) h += '<div class="note"><b>地図の上で中心にしたい所を押してください</b></div>';
    } else {
      h += '<div class="note">地図の店を押すと、回る店に入れたり外したりできます（' + S.picked.length + '店を選択中）。</div>';
    }

    h += "</div>";
    // 条件
    h += '<div class="tr-box tr-row">' +
      '日 <input type="date" id="trDate" value="' + esc(S.date) + '"> (' + WD[day] + ")" +
      ' <input type="time" id="trDep" value="' + esc(S.dep) + '"> <select id="trArr"><option value="1"' + (S.arrMode ? " selected" : "") + '>に最初の店に着く</option><option value="0"' + (S.arrMode ? "" : " selected") + ">に出発する</option></select>" +
      ' 1店 <select id="trStay">' + [15, 20, 30, 40, 45, 60, 90].map((m) => '<option' + (m === S.stay ? " selected" : "") + ">" + m + "</option>").join("") + "</select>分" +
      ' 最大 <select id="trMax">' + [3, 4, 5, 6, 7, 8, 10, 0].map((m) => '<option value="' + m + '"' + (m === S.maxn ? " selected" : "") + ">" + (m ? m + "店" : "上限なし") + "</option>").join("") + "</select>" +
      ' 速さ <select id="trSpd">' + [15, 20, 25, 30, 40].map((m) => '<option' + (m === S.speed ? " selected" : "") + ">" + m + "</option>").join("") + "</select>km/h" +
      ' <label><input type="checkbox" id="trBack"' + (S.back ? " checked" : "") + ">最後は家に帰る</label>" +
      ' <label><input type="checkbox" id="trFill"' + (S.fill ? " checked" : "") + ">外した分は近くの店で埋める</label>" +
      ' 分ける <select id="trGrp">' + [1, 2, 3, 4].map((n) => '<option' + (n === S.groups ? " selected" : "") + ">" + n + "</option>").join("") + "</select>つ</div>";
    if (groups.length > 1) h += '<div class="tr-tabs">' + groups.map((g, i) => '<button type="button" class="purchbtn' + (i === gi ? " dcon" : "") + '" data-g="' + i + '">' + esc(g.name) + "（" + g.l.length + "店）</button>").join("") + "</div>";
    // 地図
    if (pickMine) h += '<div class="note" id="trPickMsg" style="background:#d9f2e3;padding:6px"><b>地図で自分の家の場所を押してください</b>（押した所がずっと「家」になります） <button type="button" class="purchbtn" id="trMyHomeNo">やめる</button></div>';
    else if (S.pickHome) h += '<div class="note" id="trPickMsg" style="background:#fff3cd;padding:6px"><b>地図の上の出発したい場所を押してください</b>（店のピンを押すと、その店から出発）</div>';
    else if (S.mode === "pick") h += '<div class="note">地図の店のピンを押すと回る店に入り、番号の付いた店を押すと外れます</div>';
    if (!pickMine && !S.pickHome && pid(S.home) !== pid(HOME0)) h += '<div class="note" style="background:#fff3cd;padding:6px"><b>今の出発地は「' + esc(S.home.name) + '」です（家ではありません）</b> <button type="button" class="purchbtn" id="trHomeReset2">家から出発に戻す</button></div>';
    if (cands.length || S.picked.length) h += '<div class="tr-row"><button type="button" class="purchbtn" id="trPickClear">選んだ店・候補を全部リセット</button></div>';
    h += '<div class="tr-two"><div id="trMap" class="tr-map"></div><div class="tr-side">';
    // 結果
    const sim = res.sim;
    h += '<div class="tr-sum">候補 ' + grp.length + "店のうち <b>" + res.order.length + "店</b> 回れます" + (res.order.length ? "（" + hhmm(sim.leave) + "出発 → " + hhmm(sim.end) + (S.back ? "帰着" : "最後の店を出る") + "）" : "") + "</div>";
    if (res.order.length) {
      h += '<div class="tr-sum"><b>' + hhmm(sim.leave) + "</b> に" + (pid(S.home) === pid(HOME0) ? "家" : esc(S.home.name)) + "を出る（最初の店まで約" + Math.round(sim.leg) + "分）</div>";
      if (res.order.length > 1) h += '<div class="tr-row"><button type="button" class="purchbtn" id="trRev">逆の順番にする</button>' + (S.ord.length ? ' <button type="button" class="purchbtn" id="trAuto">おすすめの順に戻す</button> <span class="note">自分で決めた順番です</span>' : "") + "</div>";
      h += '<ol class="tr-list">' + sim.rows.map((r, i) => '<li><b>' + hhmm(r.arr) + "</b>着 " + esc(r.s.name) + (filled.has(r.s.id) ? "（近くから追加）" : "") + rowBtns(r.s, i, res.order.length) + '<div class="note">' + (r.h ? "営業 " + esc(r.h.t) : "営業時間不明") + (r.late ? "　<b>閉店に間に合いません</b>" : "") + (r.s.note ? "　<b>" + esc(r.s.note) + "</b>" : "") + saleBadge(r.s) + (r.wait > 0 ? "（開店まで" + Math.round(r.wait) + "分待ち）" : "") + "　前から約" + r.km.toFixed(1) + "km" + '<span class="tr-addr">・' + esc(r.s.address || "") + "</span></div>" + "</li>").join("") + "</ol>";
      if (S.back) h += '<div class="note">最後の店から家まで約' + sim.back.toFixed(1) + "km</div>";
    }
    h += "</div></div>";
    if (capped) h += '<div class="note"><b>候補が' + capped + '店あるので、出発地に近い' + MAX + '店で計算しています。</b>範囲をしぼるか「分ける」を増やしてください。</div>';
    const dnote = durState === "道路" && grp.every((x) => road(S.home, x)) ? "移動時間は道路で計算" : durState === "取得中" ? "道路の時間を調べています…" : "移動時間は目安（まっすぐの距離×1.3）";
    h += '<div class="note">' + dnote + "</div>";
    if (res.order.length) {
      h += '<div class="actions"><button type="button" class="btn btn-primary" id="trCopy">この順番をコピー（Claudeに頼む）</button></div>';
      h += '<div class="actions"><button type="button" class="btn" id="trKml">ツーリングサポーター用に書き出す（KML）</button> <button type="button" class="btn" id="trCsv">CSVで書き出す</button></div>';
      h += '<div class="actions">' + gmapLinks(res.order).map((u, i, a) => '<a class="btn" target="_blank" rel="noopener" href="' + esc(u) + '">Googleマップで開く' + (a.length > 1 ? "（" + (i + 1) + "/" + a.length + "）" : "") + "</a>").join("") + "</div>";
      h += '<div class="note">書き出したファイルは、ツーリングサポーターのWeb版マイページの「My地点」→「地点をインポート」で取り込めます（1回100件まで）。経由地は8か所までなので、9店以上の日はルートを分けてください。移動時間は、まっすぐの距離×1.3を速さで割った目安です。</div>';
    }
    const full = S.maxn > 0 && res.order.length >= S.maxn;
    if (res.left.length) h += '<details class="tr-box"' + (full ? "" : " open") + "><summary><b>" + (full ? "今日は入らない店（1日" + S.maxn + "店まで・" : "時間内に回れない店（") + res.left.length + "店）</b></summary>" + res.left.map((s) => '<div class="note">' + esc(s.name) + "（" + ((hoursOf(s, day) || {}).t || "営業時間不明") + "）" + (s.note ? " " + esc(s.note) : "") + saleBadge(s) + ' <button type="button" class="purchbtn" data-never="' + esc(s.id) + '">もう行かない</button> ' + starBtn(s) + "</div>").join("") + "</details>";
    if (S.off.length) { const byId = new Map(every().map((x) => [x.id, x])); h += '<details class="tr-box"><summary>今日は外した店（' + S.off.length + '店）</summary><div class="note"><button type="button" class="purchbtn" id="trOffClear">全部戻す</button></div>' + S.off.map((id) => '<div class="note">' + esc((byId.get(id) || {}).name || id) + ' <button type="button" class="purchbtn" data-unoff="' + esc(id) + '">戻す</button></div>').join("") + "</details>"; }
    if (S.never.length) { const byId = new Map(every().map((x) => [x.id, x])); h += '<details class="tr-box"><summary>もう行かない店（' + S.never.length + '店）</summary><div class="note"><button type="button" class="purchbtn" id="trNeverClear">全部戻す</button></div>' + S.never.map((id) => '<div class="note">' + esc((byId.get(id) || {}).name || id) + ' <button type="button" class="purchbtn" data-unnever="' + esc(id) + '">戻す</button></div>').join("") + "</details>"; }
    // 自分で足す店
    h += '<details class="tr-box"><summary>店を自分で足す（' + (S.my || []).length + "店）</summary>" +
      '<div class="tr-row"><input id="trMyName" placeholder="店の名前"><input id="trMyAddr" placeholder="住所"><input id="trMyHrs" placeholder="10:00~20:00" size="11"><button type="button" class="purchbtn" id="trMyAdd">住所で足す</button></div>' +
      '<div class="note">住所から地図の位置を調べます（国土地理院のしくみ・電波が要ります）。</div>' +
      (S.my || []).map((m) => '<div class="note">' + esc(m.name) + "　" + esc(m.address) + ' <button type="button" class="purchbtn" data-mydel="' + esc(m.id) + '">消す</button></div>').join("") + "</details>";
    h += '<div class="note">ブックオフの店のデータは「仕入れマップ」（合同会社にしき・MITライセンス）から、古本市場・ふるいちは公式の店舗一覧から作っています。</div></section>';
    main.innerHTML = h;
    bind(main, res, up);
    mapEl = main.querySelector("#trMap");
    drawMap(mapEl, cands, res.order, (s) => {
      if (pickMine) { toast("店のピンではなく、家の場所を押してください"); return; }
      if (S.pickHome) { S.home = { lat: s.lat, lng: s.lng, name: s.name }; S.pickHome = false; save(); render(); toast("出発地を「" + s.name + "」にしました"); return; }
      const inRoute = lastOrder.includes(s.id), wasHand = S.hand.includes(s.id);
      const drop = (k) => { S[k] = S[k].filter((x) => x !== s.id); };
      if (inRoute || (wasHand && cands.some((c) => c.id === s.id))) { // 番号の付いた店（または選んだのに入らなかった店）を押したら外す
        drop("hand");
        if (S.mode === "pick" && !filled.has(s.id)) drop("picked"); else S.off.push(s.id);
        save(); render(); toast("「" + s.name + "」を外しました" + (S.mode === "pick" ? "" : "。戻すのは下の「今日は外した店」から")); return;
      }
      if (S.mode !== "pick" && !cands.some((c) => c.id === s.id)) { toast("範囲の外の店です。「地図で選ぶ」にすると自由に選べます"); return; }
      drop("hand"); S.hand.push(s.id);
      if (S.mode === "pick" && !S.picked.includes(s.id)) S.picked.push(s.id);
      save(); render();
      toast(lastOrder.includes(s.id) ? "「" + s.name + "」を入れました（" + (lastOrder.indexOf(s.id) + 1) + "番目）" : notOpen(s) ? "「" + s.name + "」はまだ開店していません" : S.maxn > 0 && lastOrder.length >= S.maxn ? "もう" + S.maxn + "店選んであるので入りません。どれかを押して外してください" : "「" + s.name + "」は時間内に回れません");
    });
  }
  function saleBadge(s) {
    const L = salesOf(s);
    if (!L.length) return "";
    const on = L.filter((x) => saleOn(x, S.date));
    return (on.length ? '　<span class="tr-sale">この日：' + on.map((x) => esc(x.t.replace(/（.*/, ""))).join("／") + "</span>" : "") + (L.length > on.length ? '　<span class="tr-sale2">' + L.filter((x) => !on.includes(x)).map((x) => esc(x.t.replace(/（.*/, "")) + (x.monthly ? "（毎月" + x.monthly.join("・") + "日）" : x.dates ? "（" + x.dates.map((d) => d.slice(5).replace("-", "/")).join("・") + "）" : "")).join("／") + "</span>" : "");
  }
  // 一覧のボタンは、店の名前のすぐ下に、いつも同じ並び・同じ大きさで置く（使えないときも薄く残して場所を変えない）
  const rowBtns = (s, i, n) => {
    const b = (k, v, t, ng) => '<button type="button" class="purchbtn" data-' + k + '="' + esc(v) + '"' + (ng ? " disabled" : "") + ">" + t + "</button>";
    return '<div class="tr-btns">' + b("up", i, "↑", i === 0) + b("down", i, "↓", i === n - 1) + b("first", i, "1番に", i === 0) + b("off", s.id, "外す") + starBtn(s) + b("never", s.id, "行かない") + "</div>";
  };
  const starBtn = (s) => '<button type="button" class="purchbtn tr-star" data-star="' + esc(s.id) + '">' + (starred(s) ? "★" : "☆") + "</button>";
  const cityKey = (s) => { const c = s.city || ""; const m = c.match(/^(.+?市)(.+区)$/); return m && m[1] !== "大阪市" ? m[1] : c; };
  AREAS["大阪市内"] = ["大阪市"];

  function bind(main, res, up) {
    const $ = (id) => main.querySelector("#" + id);
    const on = (id, ev, f) => { const e = $(id); if (e) e.addEventListener(ev, f); };
    const re = () => { save(); render(); };
    main.querySelectorAll("[data-chain]").forEach((b) => b.addEventListener("click", () => { S.chain = b.dataset.chain; S.g = 0; S.ord = []; re(); }));
    main.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => { S.mode = b.dataset.mode; S.g = 0; re(); }));
    main.querySelectorAll("[data-area]").forEach((b) => b.addEventListener("click", () => { S.area = S.area === b.dataset.area ? "" : b.dataset.area; S.cities = []; S.g = 0; re(); }));
    main.querySelectorAll("[data-city]").forEach((b) => b.addEventListener("change", () => { const c = b.dataset.city; S.cities = b.checked ? S.cities.concat([c]) : S.cities.filter((x) => x !== c); S.area = ""; S.g = 0; re(); }));
    main.querySelectorAll("[data-g]").forEach((b) => b.addEventListener("click", () => { S.g = +b.dataset.g; re(); }));
    main.querySelectorAll("[data-off]").forEach((b) => b.addEventListener("click", () => { S.off.push(b.dataset.off); S.hand = S.hand.filter((x) => x !== b.dataset.off); re(); }));
    main.querySelectorAll("[data-ev]").forEach((b) => b.addEventListener("click", () => { const u = up[+b.dataset.ev]; S.mode = "pick"; S.chain = ""; S.picked = u.st.map((x) => x.id); S.hand = []; S.ord = []; viewKey = null; S.date = u.ds; S.groups = 1; S.g = 0; re(); window.scrollTo(0, 0); }));
    main.querySelectorAll("[data-star]").forEach((b) => b.addEventListener("click", () => { const st = all().find((x) => x.id === b.dataset.star); if (st) toggleStar(st); re(); }));
    main.querySelectorAll("[data-never]").forEach((b) => b.addEventListener("click", () => {
      if (!b._sure) { b._sure = true; const t = b.textContent; b.textContent = "もう一度押す"; b.style.background = "#fde2e2"; setTimeout(() => { b._sure = false; b.textContent = t; b.style.background = ""; }, 4000); return; } // 1回の押し間違いで店が消えないように
      if (!S.never.includes(b.dataset.never)) S.never.push(b.dataset.never); S.picked = S.picked.filter((x) => x !== b.dataset.never); S.hand = S.hand.filter((x) => x !== b.dataset.never); re(); toast("もう行かない店に入れました。下の「もう行かない店」から戻せます"); }));
    main.querySelectorAll("[data-unoff]").forEach((b) => b.addEventListener("click", () => { S.off = S.off.filter((x) => x !== b.dataset.unoff); re(); }));
    main.querySelectorAll("[data-unnever]").forEach((b) => b.addEventListener("click", () => { S.never = S.never.filter((x) => x !== b.dataset.unnever); re(); }));
    main.querySelectorAll("[data-mydel]").forEach((b) => b.addEventListener("click", () => { S.my = S.my.filter((m) => m.id !== b.dataset.mydel); re(); }));
    on("trPref", "change", (e) => { S.pref = e.target.value; S.cities = []; S.area = ""; S.g = 0; re(); });
    on("trRad", "change", (e) => { S.radius = +e.target.value; S.g = 0; re(); });
    on("trDate", "change", (e) => { S.date = e.target.value || today(); re(); });
    on("trDep", "change", (e) => { S.dep = e.target.value || "10:00"; re(); });
    on("trArr", "change", (e) => { S.arrMode = e.target.value === "1"; re(); });
    on("trStay", "change", (e) => { S.stay = +e.target.value; re(); });
    on("trMax", "change", (e) => { S.maxn = +e.target.value; re(); });
    on("trSpd", "change", (e) => { S.speed = +e.target.value; re(); });
    on("trBack", "change", (e) => { S.back = e.target.checked; re(); });
    on("trFill", "change", (e) => { S.fill = e.target.checked; re(); });
    // 順番の入れ替え
    const dayNow = new Date(S.date + "T00:00:00").getDay(), ids = res.order.map((x) => x.id);
    const setOrd = (a, t) => { S.ord = a; re(); toast(t); };
    const swap = (i, j) => { const a = ids.slice(); [a[i], a[j]] = [a[j], a[i]]; setOrd(a, "「" + res.order[i].name + "」を" + (j + 1) + "番目にしました"); };
    main.querySelectorAll("[data-up]").forEach((b) => b.addEventListener("click", () => swap(+b.dataset.up, +b.dataset.up - 1)));
    main.querySelectorAll("[data-down]").forEach((b) => b.addEventListener("click", () => swap(+b.dataset.down, +b.dataset.down + 1)));
    main.querySelectorAll("[data-first]").forEach((b) => b.addEventListener("click", () => { const f = res.order[+b.dataset.first]; setOrd(bestFrom(f, res.order.filter((x) => x !== f), dayNow).map((x) => x.id), "「" + f.name + "」から回る順にしました"); }));
    on("trRev", "click", () => setOrd(ids.slice().reverse(), "逆の順番にしました"));
    on("trAuto", "click", () => setOrd([], "おすすめの順に戻しました"));
    on("trGrp", "change", (e) => { S.groups = +e.target.value; S.g = 0; re(); });
    on("trNeverClear", "click", () => { S.never = []; re(); toast("もう行かない店を全部戻しました"); });
    on("trOffClear", "click", () => { S.off = []; re(); });
    // 地域・半径で出ている候補も残さず空にして、地図で1店ずつ選ぶ状態にする
    on("trPickClear", "click", () => { S.mode = "pick"; S.picked = []; S.hand = []; S.ord = []; S.cities = []; S.area = ""; S.groups = 1; S.g = 0; keepOnce = true; re(); toast("全部リセットしました。地図の店を押して選んでください"); });
    ["trHomeReset", "trHomeReset2"].forEach((id) => on(id, "click", () => { S.home = HOME0; S.pickHome = false; viewKey = null; re(); toast("家から出発に戻しました"); }));
    const toMap = () => { setTimeout(() => { const m = $("trPickMsg"), bar = document.querySelector(".bar"); if (m) window.scrollTo(0, m.getBoundingClientRect().top + window.scrollY - (bar ? bar.offsetHeight : 0) - 8); }, 50); };
    on("trHomeMap", "click", async () => { pickMine = false; S.pickHome = true; save(); await render(); toMap(); });
    on("trMyHome", "click", async () => { pickMine = true; S.pickHome = false; save(); zoomHome = true; await render(); toMap(); });
    on("trMyHomeNo", "click", () => { pickMine = false; re(); });
    on("trCtrMap", "click", () => { S.pickCenter = true; re(); });
    on("trCtrHome", "click", () => { S.center = null; re(); });
    const here = (f) => { if (!navigator.geolocation) return toast("このスマホでは現在地が取れません"); toast("現在地を調べています…"); navigator.geolocation.getCurrentPosition((p) => { f({ lat: p.coords.latitude, lng: p.coords.longitude }); viewKey = null; re(); toast("現在地にしました"); }, () => toast("現在地を取れませんでした"), { enableHighAccuracy: true, timeout: 15000 }); };
    on("trHomeHere", "click", () => here((p) => { S.home = Object.assign(p, { name: "現在地" }); }));
    on("trCtrHere", "click", () => here((p) => { S.center = Object.assign(p, { name: "現在地" }); }));
    const fname = () => { const d = new Date(); return "店回り_" + (d.getMonth() + 1) + "月" + d.getDate() + "日"; };
    on("trCopy", "click", async () => toast(await copyText(askText(res.order)) ? "コピーしました。Claudeのチャットに貼って送ってください" : "コピーできませんでした。もう一度押してください"));
    on("trSale", "toggle", (e) => { if (e.target.id === "trSale") saleOpen = e.target.open; });
    on("trKml", "click", () => download(fname() + ".kml", kmlTS(res.order, res.sim), "application/vnd.google-earth.kml+xml"));
    on("trCsv", "click", () => download(fname() + ".csv", csvTS(res.order, res.sim)));
    on("trHomeSet", "click", async () => {
      const q = $("trHomeAddr").value.trim(), box = $("trHomeHits");
      if (!q) return toast("店の名前や住所を入れてください");
      box.innerHTML = '<div class="note">探しています…</div>';
      const hits = [];
      // 1) 店の一覧（ブックオフ・古本市場など）から
      const ws = q.replace(/ブックオフ/g, "BOOKOFF").split(/[\s　]+/).filter(Boolean);
      all().filter((x) => ws.every((w) => (x.name + (x.address || "")).includes(w))).slice(0, 3).forEach((x) => hits.push({ lat: x.lat, lng: x.lng, name: x.name, sub: x.address || "" }));
      // 2) 地図のお店・施設（OpenStreetMap）。名前のうろ覚え（「モーターサイクル」と「モータースタイル」など）にも合うように、前の部分だけで探し直す
      const jp = (t) => t.split(", ").reverse().filter((x) => !/^\d{3}-|日本/.test(x)).join("");
      try {
        const r = await (await fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=jp&limit=5&accept-language=ja&q=" + encodeURIComponent(q))).json();
        r.forEach((x) => hits.push({ lat: +x.lat, lng: +x.lon, name: x.name || q, sub: jp(x.display_name) }));
      } catch (e) {}
      if (!hits.length) {
        const [w0, ...rest] = ws, tries = [];
        [1, 0.75, 0.6, 0.45].forEach((f) => { const n = Math.max(3, Math.round(w0.length * f)); const t = [w0.slice(0, n)].concat(rest).join(" "); if (!tries.includes(t)) tries.push(t); });
        const c = S.home.lat ? S.home : HOME0;
        for (const t of tries) {
          try {
            const r = await (await fetch("https://photon.komoot.io/api/?limit=5&lat=" + c.lat + "&lon=" + c.lng + "&q=" + encodeURIComponent(t))).json();
            const fs = (r.features || []).filter((f) => f.properties.countrycode === "JP" && f.properties.name);
            if (!fs.length) continue;
            let names = {};
            try {
              const ids = fs.map((f) => f.properties.osm_type + f.properties.osm_id).join(",");
              const lk = await (await fetch("https://nominatim.openstreetmap.org/lookup?format=jsonv2&accept-language=ja&osm_ids=" + ids)).json();
              lk.forEach((x) => { names[x.osm_type[0].toUpperCase() + x.osm_id] = jp(x.display_name); });
            } catch (e) {}
            fs.forEach((f) => { const pr = f.properties; hits.push({ lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], name: pr.name, sub: names[pr.osm_type + pr.osm_id] || [pr.state, pr.city].filter(Boolean).join(" ") }); });
            break;
          } catch (e) {}
        }
      }
      // 3) 住所（国土地理院）
      if (!hits.length) {
        try {
          const r = await (await fetch("https://msearch.gsi.go.jp/address-search/AddressSearch?q=" + encodeURIComponent(q))).json();
          (r || []).slice(0, 3).forEach((x) => hits.push({ lat: x.geometry.coordinates[1], lng: x.geometry.coordinates[0], name: x.properties.title, sub: "" }));
        } catch (e) {}
      }
      if (!hits.length) { box.innerHTML = '<div class="note">見つかりませんでした。地域を足すか、住所で入れてください（電波も確かめてください）</div>'; return; }
      box.innerHTML = hits.map((x, i) => '<div class="tr-row"><button type="button" class="purchbtn" data-hit="' + i + '">ここから出発</button> <b>' + esc(x.name) + '</b> <span class="note">' + esc(x.sub) + "</span></div>").join("");
      box.querySelectorAll("[data-hit]").forEach((b) => b.addEventListener("click", () => { const x = hits[+b.dataset.hit]; S.home = { lat: x.lat, lng: x.lng, name: x.name }; viewKey = null; re(); toast("出発地を「" + x.name + "」にしました"); }));
    });
    on("trMyAdd", "click", async () => {
      const name = $("trMyName").value.trim(), addr = $("trMyAddr").value.trim(), hrs = $("trMyHrs").value.trim();
      if (!name || !addr) return toast("店の名前と住所を入れてください");
      try {
        const r = await (await fetch("https://msearch.gsi.go.jp/address-search/AddressSearch?q=" + encodeURIComponent(addr))).json();
        if (!r || !r.length) return toast("住所から位置が見つかりませんでした");
        const [lng, lat] = r[0].geometry.coordinates;
        const pm = addr.match(/^(東京都|北海道|(?:京都|大阪)府|.{2,3}県)/), cm = addr.replace(/^(東京都|北海道|(?:京都|大阪)府|.{2,3}県)/, "").match(/^(.+?[市区町村郡])/);
        S.my.push({ id: "my" + Date.now(), name, address: addr, lat, lng, hours: hrs, pref: pm ? pm[1] : "", city: cm ? cm[1] : "" });
        re();
      } catch (e) { toast("住所を調べられませんでした（電波を確かめてください）"); }
    });
  }

  window.Tour = { render, load };
})();
