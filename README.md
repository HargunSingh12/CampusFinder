# CampusFinder

Type a sentence such as "I'm on crutches and it's raining, get me to Leddy". CampusFinder works out what you need, finds
a walking route across the University of Windsor and explains the trade-off.

## Run it in the terminal

Needs Python 3.9 or newer and nothing else to install.

```
python campusfinder.py
python campusfinder.py "I use a wheelchair, Dillon to the law building"
```

The first line starts a chat, the second gives one answer. In the chat, type `places` for the buildings, `start over` for
a new trip or `quit` to stop. The first run needs internet. After that it works offline.

## Run it in the browser

Open `index.html`. It draws the route on a map. It needs an internet connection each time.

The browser code is in `campusfinder.js` and the look is in `style.css`. `index.html` only holds the page layout and
loads those two files, so keep all three in the same folder.

## How it works

1. **Reader.** The sentence becomes settings: start, destination, no stairs, stay dry, lit paths, avoid crowds, count
   hills, pace and minutes available. A rule-based reader does the reading in both
   versions.
2. **Planner.** A* finds the cheapest route for those settings. The reader never picks the route.
3. **Answer.** Every number in the reply is measured on the route that was found.

## Code from campus-astar

The A* search and the Windsor map are not copied into this repo. Both versions load them from
[campus-astar](https://github.com/HargunSingh12/campus-astar), pinned to one commit (see `SOURCE` in `campusfinder.py` and `campusfinder.js`). The
terminal version keeps the downloaded files in a `.campusfinder` folder in your home folder.

- `campus_astar/search.py` and `graph.py`: A*, path costs and walking times, used in the terminal
- `campus_astar/demo_core.js`: the same in JavaScript, used in the browser
- `demo_windsor/campus_demo.html`: the walking network, taken from the data inside that demo

That repo has to stay public for CampusFinder to work. Map data © OpenStreetMap contributors (ODbL).

## Limits

- Steepness comes from coarse elevation data, so short slopes can be wrong. If no route avoids both stairs and steep
  slopes, the page offers one without stairs and warns about the slope.
- Paths with no lighting tag in OpenStreetMap count as lit.
- Crowding and walking speeds are estimates.
- Check with the university before relying on a step-free route.
