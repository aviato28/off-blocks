# Off Blocks — gameplay prototype

Grey-box browser prototype to test whether the core loop is fun before any engine work.
Three IndiGo turns at VOBL stands 20–22 sharing one pool of GSE. No art, sample data.

- `sim.js` — pure turnaround simulation (no DOM). Same seed, same game.
- `index.html` — touch UI and 2D apron renderer.
- `sim.test.js` — determinism and sequencing checks, plus bots that report difficulty: `node prototype/sim.test.js`

Run locally: `python3 -m http.server -d prototype` and open http://localhost:8000.
