"use strict";
// The A* search and the Windsor map are not copied here. They load from the campus-astar repo, pinned to one commit so
// a later change there can't break this page. To use a newer version, change the commit id.
const SOURCE = "https://raw.githubusercontent.com/HargunSingh12/campus-astar/175d1698764ff1bcffa1b414d522019d5ae158e0/";
async function loadCampus() {
  const get = async path => { const r = await fetch(SOURCE + path); if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.text(); };
  const [code, demo] = await Promise.all([get("campus_astar/demo_core.js"), get("demo_windsor/campus_demo.html")]);
  const core = new Function(code + "\nreturn { buildGraph, search, makeCost, hScaleFor, haversine, edgeMinutes };")();
  const at = demo.indexOf('{"nodes"'), raw = JSON.parse(demo.slice(at, demo.indexOf("\n", at)).trim().replace(/;$/, ""));
  const index = new Map(raw.nodes.map((n, i) => [n.id, i]));                  // the page numbers map points 0, 1, 2...
  return [core, { nodes: raw.nodes.map((n, i) => ({ ...n, id: i })), edges: raw.edges.map(e => ({ ...e, u: index.get(e.u), v: index.get(e.v) })) }];
}

// Turns a sentence into a trip: {from, to, opts, pace, minutes, marks, notes}.
// A rule-based reader (readWithRules) fills in the settings. It never picks the route; A* does that.
const PARSER = (() => {

// Shown name -> { osm: name in the map data if it differs, aka: other things people call it }
const PLACES = {
  "Leddy Library": { aka: ["leddy", "library", "the library"] },
  "CAW Student Centre": { aka: ["caw", "student centre", "student center", "caw centre", "caw student center"] },
  "Dillon Hall": { aka: ["dillon"] },
  "Memorial Hall": { aka: ["memorial"] },
  "Chrysler Hall Tower": { aka: ["chrysler", "chrysler hall", "chrysler tower"] },
  "Chrysler Hall North": { aka: ["chrysler north"] },
  "Chrysler Hall South": { aka: ["chrysler south"] },
  "Essex Hall": { aka: ["essex"] },
  "Essex Centre of Research": { aka: ["core", "essex core", "essex research"] },
  "Erie Hall": { aka: ["erie"] },
  "Lambton Tower": { aka: ["lambton"] },
  "Biology Building": { aka: ["biology", "bio building"] },
  "Toldo Health Education Centre": { aka: ["toldo", "nursing", "nursing building", "toldo health"] },
  "O’Neil Medical Education Centre": { aka: ["o'neil", "oneil", "medical building", "medical education", "med school"] },
  "Odette School of Business": { aka: ["odette", "business school", "business building", "odette building"] },
  "Odette House": { aka: [] },
  "Centre for Engineering Innovation": { aka: ["cei", "engineering", "engineering building", "center for engineering innovation"] },
  "Joyce Innovation and Entrepreneurship Centre": { osm: "Joyce Innovation and Enterprenuership Center",
    aka: ["joyce", "joyce centre", "entrepreneurship centre", "epicentre"] },
  "Leonard & Dorothy Neal Education Building": { aka: ["neal", "education building", "neal education", "faculty of education"] },
  "Ianni Law Building": { aka: ["law", "law school", "law building", "ianni", "ianni law"] },
  "Jackman Dramatic Art Centre": { aka: ["jackman", "drama building", "dramatic art"] },
  "Computer Centre": { osm: "Computer Centre - IT Services", aka: ["computer center", "it services", "it desk"] },
  "Welcome Centre": { aka: ["welcome center"] },
  "St. Denis Athletics and Recreation Centre": { aka: ["st denis", "st. denis", "gym", "the gym", "st denis centre"] },
  "Vanier Hall": { aka: ["vanier"] },
  "Laurier Hall": { aka: ["laurier"] },
  "MacDonald Hall": { aka: ["macdonald"] },
  "Cartier Hall": { aka: ["cartier"] },
  "Alumni Hall": { aka: ["alumni"] },
  "Assumption Hall": { aka: [] },
  "Our Lady of the Assumption Catholic Church": { aka: ["assumption church", "church"] },
  "Rosary Chapel": { aka: ["chapel"] },
  "Canterbury Commons": { aka: ["canterbury"] },
  "Canterbury College Administration": { osm: "Cantebury College Administration", aka: ["canterbury college"] },
  "Geoffrey Fisher Hall": { aka: ["geoffrey fisher"] },
  "Kerr House": { aka: ["kerr"] },
  "Becket House": { aka: ["becket"] },
  "Parker House": { aka: [] },
  "Whitgift House": { aka: ["whitgift"] },
  "Psychological Services and Research Centre": { aka: ["psychological services", "psych services"] },
  "Energy Conversion Centre": { aka: ["energy conversion", "energy centre"] },
  "Centre for Automotive Research and Education": { aka: ["automotive research"] },
  "Freed-Orman Banquet & Conference Centre": { aka: ["freed orman", "freed-orman", "banquet hall", "conference centre"] },
  "Central Receiving": { aka: [] },
  "Lot 5": { aka: ["parking lot 5"] },
};
const NAMES = Object.keys(PLACES);
const OPT_KEYS = ["avoidStairs", "dry", "night", "crowd", "hills"];
const PACES = ["normal", "hurry", "slow", "crutches", "wheelchair"];
const freshTrip = from => ({ from: from || "CAW Student Centre", to: null, pace: "normal", minutes: null,
  opts: { avoidStairs: false, dry: false, night: false, crowd: false, hills: false } });
const copyTrip = t => ({ ...t, opts: { ...t.opts } });

// ------------------------------------------------------------------ rule-based reader
const norm = s => s.toLowerCase().replace(/[’‘]/g, "'");          // same length as the input, so positions carry over
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ALIASES = NAMES.flatMap(n => [norm(n), ...PLACES[n].aka].map(a => [a, n])).sort((a, b) => b[0].length - a[0].length);
const FUZZY = ALIASES.filter(([a]) => /^[a-z]{5,}$/.test(a));
const COMMON = new Set(["center", "centre", "class", "building", "would", "could", "there", "where", "their"]);

function oneEditApart(a, b) {                                      // insert, delete, replace or swap one letter
  if (Math.abs(a.length - b.length) > 1 || a[0] !== b[0]) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  const x = a.slice(i), y = b.slice(i);
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1) ||
    (x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

function findPlaces(s) {
  const hits = [], free = (a, b) => hits.every(h => b <= h.start || a >= h.end);
  for (const [alias, name] of ALIASES)
    for (const m of s.matchAll(new RegExp(`(?<![a-z0-9])${escRe(alias)}(?![a-z0-9])`, "g")))
      if (free(m.index, m.index + alias.length)) hits.push({ name, start: m.index, end: m.index + alias.length });
  for (const m of s.matchAll(/[a-z]{5,}/g)) {
    if (COMMON.has(m[0]) || !free(m.index, m.index + m[0].length)) continue;
    const f = FUZZY.find(([a]) => oneEditApart(m[0], a));
    if (f) hits.push({ name: f[1], start: m.index, end: m.index + m[0].length });
  }
  return hits.sort((a, b) => a.start - b.start);
}

// Each cue: what it sets, and the words that trigger it.
const CUES = [
  { set: { avoidStairs: true }, pace: "wheelchair", re: /\b(power )?wheel ?chair\b|\bmobility scooter\b/g },
  { set: { avoidStairs: true }, pace: "crutches", re: /\bcrutch(es)?\b/g },
  { set: { avoidStairs: true }, pace: "slow", re: /\b(walking boot|(broken|broke|sprained|twisted|hurt|injured|bad|sore)( my| a| an)? (leg|ankle|foot|knee|hip|toe)|(leg|ankle|foot|knee|hip) (hurts|is (broken|sprained|hurt|sore))|using a (cane|walker)|with (a|my) (cane|walker))\b/g },
  { set: { avoidStairs: true }, re: /\b(stroller|pram|suitcase|luggage|trolley|hand cart)\b/g },
  { set: { avoidStairs: true }, re: /\b((no|avoid|without|hate|skip|can't (do|use|climb|take|manage)|cannot (do|use|climb|take|manage)) (any |the |using )?(stairs|steps)|step[- ]free|accessible|ramps?)\b/g },
  { off: ["avoidStairs"], re: /\b(stairs|steps) (are|is) (fine|ok|okay|good)\b|\bdon't mind (the )?(stairs|steps)\b/g },
  { set: { dry: true }, re: /\b(rain(ing|y|s)?|pouring|drizzl(e|ing)|snow(ing|y|s)?|storm(ing|y)?|soaked|get wet|stay dry|umbrella|sleet)\b/g },
  { set: { night: true }, re: /\b(at night|night|tonight|midnight|dark|after sunset|evening|well[- ]lit|lit|(7|8|9|10|11) ?p\.?m\.?|walking alone|unsafe|feel safe)\b/g },
  { set: { crowd: true }, re: /\b(crowd(s|ed)?|busy (paths?|walkways?|areas?|places?)|too many people|quiet(er)?|anxious|anxiety|between classes|away from people)\b/g },
  { set: { hills: true }, re: /\b(fastest|quickest|asap|as fast as possible|hills?|hilly|uphill)\b/g },
  { pace: "hurry", re: /\b(in a (hurry|rush)|running late|i'm late|im late|late for|hurry|rushing|run there)\b/g },
  { pace: "slow", re: /\b(slowly|slow walker|take it easy|no rush|with my (grandma|grandmother|grandpa|grandfather|toddler))\b/g },
];
const NEG_BEFORE = /\b(not|isn't|isnt|no longer|never|stopped|don't mind( the)?|doesn't matter if it's|wasn't|aren't)( \w+){0,2} $/;
const NEG_AFTER = /^ (has |is |'s )?(stopped|over|gone|ended|cleared|fine|okay|ok)\b/;
const WORDNUM = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30 };

function readMinutes(s) {
  let m = s.match(new RegExp(`\\b(\\d{1,3}|${Object.keys(WORDNUM).join("|")}) ?(min(ute)?s?)\\b`));
  if (m) return { minutes: Math.max(1, +(WORDNUM[m[1]] || m[1])), start: m.index, end: m.index + m[0].length };
  m = s.match(/\bhalf an hour\b|\bquarter of an hour\b/);
  return m && { minutes: m[0][0] === "h" ? 30 : 15, start: m.index, end: m.index + m[0].length };
}

function readWithRules(text, prev) {
  const s = norm(text), marks = [], notes = [];
  const fresh = /\b(start over|new trip|reset|forget (that|it|all that))\b/.test(s);
  const trip = fresh ? freshTrip(prev.from) : copyTrip(prev);
  const mark = (a, b, key) => { if (marks.every(m => b <= m.start || a >= m.end)) marks.push({ start: a, end: b, key }); };

  // places: the words just before a name say whether it is the start or the destination
  let from = null, to = null; const loose = [];
  const hits = findPlaces(s);
  hits.forEach((h, i) => {
    const before = s.slice(i ? hits[i - 1].end : 0, h.start);
    const near = before.replace(/\b(the|my|a)\s+$/, "");
    if (/\b(class|lecture|exam|meeting|lab|midterm|tutorial)( is| starts)?( \w+){0,3} (in|at)\s*$/.test(near)) to = h;
    else if (/\b(from|at|in|leaving|left|outside|near|beside|inside|leave|am|i'm)\s*$/.test(near) && !(/\b(be|arrive|meet\w*)( \w+){0,2} (at|in)\s*$/.test(near))) from = h;
    else if (/\b(to|reach|find|towards?|into|for|visit|be at|be in|arrive at|arrive in|where's|where is)\s*$/.test(near)) to = h;
    else loose.push(h);
  });
  for (const h of loose) { if (!from && hits.length > 1 && !to) { h === hits[0] ? (from = h) : (to = h); } else if (!to) to = h; else if (!from) from = h; }
  if (from) { trip.from = from.name; mark(from.start, from.end, "from"); }
  if (to) { trip.to = to.name; mark(to.start, to.end, "to"); }

  // needs
  let pace = null;
  for (const c of CUES) for (const m of s.matchAll(c.re)) {
    const a = m.index, b = a + m[0].length;
    if (marks.some(k => a < k.end && b > k.start)) continue;
    const neg = !c.off && (NEG_BEFORE.test(s.slice(0, a)) || NEG_AFTER.test(s.slice(b)));
    for (const k of Object.keys(c.set || {})) trip.opts[k] = !neg;
    for (const k of c.off || []) trip.opts[k] = false;
    if (c.pace && !neg && (!pace || c.pace === "wheelchair")) pace = c.pace;
    if (c.pace && neg && trip.pace === c.pace) trip.pace = "normal";
    mark(a, b, c.set ? Object.keys(c.set)[0] : c.off ? c.off[0] : "pace");
  }
  if (pace && !(["hurry", "slow"].includes(pace) && ["crutches", "wheelchair"].includes(trip.pace))) trip.pace = pace;

  const mins = readMinutes(s);
  if (mins) { trip.minutes = mins.minutes; mark(mins.start, mins.end, "minutes"); }
  if (!marks.length && !fresh) notes.push("I didn't recognise a building or a need in that. Try a building name and what matters to you.");
  marks.sort((a, b) => a.start - b.start);
  return { ...trip, marks, notes };
}

return { PLACES, NAMES, OPT_KEYS, PACES, freshTrip, copyTrip, readWithRules };
})();

// From a trip to a route and a plain-English answer. Every number in the answer is measured on the route found.
function makePlanner(C, data) {
const P = PARSER;

// Walking speeds in metres per minute. Estimates, not measurements.
const SPEED = { normal: 80, hurry: 95, slow: 60, crutches: 48, wheelchair: 65 };
const HOW = { normal: "at a normal pace", hurry: "walking fast", slow: "at a slow pace", crutches: "on crutches", wheelchair: "in a wheelchair" };
// Buildings assumed to be busy at class change. Crowding fades with distance (90 m radius), as in campus-astar.
const HUBS = ["CAW Student Centre", "Leddy Library", "Odette School of Business", "Toldo Health Education Centre",
  "Chrysler Hall Tower", "Erie Hall", "Dillon Hall", "Centre for Engineering Innovation"];
const STEEP = 8.33;                                             // per cent, the usual 1:12 ramp limit

const idOf = {};
for (const n of P.NAMES) { const osm = P.PLACES[n].osm || n; idOf[n] = data.nodes.find(d => d.name === osm).id; }
const hubAt = HUBS.map(n => data.nodes[idOf[n]]);
for (const e of data.edges) {
  const a = data.nodes[e.u], b = data.nodes[e.v], lat = (a.lat + b.lat) / 2, lon = (a.lon + b.lon) / 2;
  e.crowd = Math.max(...hubAt.map(h => Math.exp(-(C.haversine(lat, lon, h.lat, h.lon) ** 2) / (2 * 90 * 90))));
}
const G = C.buildGraph(data);

const edgesOf = (path, cost) => path.slice(1).map((to, i) => G.adj.get(path[i]).filter(e => e.to === to).reduce((a, b) => (cost(b) < cost(a) ? b : a)));
function find(trip, opts, cost) {
  const r = C.search(G, idOf[trip.from], idOf[trip.to], cost, { scale: C.hScaleFor(opts) });
  if (!r.found) return null;
  const es = edgesOf(r.path, cost), sum = f => es.filter(f).reduce((t, e) => t + e.len, 0);
  let stairs = 0; es.forEach((e, i) => { if (e.stairs && !(i && es[i - 1].stairs)) stairs++; });
  const minutes = es.reduce((t, e) => t + C.edgeMinutes(e, SPEED[trip.pace], { hills: opts.hills, crowd: opts.crowd }), 0);
  return { path: r.path, edges: es, metres: r.length, minutes, checked: r.expanded, stairs, steep: sum(e => !e.stairs && e.slope > STEEP),
    unlit: sum(e => !e.lit), covered: sum(e => e.covered), busy: sum(e => e.crowd > 0.5) };
}

function plan(trip) {
  if (!trip.to) return { kind: "ask" };
  if (trip.from === trip.to) return { kind: "same" };
  const o = trip.opts, shortest = find(trip, {}, C.makeCost({}));
  let route = find(trip, o, C.makeCost(o)), relaxed = false;
  if (!route && o.avoidStairs) {                                // second try: still no stairs, steep slopes allowed at 5x
    const base = C.makeCost({ ...o, avoidStairs: false });
    route = find(trip, o, e => (e.stairs ? Infinity : base(e) * (e.slope > STEEP ? 5 : 1)));
    relaxed = !!route;
  }
  return route ? { kind: "route", route, shortest, relaxed } : { kind: "none", shortest };
}

const m = x => `${Math.round(x)} m`;
const mins = x => Math.max(1, Math.ceil(x - 1e-9));
function say(trip, p) {
  if (p.kind === "ask") return { head: "Where would you like to go?", lines: ["Name a building, or tap one on the map."] };
  if (p.kind === "same") return { head: `That's where you're starting.`, lines: [`Your start is set to ${trip.from}. Tell me where you are, or pick another building.`] };
  if (p.kind === "none") return { warn: true, head: `I can't find a route without stairs to ${trip.to}.`,
    lines: ["Every path in the map data has steps on it. The building may still have an accessible entrance that isn't mapped, so check with the university before you go."] };
  const { route: r, shortest: s, relaxed } = p, o = trip.opts, lines = [], t = mins(r.minutes);
  const same = r.path.join() === s.path.join(), extra = Math.round(r.metres) - Math.round(s.metres);
  const out = { head: `${t} min to ${trip.to}, ${HOW[trip.pace]}.`, lines, warn: relaxed };
  if (relaxed) lines.push(`Careful: no route avoids both stairs and steep slopes. This one has no stairs, but about ${m(r.steep)} of it is marked steeper than a standard ramp.`);
  if (trip.minutes) {
    const spare = trip.minutes - t;
    lines.push(spare >= 0 ? `You have ${trip.minutes} min, so you'll make it${spare ? ` with about ${spare} to spare` : ", just"}.` : `You have ${trip.minutes} min, so you'd be about ${-spare} min late.`);
    out.late = spare < 0;
  }
  if (same) lines.push("This is also the shortest walk.");
  else {
    const why = [];
    if (o.avoidStairs && s.stairs) why.push(s.stairs === 1 ? "a flight of stairs" : `${s.stairs} sets of stairs`);
    if (o.avoidStairs && !relaxed && s.steep) why.push(`${m(s.steep)} of steep slope`);
    if (o.night && s.unlit - r.unlit > 1) why.push(`${m(s.unlit - r.unlit)} more without lights`);
    if (o.crowd && s.busy - r.busy > 1) why.push(`${m(s.busy - r.busy)} more on busy walkways`);
    if (o.dry && r.covered - s.covered > 1) why.push(`${m(r.covered - s.covered)} less cover`);
    lines.push(`${extra > 0 ? `It's ${extra} m longer than` : "It's about as long as"} the shortest walk${why.length ? `, which has ${why.length > 1 ? why.slice(0, -1).join(", ") + " and " + why[why.length - 1] : why[0]}` : ""}.`);
  }
  if (o.dry) lines.push(r.covered > 1 ? `${m(r.covered)} of it is under cover. Bring a hood for the rest.` : "None of it is under cover, so bring a jacket.");
  if (o.night) lines.push(r.unlit > 1 ? `${m(r.unlit)} of it is marked as unlit.` : "No part of it is marked as unlit.");
  return out;
}
return { G, idOf, data, plan, say, mins, STEEP, SPEED };
}

// ------------------------------------------------------------------ chat and map
function runPage(L) {
const $ = id => document.getElementById(id), P = PARSER;
const LABEL = { avoidStairs: "No stairs", dry: "Stay dry", night: "Lit paths", crowd: "Avoid crowds", hills: "Count hills" };
const PACE = { normal: "Normal pace", hurry: "In a hurry", slow: "Slow pace", crutches: "Crutches", wheelchair: "Wheelchair" };
const TRY = ["I use a wheelchair, get me from Dillon to Vanier", "It's 9pm and I'm walking alone from Toldo to Leddy", "I'm at Odette, my exam at Chrysler Hall starts in 8 minutes",
  "Actually, the rain stopped", "I need somewhere quiet to study"];
const EXAMPLE = "I'm on crutches and it's raining, get me to Leddy";
let turns = [], busy = false;
const now = () => (turns.length ? turns[turns.length - 1].trip : P.freshTrip());
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

// ---------- the built-in rules read every message
async function read(text, prev) {
  return { ...P.readWithRules(text, prev), by: "rules" };
}
// A new destination typed over the example is a new trip, so the example's needs don't leak into it.
const before = text => (turns.length === 1 && turns[0].by === "example" && P.readWithRules(text, P.freshTrip()).to ? P.freshTrip() : now());
async function ask(text) {
  text = text.trim(); if (!text || busy) return;
  busy = true; $("go").disabled = true; $("q").value = "";
  const said = mk("div", "said", text), wait = mk("p", "by", "Reading your message…");
  $("log").append(said, wait); $("log").scrollTop = 1e9;
  const { marks, notes, by, ...trip } = await read(text, before(text));
  turns.push({ text, marks, notes, by, trip }); if (turns.length > 30) turns.shift();
  busy = false; $("go").disabled = false; draw(true);
}

// ---------- chat
function draw(refit) {
  const log = $("log"); log.replaceChildren();
  turns.forEach((t, i) => {
    const last = i === turns.length - 1, said = mk("div", "said"); let at = 0;
    for (const k of t.marks) { said.append(t.text.slice(at, k.start), mk("mark", "", t.text.slice(k.start, k.end))); at = k.end; }
    said.append(t.text.slice(at));
    const plan = L.plan(t.trip), a = L.say(t.trip, plan), r = mk("div", "reply");
    if (t.notes.length && !t.marks.length) r.append(mk("p", "", t.notes[0]));
    else {
      r.append(mk("h2", "", a.head));
      a.lines.forEach((x, j) => r.append(mk("p", (a.warn && j === 0) || (a.late && x.includes("late")) ? "warn" : "", x)));
      for (const n of t.notes) r.append(mk("p", "", n));
    }
    if (last) {
      const set = mk("div", "set");
      for (const k of P.OPT_KEYS) { const b = mk("button", "", LABEL[k]); b.type = "button"; b.setAttribute("aria-pressed", t.trip.opts[k]);
        b.onclick = () => { t.trip.opts[k] = !t.trip.opts[k]; draw(true); }; set.append(b); }
      const p = mk("button", "", PACE[t.trip.pace]); p.type = "button"; p.title = "Change pace"; p.setAttribute("aria-pressed", t.trip.pace !== "normal");
      p.onclick = () => { t.trip.pace = P.PACES[(P.PACES.indexOf(t.trip.pace) + 1) % P.PACES.length]; draw(false); }; set.append(p);
      r.append(set);
    }
    const d = mk("details"), by = { rules: "Read by built-in rules", example: "Example, read by built-in rules", map: "Set on the map" }[t.by];
    d.append(mk("summary", "", `${by}. See the settings`), mk("pre", "", JSON.stringify(t.trip, null, 1)),
      mk("p", "", `The reader only fills in these settings. ${plan.route ? `A* then checked ${plan.route.checked} of ${L.data.nodes.length} map points to find the route, and` : "A* looks for the route, and"} every number above is measured on it. Walking speeds are estimates.`));
    r.append(d); log.append(said, r);
  });
  const said = log.querySelectorAll(".said"); if (said.length) log.scrollTop = said[said.length - 1].offsetTop - log.offsetTop - 8;
  showRoute(refit);
}
$("f").onsubmit = e => { e.preventDefault(); ask($("q").value); };
for (const t of TRY) { const b = mk("button", "", t); b.type = "button"; b.onclick = () => ask(t); $("try").append(b); }

// ---------- map
const NS = "http://www.w3.org/2000/svg", svg = $("svg"), N = L.data.nodes;
const lat0 = N.reduce((s, n) => s + n.lat, 0) / N.length, kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 111320, lon0 = N[0].lon;
const XY = N.map(n => [(n.lon - lon0) * kx, -(n.lat - lat0) * ky]);
let plan = null, cx = 0, cy = 0, scale = 1, picked = null;                 // view: centre in metres, pixels per metre
const px = ([x, y]) => [(x - cx) * scale + svg.clientWidth / 2, (y - cy) * scale + svg.clientHeight / 2];
function fit(ids, room) {
  const xs = ids.map(i => XY[i][0]), ys = ids.map(i => XY[i][1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  cx = (x0 + x1) / 2; cy = (y0 + y1) / 2;
  scale = Math.max(.1, Math.min((svg.clientWidth - 2 * room) / Math.max(x1 - x0, 60), (svg.clientHeight - 1.4 * room) / Math.max(y1 - y0, 60), 3));
}
const seen = new Set(), base = { plain: [], unlit: [], bad: [], cover: [] };
for (const e of L.data.edges) { const k = Math.min(e.u, e.v) + "-" + Math.max(e.u, e.v); if (seen.has(k)) continue; seen.add(k);
  base[e.stairs || e.slope > L.STEEP ? "bad" : e.covered ? "cover" : e.lit ? "plain" : "unlit"].push([e.u, e.v]); }
const ORDER = P.NAMES;                                                       // earlier names win when labels collide
function paint() {
  const w = svg.clientWidth, h = svg.clientHeight; if (!w || !h) return;
  const at = XY.map(px), f = p => p[0].toFixed(1) + " " + p[1].toFixed(1);
  const add = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text) e.textContent = text; svg.append(e); return e; };
  const lines = (es, a) => add("path", { d: es.map(([u, v]) => `M${f(at[u])}L${f(at[v])}`).join(""), fill: "none", "stroke-linecap": "round", ...a });
  const trail = (path, a) => add("path", { d: "M" + path.map(i => f(at[i])).join("L"), fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round", ...a });
  svg.replaceChildren();
  lines(base.plain, { stroke: "#fff", "stroke-opacity": .5, "stroke-width": 1.5 });
  lines(base.unlit, { stroke: "#fff", "stroke-opacity": .5, "stroke-width": 1.2, "stroke-dasharray": "3 5" });
  lines(base.cover, { stroke: "#8df0ff", "stroke-width": 4 });
  lines(base.bad, { stroke: "#ff8a75", "stroke-width": 3.5 });
  if (plan && plan.shortest) trail(plan.shortest.path, { stroke: "#fff", "stroke-width": 3, "stroke-dasharray": "2 8" });
  if (plan && plan.route) { trail(plan.route.path, { stroke: "#10202c", "stroke-opacity": .45, "stroke-width": 11 }); trail(plan.route.path, { stroke: "#ffce00", "stroke-width": 6 }); }
  const t = now(), ends = [t.from, t.to], boxes = [];
  const names = [...ends.filter(Boolean), ...ORDER.filter(n => !ends.includes(n))];
  const dots = names.map(n => [n, at[L.idOf[n]], ends.includes(n)]).filter(([, [x, y]]) => x > -20 && x < w + 20 && y > -20 && y < h + 20);
  for (const [n, [x, y], end] of dots) if (end) boxes.push([x - 10, y - 10, x + 10, y + 10]);
  const labels = [];
  for (const [n, [x, y], end] of dots) {
    const tw = n.length * (end ? 8.8 : 6.7), th = end ? 18 : 15, gap = end ? 15 : 9;
    for (const [bx, by] of [[x + gap, y - th / 2], [x - gap - tw, y - th / 2], [x - tw / 2, y - gap - th], [x - tw / 2, y + gap]]) {
      const b = [bx, by, bx + tw, by + th];
      const off = b[0] < 4 || b[2] > w - 60 || b[1] < 2 || b[3] > h - 2, hit = boxes.some(k => b[0] < k[2] + 4 && b[2] > k[0] - 4 && b[1] < k[3] + 1 && b[3] > k[1] - 1);
      if (off || hit) continue;
      boxes.push(b); labels.push([n, bx, by + th * .8, end]); break;
    }
    if (end && !labels.some(l => l[0] === n)) labels.push([n, Math.max(4, Math.min(x - tw / 2, w - tw - 60)), y + 28, end]);
  }
  for (const [n, [x, y], end] of dots.reverse()) {
    const g = add("g", { class: "pl" });
    const c = (r, a) => { const e = document.createElementNS(NS, "circle"); for (const [k, v] of Object.entries({ cx: x, cy: y, r, ...a })) e.setAttribute(k, v); g.append(e); };
    c(16, { fill: "transparent" });
    if (end) c(9, n === t.to ? { fill: "#ffce00", stroke: "#10202c", "stroke-width": 3 } : { fill: "#fff", stroke: "#10202c", "stroke-width": 3 });
    else c(n === picked ? 7 : 4, { fill: "#fff" });
    const tip = document.createElementNS(NS, "title"); tip.textContent = n; g.append(tip); g.dataset.n = n;
  }
  for (const [n, x, y, end] of labels) add("text", { x, y, class: end ? "end" : "" }, n);
}
function showRoute(refit) {
  const t = now(), s = $("sum"); plan = L.plan(t); picked = null; $("pick").hidden = true;
  $("map").classList.toggle("dark", t.opts.night);
  s.replaceChildren(mk("span", "trip", t.to ? `${t.from} to ${t.to}` : `Starting at ${t.from}`));
  if (plan.route) { const r = plan.route; s.append(mk("b", "", `${L.mins(r.minutes)} min`), mk("b", "", `${Math.round(r.metres)} m`));
    const x = Math.round(r.metres) - Math.round(plan.shortest.metres); s.append(mk("span", "", x > 0 ? `${x} m longer than the shortest walk` : "as short as it gets")); }
  else if (plan.kind === "none") s.append(mk("b", "", "No route without stairs"));
  if (refit) { const ids = plan.route ? [...plan.route.path, ...plan.shortest.path] : plan.shortest ? plan.shortest.path : N.map(n => n.id); fit(ids, Math.min(90, svg.clientWidth * .16)); }
  paint();
}
function choose(n) {
  picked = n; const box = $("pick"), set = key => { const t = P.copyTrip(now()); t[key] = n;
    turns.push({ text: key === "from" ? `I'm at ${n}` : `Take me to ${n}`, marks: [{ start: key === "from" ? 7 : 11, end: (key === "from" ? 7 : 11) + n.length, key }], notes: [], by: "map", trip: t }); draw(true); };
  const a = mk("button", "", "Start here"), b = mk("button", "", "Go here"), c = mk("button", "", "Close");
  a.onclick = () => set("from"); b.onclick = () => set("to"); c.onclick = () => { picked = null; box.hidden = true; paint(); };
  box.replaceChildren(mk("b", "", n), a, b, c); box.hidden = false; paint();
}
const zoomBy = (k, x = svg.clientWidth / 2, y = svg.clientHeight / 2) => { const next = Math.min(8, Math.max(.15, scale * k)), dx = x - svg.clientWidth / 2, dy = y - svg.clientHeight / 2;
  cx += dx / scale - dx / next; cy += dy / scale - dy / next; scale = next; paint(); };
$("zin").onclick = () => zoomBy(1.5); $("zout").onclick = () => zoomBy(1 / 1.5); $("zall").onclick = () => { fit(N.map(n => n.id), 30); paint(); };
svg.addEventListener("wheel", e => { e.preventDefault(); zoomBy(Math.exp(-e.deltaY * .0015), e.offsetX, e.offsetY); }, { passive: false });
const nearest = (x, y) => { let best = null, bd = 24;
  for (const n of P.NAMES) { const [a, b] = px(XY[L.idOf[n]]), d = Math.hypot(a - x, b - y); if (d < bd) { bd = d; best = n; } } return best; };
const down = new Map(); let moved = 0, target = null;
svg.addEventListener("pointerdown", e => { if (!down.size) { moved = 0; target = nearest(e.offsetX, e.offsetY); } down.set(e.pointerId, [e.clientX, e.clientY]); svg.setPointerCapture(e.pointerId); });
svg.addEventListener("pointermove", e => {
  const p = down.get(e.pointerId); if (!p) return;
  const q = [e.clientX, e.clientY], other = [...down].find(([id]) => id !== e.pointerId);
  moved += Math.hypot(q[0] - p[0], q[1] - p[1]); if (moved < 5) return;
  down.set(e.pointerId, q);
  if (other) { const o = other[1], r = svg.getBoundingClientRect(), d = Math.hypot(p[0] - o[0], p[1] - o[1]); if (d > 1) zoomBy(Math.hypot(q[0] - o[0], q[1] - o[1]) / d, (q[0] + o[0]) / 2 - r.left, (q[1] + o[1]) / 2 - r.top); }
  else { cx -= (q[0] - p[0]) / scale; cy -= (q[1] - p[1]) / scale; paint(); }
});
svg.addEventListener("pointerup", e => { down.delete(e.pointerId); if (moved < 5 && target) choose(target); target = null; });
svg.addEventListener("pointercancel", e => { down.delete(e.pointerId); target = null; });
const sized = new ResizeObserver(() => showRoute(true)); 

// ---------- start on a worked example, or where the reader left off
function start(d) {
  if (d && Array.isArray(d.turns) && d.turns.length) { turns = d.turns; $("q").value = d.q || ""; }
  else { const { marks, notes, ...trip } = P.readWithRules(EXAMPLE, P.freshTrip()); turns = [{ text: EXAMPLE, marks, notes, by: "example", trip }]; }
  draw(true); sized.observe(svg);
}
start();
}
loadCampus().then(([core, data]) => runPage(makePlanner(core, data))).catch(e => {
  console.error(e);
  document.getElementById("log").textContent = "The map couldn't load from the campus-astar repo. Check your internet connection and reload the page.";
});
