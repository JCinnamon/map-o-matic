# Tests

These scripts check that the main features of Map-O-Matic still work. They are not part of the app, and nothing in `index.html` uses them.

They need [Node.js](https://nodejs.org) and an internet connection. Set up once, from this folder (the browsers are a large download, about 500 MB):

```bash
npm install
```

```bash
npx playwright install chromium firefox webkit
```

Run everything, which takes about two minutes:

```bash
npm test
```

Or run one browser, which is quicker:

```bash
node run.js chromium
```

Each check prints `ok` or `FAIL`. The tests use a copy of `index.html` held in memory and an empty browser profile, so your own projects are not touched.

What they cover: importing files, classes and legends, dot density, labels, the calculator and selections, clip and intersect, geocoding (with made-up answers), field data files, shared and duplicated projects, sending to Map Composer, PDF, and atlases in both styles.

What they don't cover: how things look, real phones, folder sync, live online searches, and the real Safari app (WebKit is its engine).
