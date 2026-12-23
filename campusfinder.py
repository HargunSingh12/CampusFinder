"""CampusFinder in the terminal: type where you're going and what you need, get a walking route.

    python campusfinder.py                                      chat; type "quit" to stop
    python campusfinder.py "I'm on crutches, get me to Leddy"   one answer

Needs Python 3.9 or newer and nothing to install. The A* search and the Windsor map are not copied here. They are
downloaded from the campus-astar repo on the first run and kept in a .campusfinder folder in your home folder, so later
runs work offline.
"""
from __future__ import annotations

import importlib
import json
import math
import re
import sys
import urllib.request
from pathlib import Path

# Pinned to one commit, so a later change in campus-astar can't break this script. The web page uses the same one.
COMMIT = "175d1698764ff1bcffa1b414d522019d5ae158e0"
SOURCE = f"https://raw.githubusercontent.com/HargunSingh12/campus-astar/{COMMIT}/"
CACHE = Path.home() / ".campusfinder" / COMMIT[:12]
FILES = ["campus_astar/__init__.py", "campus_astar/graph.py", "campus_astar/search.py", "demo_windsor/campus_demo.html"]

# Building names and what else people call them. Keep in step with PLACES in index.html.
PLACES = {
    "Leddy Library": ["leddy", "library", "the library"],
    "CAW Student Centre": ["caw", "student centre", "student center", "caw centre", "caw student center"],
    "Dillon Hall": ["dillon"],
    "Memorial Hall": ["memorial"],
    "Chrysler Hall Tower": ["chrysler", "chrysler hall", "chrysler tower"],
    "Chrysler Hall North": ["chrysler north"],
    "Chrysler Hall South": ["chrysler south"],
    "Essex Hall": ["essex"],
    "Essex Centre of Research": ["core", "essex core", "essex research"],
    "Erie Hall": ["erie"],
    "Lambton Tower": ["lambton"],
    "Biology Building": ["biology", "bio building"],
    "Toldo Health Education Centre": ["toldo", "nursing", "nursing building", "toldo health"],
    "O’Neil Medical Education Centre": ["o'neil", "oneil", "medical building", "medical education", "med school"],
    "Odette School of Business": ["odette", "business school", "business building", "odette building"],
    "Odette House": [],
    "Centre for Engineering Innovation": ["cei", "engineering", "engineering building", "center for engineering innovation"],
    "Joyce Innovation and Entrepreneurship Centre": ["joyce", "joyce centre", "entrepreneurship centre", "epicentre"],
    "Leonard & Dorothy Neal Education Building": ["neal", "education building", "neal education", "faculty of education"],
    "Ianni Law Building": ["law", "law school", "law building", "ianni", "ianni law"],
    "Jackman Dramatic Art Centre": ["jackman", "drama building", "dramatic art"],
    "Computer Centre": ["computer center", "it services", "it desk"],
    "Welcome Centre": ["welcome center"],
    "St. Denis Athletics and Recreation Centre": ["st denis", "st. denis", "gym", "the gym", "st denis centre"],
    "Vanier Hall": ["vanier"],
    "Laurier Hall": ["laurier"],
    "MacDonald Hall": ["macdonald"],
    "Cartier Hall": ["cartier"],
    "Alumni Hall": ["alumni"],
    "Assumption Hall": [],
    "Our Lady of the Assumption Catholic Church": ["assumption church", "church"],
    "Rosary Chapel": ["chapel"],
    "Canterbury Commons": ["canterbury"],
    "Canterbury College Administration": ["canterbury college"],
    "Geoffrey Fisher Hall": ["geoffrey fisher"],
    "Kerr House": ["kerr"],
    "Becket House": ["becket"],
    "Parker House": [],
    "Whitgift House": ["whitgift"],
    "Psychological Services and Research Centre": ["psychological services", "psych services"],
    "Energy Conversion Centre": ["energy conversion", "energy centre"],
    "Centre for Automotive Research and Education": ["automotive research"],
    "Freed-Orman Banquet & Conference Centre": ["freed orman", "freed-orman", "banquet hall", "conference centre"],
    "Central Receiving": [],
    "Lot 5": ["parking lot 5"],
}

# Names spelled differently in the map data
OSM_NAME = {
    "Joyce Innovation and Entrepreneurship Centre": "Joyce Innovation and Enterprenuership Center",
    "Computer Centre": "Computer Centre - IT Services",
    "Canterbury College Administration": "Cantebury College Administration",
}

# Walking speeds in metres per minute. Estimates, not measurements.
SPEED = {"normal": 80, "hurry": 95, "slow": 60, "crutches": 48, "wheelchair": 65}
HOW = {"normal": "at a normal pace", "hurry": "walking fast", "slow": "at a slow pace",
       "crutches": "on crutches", "wheelchair": "in a wheelchair"}
LABELS = {"avoid_stairs": "no stairs", "dry": "stay dry", "night": "lit paths", "crowd": "avoid crowds", "hills": "count hills"}
STEEP = 8.33  # per cent, the usual 1:12 ramp limit
# Buildings assumed to be busy at class change. Crowding fades with distance (90 m radius).
HUBS = ["CAW Student Centre", "Leddy Library", "Odette School of Business", "Toldo Health Education Centre",
        "Chrysler Hall Tower", "Erie Hall", "Dillon Hall", "Centre for Engineering Innovation"]


def new_trip(start: str = "CAW Student Centre") -> dict:
    return {"from": start, "to": None, "opts": dict.fromkeys(LABELS, False), "pace": "normal", "minutes": None}


# ----------------------------------------------------------------------------- reading the sentence
ALIASES = sorted(((a, name) for name, others in PLACES.items() for a in [name.lower().replace("’", "'"), *others]),
                 key=lambda pair: -len(pair[0]))
FUZZY = [(a, name) for a, name in ALIASES if re.fullmatch(r"[a-z]{5,}", a)]
COMMON = {"center", "centre", "class", "building", "would", "could", "there", "where", "their"}

# (settings turned on, settings turned off, pace, words that trigger it)
CUES = [
    (["avoid_stairs"], [], "wheelchair", r"\b(power )?wheel ?chair\b|\bmobility scooter\b"),
    (["avoid_stairs"], [], "crutches", r"\bcrutch(es)?\b"),
    (["avoid_stairs"], [], "slow", r"\b(walking boot|(broken|broke|sprained|twisted|hurt|injured|bad|sore)( my| a| an)? "
     r"(leg|ankle|foot|knee|hip|toe)|(leg|ankle|foot|knee|hip) (hurts|is (broken|sprained|hurt|sore))|"
     r"using a (cane|walker)|with (a|my) (cane|walker))\b"),
    (["avoid_stairs"], [], None, r"\b(stroller|pram|suitcase|luggage|trolley|hand cart)\b"),
    (["avoid_stairs"], [], None, r"\b((no|avoid|without|hate|skip|can't (do|use|climb|take|manage)|"
     r"cannot (do|use|climb|take|manage)) (any |the |using )?(stairs|steps)|step[- ]free|accessible|ramps?)\b"),
    ([], ["avoid_stairs"], None, r"\b(stairs|steps) (are|is) (fine|ok|okay|good)\b|\bdon't mind (the )?(stairs|steps)\b"),
    (["dry"], [], None, r"\b(rain(ing|y|s)?|pouring|drizzl(e|ing)|snow(ing|y|s)?|storm(ing|y)?|soaked|get wet|stay dry|umbrella|sleet)\b"),
    (["night"], [], None, r"\b(at night|night|tonight|midnight|dark|after sunset|evening|well[- ]lit|lit|"
     r"(7|8|9|10|11) ?p\.?m\.?|walking alone|unsafe|feel safe)\b"),
    (["crowd"], [], None, r"\b(crowd(s|ed)?|busy (paths?|walkways?|areas?|places?)|too many people|quiet(er)?|"
     r"anxious|anxiety|between classes|away from people)\b"),
    (["hills"], [], None, r"\b(fastest|quickest|asap|as fast as possible|hills?|hilly|uphill)\b"),
    ([], [], "hurry", r"\b(in a (hurry|rush)|running late|i'm late|im late|late for|hurry|rushing|run there)\b"),
    ([], [], "slow", r"\b(slowly|slow walker|take it easy|no rush|with my (grandma|grandmother|grandpa|grandfather|toddler))\b"),
]
NOT_BEFORE = re.compile(r"\b(not|isn't|isnt|no longer|never|stopped|don't mind( the)?|doesn't matter if it's|wasn't|aren't)( \w+){0,2} \Z")
NOT_AFTER = re.compile(r" (has |is |'s )?(stopped|over|gone|ended|cleared|fine|okay|ok)\b")
NUMBERS = {"two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
           "twelve": 12, "fifteen": 15, "twenty": 20, "thirty": 30}


def one_edit_apart(a: str, b: str) -> bool:
    """True if one inserted, deleted, replaced or swapped letter turns a into b."""
    if abs(len(a) - len(b)) > 1 or a[0] != b[0]:
        return False
    i = 0
    while i < min(len(a), len(b)) and a[i] == b[i]:
        i += 1
    x, y = a[i:], b[i:]
    return x[1:] == y[1:] or x[1:] == y or x == y[1:] or (len(x) > 1 and x[:2] == y[:2][::-1] and x[2:] == y[2:])


def find_places(s: str) -> list[tuple[int, int, str]]:
    hits: list[tuple[int, int, str]] = []

    def free(a: int, b: int) -> bool:
        return all(b <= start or a >= end for start, end, _ in hits)

    for alias, name in ALIASES:
        for m in re.finditer(rf"(?<![a-z0-9]){re.escape(alias)}(?![a-z0-9])", s):
            if free(*m.span()):
                hits.append((*m.span(), name))
    for m in re.finditer(r"[a-z]{5,}", s):
        if m[0] not in COMMON and free(*m.span()):
            name = next((n for a, n in FUZZY if one_edit_apart(m[0], a)), None)
            if name:
                hits.append((*m.span(), name))
    return sorted(hits)


def read(text: str, previous: dict) -> tuple[dict, bool]:
    """Return the trip after this message, and whether anything in the message was understood."""
    s = text.lower().replace("’", "'").replace("‘", "'")
    fresh = re.search(r"\b(start over|new trip|reset|forget (that|it|all that))\b", s)
    trip = new_trip(previous["from"]) if fresh else {**previous, "opts": dict(previous["opts"])}
    used: list[tuple[int, int]] = []

    # Places: the words just before a name say whether it is the start or the destination.
    start = goal = None
    loose, hits = [], find_places(s)
    for i, hit in enumerate(hits):
        near = re.sub(r"\b(the|my|a)\s+\Z", "", s[hits[i - 1][1] if i else 0:hit[0]])
        if re.search(r"\b(class|lecture|exam|meeting|lab|midterm|tutorial)( is| starts)?( \w+){0,3} (in|at)\s*\Z", near):
            goal = hit
        elif (re.search(r"\b(from|at|in|leaving|left|outside|near|beside|inside|leave|am|i'm)\s*\Z", near)
              and not re.search(r"\b(be|arrive|meet\w*)( \w+){0,2} (at|in)\s*\Z", near)):
            start = hit
        elif re.search(r"\b(to|reach|find|towards?|into|for|visit|be at|be in|arrive at|arrive in|where's|where is)\s*\Z", near):
            goal = hit
        else:
            loose.append(hit)
    for hit in loose:
        if not start and not goal and len(hits) > 1 and hit == hits[0]:
            start = hit
        elif not goal:
            goal = hit
        elif not start:
            start = hit
    for key, hit in (("from", start), ("to", goal)):
        if hit:
            trip[key] = hit[2]
            used.append(hit[:2])

    pace = None
    for turn_on, turn_off, cue_pace, pattern in CUES:
        for m in re.finditer(pattern, s):
            a, b = m.span()
            if any(a < end and b > begin for begin, end in used):
                continue
            negated = not turn_off and bool(NOT_BEFORE.search(s[:a]) or NOT_AFTER.match(s[b:]))
            for key in turn_on:
                trip["opts"][key] = not negated
            for key in turn_off:
                trip["opts"][key] = False
            if cue_pace and negated and trip["pace"] == cue_pace:
                trip["pace"] = "normal"
            elif cue_pace and not negated and (pace is None or cue_pace == "wheelchair"):
                pace = cue_pace
            used.append((a, b))
    if pace and not (pace in ("hurry", "slow") and trip["pace"] in ("crutches", "wheelchair")):
        trip["pace"] = pace

    m = re.search(rf"\b(\d{{1,3}}|{'|'.join(NUMBERS)}) ?(min(ute)?s?)\b", s)
    if m:
        trip["minutes"] = max(1, NUMBERS.get(m[1]) or int(m[1]))
    elif m := re.search(r"\bhalf an hour\b|\bquarter of an hour\b", s):
        trip["minutes"] = 30 if m[0].startswith("half") else 15
    return trip, bool(used or m or fresh)


# ----------------------------------------------------------------------------- the map and A*, from campus-astar
class Campus:
    def __init__(self) -> None:
        self._download()
        sys.path.insert(0, str(CACHE))
        self.lib = importlib.import_module("campus_astar.search")
        graph = importlib.import_module("campus_astar.graph")
        html = (CACHE / "demo_windsor/campus_demo.html").read_text(encoding="utf-8")
        data, _ = json.JSONDecoder().raw_decode(html, html.index('{"nodes"'))

        self.graph = G = graph.CampusGraph()
        for n in data["nodes"]:
            G.add_node(n["id"], n["lat"], n["lon"], n.get("name"))
        by_name = {name: node for node, name in G.names.items()}
        self.node = {name: by_name[OSM_NAME.get(name, name)] for name in PLACES}
        hubs = [G.coords[self.node[h]] for h in HUBS]
        for e in data["edges"]:
            (a, b), (c, d) = G.coords[e["u"]], G.coords[e["v"]]
            away = min(graph.haversine_m((a + c) / 2, (b + d) / 2, *hub) for hub in hubs)
            G.add_edge(e["u"], e["v"], e["len"], bidirectional=False, stairs=e["stairs"], lit=e["lit"], covered=e["covered"],
                       slope_pct=e["slope"], rise_m=e["rise"], crowd=math.exp(-away ** 2 / (2 * 90 ** 2)))

    @staticmethod
    def _download() -> None:
        missing = [f for f in FILES if not (CACHE / f).exists()]
        if missing:
            print("Getting the map and A* code from campus-astar (first run only)...")
        for name in missing:
            with urllib.request.urlopen(SOURCE + name, timeout=30) as reply:
                body = reply.read()
            target = CACHE / name
            target.parent.mkdir(parents=True, exist_ok=True)
            part = target.with_name(target.name + ".part")   # so a cut-off download is never mistaken for a whole file
            part.write_bytes(body)
            part.replace(target)

    def route(self, trip: dict, opts: dict, cost) -> dict | None:
        found = self.lib.astar(self.graph, self.node[trip["from"]], self.node[trip["to"]], cost)
        if not found.found:
            return None
        edges = [min((e for e in self.graph.adj[u] if e.to == v), key=cost) for u, v in zip(found.path, found.path[1:])]

        def metres(test) -> float:
            return sum(e.length_m for e in edges if test(e))

        return {"path": found.path, "edges": edges, "metres": found.length_m, "checked": found.expanded,
                "minutes": sum(self.lib.edge_minutes(e, SPEED[trip["pace"]], opts["hills"], opts["crowd"]) for e in edges),
                "stairs": sum(e.stairs and not (i and edges[i - 1].stairs) for i, e in enumerate(edges)),
                "steep": metres(lambda e: not e.stairs and e.slope_pct > STEEP), "unlit": metres(lambda e: not e.lit),
                "covered": metres(lambda e: e.covered), "busy": metres(lambda e: e.crowd > 0.5)}

    def plan(self, trip: dict) -> tuple[dict | None, dict, bool]:
        """Return (route, shortest walk, whether steep slopes had to be allowed)."""
        profile, opts = self.lib.make_profile, trip["opts"]
        plain = dict.fromkeys(LABELS, False)
        shortest = self.route(trip, plain, profile())
        route = self.route(trip, opts, profile(**opts))
        if route or not opts["avoid_stairs"]:
            return route, shortest, False
        base = profile(**{**opts, "avoid_stairs": False})     # second try: still no stairs, steep slopes count 5x

        def cost(e) -> float:
            return math.inf if e.stairs else base(e) * (5 if e.slope_pct > STEEP else 1)

        cost.h_scale = base.h_scale
        route = self.route(trip, opts, cost)
        return route, shortest, route is not None

    def steps(self, route: dict) -> list[str]:
        """Compass directions. The map has no path names, so each step is a direction and a distance."""
        points = [self.graph.coords[n] for n in route["path"]]
        legs: list[list] = []                                 # [east m, north m, metres walked, has stairs]
        for (a, b), (c, d), e in zip(points, points[1:], route["edges"]):
            east, north = (d - b) * math.cos(math.radians(a)) * 111320, (c - a) * 111320
            if legs:
                last = legs[-1]
                turn = abs((math.degrees(math.atan2(east, north) - math.atan2(last[0], last[1])) + 180) % 360 - 180)
                if turn < 35 or last[2] < 12 or e.length_m < 12:
                    legs[-1] = [last[0] + east, last[1] + north, last[2] + e.length_m, last[3] or e.stairs]
                    continue
            legs.append([east, north, e.length_m, e.stairs])
        names = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"]
        return [f"{names[round(math.degrees(math.atan2(x, y)) / 45) % 8]} for {metres:.0f} m{' (stairs)' if stairs else ''}"
                for x, y, metres, stairs in legs]


# ----------------------------------------------------------------------------- the answer
def join(parts: list[str]) -> str:
    return parts[0] if len(parts) == 1 else f"{', '.join(parts[:-1])} and {parts[-1]}"


def answer(campus: Campus, trip: dict) -> str:
    """Every number here is measured on the route that A* found."""
    if not trip["to"]:
        return "Where would you like to go? Type \"places\" to see the buildings I know."
    if trip["from"] == trip["to"]:
        return f"That's where you're starting. Your start is set to {trip['from']}."
    r, s, relaxed = campus.plan(trip)
    if r is None:
        return (f"I can't find a route without stairs to {trip['to']}. The building may have an accessible entrance that isn't "
                "mapped, so check with the university.")
    o, minutes = trip["opts"], max(1, math.ceil(r["minutes"] - 1e-9))
    lines = [f"{trip['from']} to {trip['to']}", f"{minutes} min, {r['metres']:.0f} m, {HOW[trip['pace']]}"]
    settings = [label for key, label in LABELS.items() if o[key]]
    lines += [f"Settings: {', '.join(settings) or 'shortest walk'}", ""]
    if relaxed:
        lines.append(f"Careful: no route avoids both stairs and steep slopes. This one has no stairs, but about "
                     f"{r['steep']:.0f} m of it is marked steeper than a standard ramp.")
    if trip["minutes"]:
        spare = trip["minutes"] - minutes
        lines.append(f"You have {trip['minutes']} min, so " + (f"you'd be about {-spare} min late." if spare < 0 else
                     f"you'll make it with about {spare} to spare." if spare else "you'll make it, just."))
    if r["path"] == s["path"]:
        lines.append("This is also the shortest walk.")
    else:
        why = []
        if o["avoid_stairs"] and s["stairs"]:
            why.append("a flight of stairs" if s["stairs"] == 1 else f"{s['stairs']} sets of stairs")
        if o["avoid_stairs"] and not relaxed and s["steep"]:
            why.append(f"{s['steep']:.0f} m of steep slope")
        for key, amount, words in (("night", s["unlit"] - r["unlit"], "more without lights"),
                                   ("crowd", s["busy"] - r["busy"], "more on busy walkways"),
                                   ("dry", r["covered"] - s["covered"], "less cover")):
            if o[key] and amount > 1:
                why.append(f"{amount:.0f} m {words}")
        extra = round(r["metres"]) - round(s["metres"])
        lines.append((f"It's {extra} m longer than" if extra > 0 else "It's about as long as") + " the shortest walk"
                     + (f", which has {join(why)}." if why else "."))
    if o["dry"]:
        lines.append(f"{r['covered']:.0f} m of it is under cover." if r["covered"] > 1 else "None of it is under cover.")
    if o["night"]:
        lines.append(f"{r['unlit']:.0f} m of it is marked as unlit." if r["unlit"] > 1 else "No part of it is marked as unlit.")
    lines += ["", *(f"  {i}. Head {step}" for i, step in enumerate(campus.steps(r), 1)),
              "", f"A* checked {r['checked']} of {campus.graph.n_nodes} map points. Walking speeds are estimates."]
    return "\n".join(lines)


def reply(campus: Campus, text: str, trip: dict) -> tuple[str, dict]:
    if text.strip().lower() in ("places", "buildings", "help"):
        return "I know these buildings:\n  " + "\n  ".join(sorted(PLACES)), trip
    trip, understood = read(text, trip)
    if not understood:
        return "I didn't recognise a building or a need in that. Try something like: Dillon to Odette, no stairs", trip
    return answer(campus, trip), trip


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")              # older Windows consoles can't show every character
    try:
        campus = Campus()
    except OSError as error:
        print(f"Couldn't get the map from campus-astar: {error}\nCheck your internet connection and try again.", file=sys.stderr)
        return 1
    trip = new_trip()
    if len(sys.argv) > 1:
        print(reply(campus, " ".join(sys.argv[1:]), trip)[0])
        return 0
    print("CampusFinder. Say where you're going and what you need, for example:\n"
          "  I'm on crutches and it's raining, get me to Leddy\n"
          'Type "places" for the buildings, "start over" for a new trip, or "quit" to stop.')
    while True:
        try:
            text = input("\n> ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            return 0
        if text.lower() in ("quit", "exit", "q"):
            return 0
        if text:
            message, trip = reply(campus, text, trip)
            print("\n" + message)


if __name__ == "__main__":
    sys.exit(main())
