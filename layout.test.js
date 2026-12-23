const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const layout = require("./media/layout.js");

const { graphLayout, erLayout, nearestNode, transitionRect, openCamera, fitCamera, zoomAt } = layout;
const DIRECTIONS = ["left", "right", "up", "down"];

const column = (name, extra = {}) => ({ name, type: "INTEGER", pk: false, fk: false, ...extra });
const table = (name, columns = [column("id", { pk: true })]) => ({ name, columns, unreadable: false });
const link = (from, to, index = 0, extra = {}) => ({
  id: `${from}>${to}#${index}`,
  from,
  to,
  toKind: "table",
  pairs: [{ from: "ref", to: "id" }],
  childMark: "zero-many",
  parentMark: "one",
  problem: null,
  warning: null,
  onUpdate: "NO ACTION",
  onDelete: "CASCADE",
  sentences: [`Each row in ${from} belongs to exactly one row in ${to}.`],
  ...extra,
});
const lost = (from, to) => link(from, to, 0, { toKind: "missing", parentMark: null, problem: `Table "${to}" is missing.` });
const pad = (i) => String(i).padStart(3, "0");
const many = (count, prefix) => Array.from({ length: count }, (_, i) => `${prefix}${pad(i)}`);

const chain = () => {
  const names = many(12, "chain");
  return { tables: names.map((n) => table(n)), relationships: names.slice(1).map((n, i) => link(n, names[i])) };
};
const ring = () => {
  const names = many(14, "ring");
  return {
    tables: names.map((n) => table(n)),
    relationships: names.map((n, i) => link(n, names[(i + 1) % names.length])),
  };
};
const hub = () => {
  const names = many(300, "leaf");
  return { tables: ["hub", ...names].map((n) => table(n)), relationships: names.map((n) => link(n, "hub")) };
};
const groups = () => {
  const parts = [chain(), ring()];
  const singles = many(9, "alone");
  return {
    tables: [...parts.flatMap((p) => p.tables), ...singles.map((n) => table(n)), table("selfish")],
    relationships: [...parts.flatMap((p) => p.relationships), link("selfish", "selfish"), lost("chain003", "ghost")],
  };
};
const large = (count = 500, keys = 1000) => {
  const names = many(count, "t");
  let seed = 7;
  const next = (limit) => {
    seed = (seed * 48271) % 2147483647;
    return seed % limit;
  };
  return {
    tables: names.map((n) => table(n)),
    relationships: Array.from({ length: keys }, (_, i) => link(names[next(count)], names[next(count)], i)),
  };
};
const fixtures = { chain, ring, hub, groups, large };

const overlaps = (a, b) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const assertApart = (rects, label) => {
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      assert.ok(!overlaps(rects[i], rects[j]), `${label}: ${JSON.stringify([rects[i], rects[j]])}`);
    }
  }
};
const shuffled = (items) => items.map((item, i) => [(i * 7919) % 1009, item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
const box = (diagram, name) => diagram.boxes.find((b) => b.name === name);

test("19: nothing overlaps at either level in any fixture", () => {
  for (const [label, build] of Object.entries(fixtures)) {
    const model = build();
    const graph = graphLayout(model);
    assert.equal(graph.nodes.length >= Math.min(model.tables.length, 500), true);
    assertApart(graph.nodes, label);
    for (const { name } of model.tables.slice(0, 40)) {
      assertApart(erLayout(model, name, { allNeighbors: true }).boxes, `${label} ${name}`);
    }
  }
});

test("20: table and key order never changes a position", () => {
  for (const [label, build] of Object.entries(fixtures)) {
    const model = build();
    const other = { tables: shuffled(model.tables), relationships: shuffled(model.relationships) };
    assert.deepEqual(graphLayout(other), graphLayout(model), label);
    const name = model.tables[0].name;
    assert.deepEqual(erLayout(other, name), erLayout(model, name), label);
  }
});

test("21: the graph places 500 nodes, most related first, and counts the rest", () => {
  const names = many(501, "t");
  const model = {
    tables: names.map((n) => table(n)),
    relationships: [link("t500", "t499"), link("t500", "t498"), lost("t497", "ghost"), link("t001", "t001")],
  };
  const graph = graphLayout(model);
  const placed = new Set(graph.nodes.map((n) => n.name));
  assert.equal(placed.size, 500);
  for (const name of ["t500", "t499", "t498", "t497", "t001", "t000"]) assert.ok(placed.has(name), name);
  assert.ok(!placed.has("t496"));
  assert.ok(!placed.has("ghost"));
  assert.deepEqual(graph.hidden, { tables: 1, missing: 1, relationships: 1 });

  const roomy = graphLayout({ ...model, tables: model.tables.filter((t) => !["t002", "t003"].includes(t.name)) });
  assert.ok(roomy.nodes.some((n) => n.name === "ghost" && n.kind === "missing"));
  assert.deepEqual(roomy.hidden, { tables: 0, missing: 0, relationships: 0 });
});

test("22: unlinked and self-linked tables share one separate labeled group", () => {
  const graph = graphLayout(groups());
  const unlinked = graph.nodes.filter((n) => n.unlinked);
  assert.deepEqual(unlinked.map((n) => n.name).sort(), [...many(9, "alone"), "selfish"].sort());
  assert.equal(graph.group.label, "No relationships (10)");
  assert.ok(graph.nodes.filter((n) => !n.unlinked).every((n) => !overlaps(n, graph.group)));
  assert.ok(unlinked.every((n) => overlaps(n, graph.group)));
  const selfish = graph.nodes.find((n) => n.name === "selfish");
  assert.equal(selfish.count, 1);
  assert.equal(selfish.loop, true);
});

test("22: a group cut by the limit says how many are shown", () => {
  const linked = many(488, "linked");
  const model = {
    tables: [...linked, ...many(312, "single")].map((n) => table(n)),
    relationships: linked.slice(1).map((n) => link(n, linked[0])),
  };
  assert.equal(graphLayout(model).group.label, "No relationships (12 of 312 shown)");
});

test("23: referenced tables are left, referencing tables right, and both ways once on the left", () => {
  const model = {
    tables: ["mid", "target", "source", "both"].map((n) => table(n)),
    relationships: [link("mid", "target"), link("source", "mid"), link("mid", "both"), link("both", "mid")],
  };
  const diagram = erLayout(model, "mid");
  const chosen = box(diagram, "mid");
  assert.equal(diagram.boxes.length, 4);
  for (const name of ["target", "both"]) assert.ok(box(diagram, name).x + box(diagram, name).width < chosen.x);
  assert.ok(box(diagram, "source").x > chosen.x + chosen.width);
  assert.equal(diagram.lines.filter((l) => l.neighbor === "both").length, 2);
});

test("24: 24 of 25 neighbors show first, by name", () => {
  const names = many(25, "n");
  const model = { tables: ["mid", ...names].map((n) => table(n)), relationships: names.map((n) => link(n, "mid")) };
  const first = erLayout(model, "mid");
  assert.deepEqual(
    first.boxes.filter((b) => !b.chosen).map((b) => b.name),
    names.slice(0, 24),
  );
  assert.equal(first.neighborCount, 25);
  assert.equal(first.hiddenNeighbors, 1);
  assert.equal(first.lines.length, 24);
  const all = erLayout(model, "mid", { allNeighbors: true });
  assert.equal(all.boxes.length, 26);
  assert.equal(all.hiddenNeighbors, 0);
});

test("25: long tables are cut without hiding a key column", () => {
  const plain = (count) => many(count, "c").map((n) => column(n));
  const ordinary = { tables: [table("wide", plain(41))], relationships: [] };
  assert.equal(box(erLayout(ordinary, "wide"), "wide").rows.length, 40);
  assert.equal(erLayout(ordinary, "wide").hiddenColumns, 1);
  assert.equal(box(erLayout(ordinary, "wide", { allColumns: true }), "wide").rows.length, 41);

  const late = [...plain(45).slice(0, 40), column("ref", { fk: true }), ...plain(45).slice(40)];
  const model = {
    tables: [table("wide", late), table("near", [column("id", { pk: true }), ...plain(12), column("ref", { fk: true })])],
    relationships: [link("wide", "near")],
  };
  const diagram = erLayout(model, "wide");
  assert.ok(box(diagram, "wide").rows.some((r) => r.name === "ref"));
  const near = box(diagram, "near");
  assert.deepEqual(
    near.rows.map((r) => r.name),
    ["id", ...many(8, "c"), "ref"],
  );
  assert.equal(near.more, 4);
});

const crowded = () => {
  const names = many(24, "n");
  return {
    tables: ["mid", ...names, "multi"].map((n) => table(n)),
    relationships: [
      ...names.map((n) => link(n, "mid")),
      ...[0, 1, 2, 3, 4, 5].map((i) => link("mid", "multi", i)),
      ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => link("mid", "mid", i)),
    ],
  };
};

test("26: marks never touch each other or a box", () => {
  const diagram = erLayout(crowded(), "mid", { allNeighbors: true });
  assert.equal(diagram.lines.length, 40);
  const marks = diagram.lines.flatMap((l) => [l.childEnd.area, l.parentEnd.area]);
  assert.equal(marks.length, 80);
  assertApart(marks, "marks");
  for (const mark of marks) {
    for (const b of diagram.boxes) assert.ok(!overlaps(mark, b), JSON.stringify([mark, b.name]));
  }
});

const SAMPLES = 60;
const sample = (line) => {
  const [a, b] = [line.childEnd, line.parentEnd].sort((p, q) => p.x - q.x);
  const [ax, bx] = [a.x + layout.STUB, b.x - layout.STUB];
  const middle = (ax + bx) / 2;
  return Array.from({ length: SAMPLES + 1 }, (_, i) => {
    const t = i / SAMPLES;
    const [w0, w1, w2, w3] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t ** 2 * (1 - t), t ** 3];
    return { x: w0 * ax + (w1 + w2) * middle + w3 * bx, y: (w0 + w1) * a.y + (w2 + w3) * b.y };
  });
};

test("27: lines to different neighbors do not cross", () => {
  const both = crowded();
  both.relationships.push(link("n003", "mid", 1), link("mid", "n005", 1), link("mid", "n009", 1));
  const { lines } = erLayout(both, "mid", { allNeighbors: true });
  const between = lines.filter((l) => l.neighbor !== null);
  const side = (l) => Math.sign(l.childEnd.x + l.parentEnd.x);
  for (const a of between) {
    assert.match(a.path, /^M[-\d. ]+H[-\d. ]+C[-\d. ]+H[-\d. ]+$/);
    for (const b of between) {
      if (a.neighbor === b.neighbor || side(a) !== side(b)) continue;
      const [first, second] = [sample(a), sample(b)];
      const signs = new Set(first.map((p, i) => Math.sign(p.y - second[i].y)));
      assert.equal(first.every((p, i) => p.x === second[i].x), true);
      assert.equal(signs.size, 1, `${a.id} crosses ${b.id}`);
      assert.ok(!signs.has(0));
    }
  }
});

test("28: a transition starts and ends on the exact rectangles", () => {
  const from = { x: 13.37, y: -4.2, width: 31.4, height: 9.9 };
  const to = { x: 402.123, y: 77.7, width: 300, height: 512.5 };
  assert.deepEqual(transitionRect(from, to, 0), from);
  assert.deepEqual(transitionRect(from, to, 1), to);
  const middle = transitionRect(from, to, 0.5);
  assert.ok(middle.width > from.width && middle.width < to.width);
});

test("29: arrows pick the nearest node that way, stop at the edge and reach every node", () => {
  const at = (name, x, y) => ({ name, x, y, width: 10, height: 10 });
  const cross = [at("center", 0, 0), at("near", 50, 5), at("far", 120, 0), at("above", 0, -60), at("below", 5, 70)];
  assert.equal(nearestNode(cross, "center", "right"), "near");
  assert.equal(nearestNode(cross, "center", "up"), "above");
  assert.equal(nearestNode(cross, "center", "down"), "below");
  assert.equal(nearestNode(cross, "center", "left"), "center");

  for (const [label, build] of Object.entries(fixtures)) {
    const { nodes } = graphLayout(build());
    for (const start of [nodes[0], nodes.at(-1)]) {
      const reached = new Set([start.name]);
      for (const name of reached) for (const direction of DIRECTIONS) reached.add(nearestNode(nodes, name, direction));
      assert.equal(reached.size, nodes.length, `${label} from ${start.name}`);
    }
  }
});

test("cameras: opening keeps text readable and centers on the chosen table when it cannot fit", () => {
  const view = { width: 800, height: 600 };
  const chosen = { x: -150, y: -100, width: 300, height: 200 };
  const small = openCamera({ x: -300, y: -200, width: 600, height: 400 }, chosen, view);
  assert.ok(small.scale <= 1 && small.scale >= 0.7);
  const huge = openCamera({ x: -900, y: -4000, width: 2000, height: 8000 }, chosen, view);
  assert.equal(huge.scale, 0.7);
  assert.equal(huge.x + 0 * huge.scale, 400);
  assert.equal(huge.y + 0 * huge.scale, 300);
});

test("cameras: zoom keeps the pointer's spot still and stays in range", () => {
  const camera = { x: 10, y: 20, scale: 1 };
  const next = zoomAt(camera, { x: 110, y: 220 }, 1.5, 0.1);
  assert.equal(next.scale, 1.5);
  assert.equal((110 - next.x) / next.scale, 100);
  assert.equal((220 - next.y) / next.scale, 200);
  assert.equal(zoomAt(camera, { x: 0, y: 0 }, 99, 0.1).scale, 2);
  assert.equal(zoomAt(camera, { x: 0, y: 0 }, 0.001, 0.1).scale, 0.1);
  assert.ok(fitCamera({ x: 0, y: 0, width: 90000, height: 100 }, { width: 800, height: 600 }).scale < 0.1);
});

const VIEW = { left: 0, top: 0, width: 800, height: 600 };
const PAGE_IDS =
  "file filemeta filter tables title subtitle schemaBtn relationsBtn queryBtn schema querybar sql run relations gridwrap grid status pager prev pageinfo next";
const HIDDEN_IDS = ["schemaBtn", "schema", "querybar", "relations", "pager"];

class FakeElement {
  constructor(tag, document) {
    Object.assign(this, { tag, document, childNodes: [], parentNode: null, listeners: [], attributes: new Map() });
    Object.assign(this, { className: "", hidden: false, dataset: {}, value: "", scrollTop: 0 });
    const names = () => new Set(this.className.split(" ").filter(Boolean));
    const write = (set) => (this.className = [...set].join(" "));
    this.classList = {
      contains: (name) => names().has(name),
      add: (name) => write(names().add(name)),
      remove: (name) => write([...names()].filter((other) => other !== name)),
      toggle: (name, on = !names().has(name)) => (on ? this.classList.add(name) : this.classList.remove(name)),
    };
  }
  get isConnected() {
    return this === this.document.body || Boolean(this.parentNode?.isConnected);
  }
  get textContent() {
    return this.childNodes.map((n) => (typeof n === "string" ? n : n.textContent)).join("");
  }
  set textContent(text) {
    this.replaceChildren(...(text ? [String(text)] : []));
  }
  setAttribute(name, value) {
    if (name === "class") this.className = String(value);
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  insert(nodes, atStart) {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      node.remove();
      node.parentNode = this;
    }
    this.childNodes = atStart ? [...nodes, ...this.childNodes] : [...this.childNodes, ...nodes];
  }
  append(...nodes) {
    this.insert(nodes, false);
  }
  prepend(...nodes) {
    this.insert(nodes, true);
  }
  replaceChildren(...nodes) {
    for (const child of this.childNodes) if (typeof child !== "string") child.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((n) => n !== this);
    this.parentNode = null;
  }
  contains(node) {
    for (let n = node; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  addEventListener(type, run, options) {
    this.listeners.push({ type, run, capture: options === true });
  }
  focus() {
    const previous = this.document.activeElement;
    if (previous === this) return;
    if (previous.isConnected) this.document.send(previous, "focusout", { relatedTarget: this });
    this.document.focused = this;
    this.document.send(this, "focusin");
  }
  getBoundingClientRect() {
    return VIEW;
  }
  setPointerCapture() {}
  getContext() {
    return { measureText: (text) => ({ width: text.length * 7 }) };
  }
  all(test) {
    return this.childNodes.flatMap((n) => (typeof n === "string" ? [] : [...(test(n) ? [n] : []), ...n.all(test)]));
  }
}

const openViewer = ({ reducedMotion = false } = {}) => {
  const document = new FakeElement("document");
  document.document = document;
  document.createElement = (tag) => new FakeElement(tag, document);
  document.createElementNS = (_ns, tag) => new FakeElement(tag, document);
  document.body = document.createElement("body");
  Object.defineProperty(document, "activeElement", {
    get: () => (document.focused?.isConnected ? document.focused : document.body),
  });
  document.send = (target, type, props = {}) => {
    const event = { type, target, preventDefault() {}, ...props };
    const ancestors = [];
    for (let n = target; n; n = n.parentNode) ancestors.push(n);
    if (!ancestors.includes(document)) ancestors.push(document);
    const run = (node, capture) =>
      node.listeners.filter((l) => l.type === type && l.capture === capture).forEach((l) => l.run(event));
    for (const node of [...ancestors].reverse()) run(node, true);
    for (const node of ancestors) run(node, false);
    if (type === "click") target.onclick?.(event);
  };
  const byId = new Map(
    PAGE_IDS.split(" ").map((id) => [id, Object.assign(document.createElement("div"), { hidden: HIDDEN_IDS.includes(id) })]),
  );
  document.body.append(...byId.values());
  document.getElementById = (id) => byId.get(id);
  document.querySelectorAll = () => byId.get("tables").all((n) => n.classList.contains("item"));
  let underPointer = null;
  document.elementFromPoint = () => underPointer;

  const posted = [];
  const frames = new Map();
  let frameId = 0;
  let receive;
  const context = {
    document,
    getComputedStyle: () => ({ fontFamily: "test" }),
    requestAnimationFrame: (run) => frames.set(++frameId, run) && frameId,
    cancelAnimationFrame: (id) => frames.delete(id),
    acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m), setState() {}, getState() {} }),
    matchMedia: () => ({ matches: reducedMotion }),
    addEventListener: (_type, run) => (receive = run),
  };
  context.window = context;
  vm.createContext(context);
  for (const file of ["layout.js", "diagram.js", "viewer.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "media", file), "utf8"), context, { filename: file });
  }

  const $ = (id) => byId.get(id);
  const relations = $("relations");
  const labeled = (name) => (n) => n.getAttribute("aria-label")?.split(",")[0] === name;
  const layers = () => relations.all((n) => n.classList.contains("rel-layer") && n.getAttribute("display") !== "none");
  const page = {
    $,
    posted,
    document,
    layers,
    reply: (data) => receive({ data }),
    send: document.send,
    key: (name, props) => document.send(document.activeElement, "keydown", { key: name, ...props }),
    byClass: (name) => relations.all((n) => n.classList.contains(name)),
    button: (text) => relations.all((n) => n.tag === "button" && n.textContent.startsWith(text))[0],
    find: (name) => layers().at(-1).all(labeled(name))[0],
    tick: (now) => {
      const waiting = [...frames.values()];
      frames.clear();
      waiting.forEach((run) => run(now));
    },
    isMoving: () => frames.size > 0,
    settle: () => {
      page.tick(0);
      page.tick(1000);
    },
    press: (target, { detail = 1, move = 0 } = {}) => {
      underPointer = target;
      const at = (offset) => ({ clientX: 100 + offset, clientY: 100, button: 0, buttons: 1, pointerId: 1 });
      document.send(target, "pointerdown", at(0));
      if (move) document.send(target, "pointermove", at(move));
      document.send(target, "pointerup", at(move));
      document.send(target, "click", { ...at(move), detail });
    },
    tables: (model, extra = []) =>
      page.reply({
        type: "tables",
        file: "sample.db",
        bytes: 1,
        tables: [...model.tables.map(({ name }) => ({ name, type: "table", count: 1 })), ...extra],
      }),
    rows: (name) => page.reply({ type: "page", table: name, offset: 0, pageSize: 200, columns: ["id"], rows: [[1]], meta: [] }),
    answer: (model) => page.reply({ type: "relations", request: posted.filter((m) => m.type === "relations").at(-1).request, ...model }),
    open: (model, extra) => {
      page.tables(model, extra);
      page.rows(model.tables[0].name);
      document.send($("relationsBtn"), "click");
      page.answer(model);
    },
  };
  return page;
};

const shop = () => ({
  tables: ["customers", "orders", "items", "products"].map((n) => table(n, [column("id", { pk: true }), column("ref", { fk: true })])),
  relationships: [link("orders", "customers"), link("items", "orders"), link("items", "products"), lost("products", "ghost")],
});
const cameraOf = (page) => page.layers().at(-1).getAttribute("transform");
const sidebarItem = (page, name) => page.$("tables").all((n) => n.dataset.name === name)[0];

test("30: Relations opens the graph with the current table marked and returns to its rows", () => {
  const page = openViewer();
  page.open(shop());
  assert.equal(page.$("relations").hidden, false);
  assert.equal(page.$("gridwrap").hidden, true);
  assert.equal(page.$("title").textContent, "Relations");
  assert.deepEqual(page.byClass("marked"), [page.find("customers")]);
  page.posted.length = 0;
  page.send(page.$("relationsBtn"), "click");
  assert.equal(page.$("relations").hidden, true);
  assert.equal(page.$("gridwrap").hidden, false);
  assert.equal(page.posted[0].type, "page");
  assert.equal(page.posted[0].table, "customers");
});

test("30: after a query, Relations marks nothing and returns to the first table", () => {
  const page = openViewer();
  page.tables(shop());
  page.$("sql").value = "SELECT 1";
  page.send(page.$("run"), "click");
  page.reply({ type: "query", ms: 1, changes: 0, columns: ["1"], rows: [[1]] });
  page.send(page.$("relationsBtn"), "click");
  page.answer(shop());
  assert.equal(page.byClass("marked").length, 0);
  page.send(page.$("relationsBtn"), "click");
  assert.equal(page.posted.filter((m) => m.type === "page").at(-1).table, "customers");
});

test("41: late and outdated replies never replace the current view", () => {
  const page = openViewer();
  page.open(shop());
  page.rows("customers");
  page.reply({ type: "schema", table: "customers", sql: "CREATE TABLE customers" });
  page.reply({ type: "query", ms: 1, changes: 0, columns: ["1"], rows: [[1]] });
  assert.equal(page.$("title").textContent, "Relations");
  for (const id of ["pager", "schemaBtn", "gridwrap"]) assert.equal(page.$(id).hidden, true, id);
  const { request } = page.posted.filter((m) => m.type === "relations").at(-1);
  page.send(page.$("relationsBtn"), "click");
  page.reply({ type: "relations", request, ...shop() });
  assert.equal(page.$("relations").hidden, true);
});

test("41: a failed read returns to the rows and keeps the error until the next action", () => {
  const page = openViewer();
  page.open(shop());
  page.tables(shop());
  page.answer({ error: "Could not read relationships: fabricated" });
  assert.equal(page.$("relations").hidden, true);
  page.rows("customers");
  assert.equal(page.$("status").textContent, "Could not read relationships: fabricated");
  page.send(sidebarItem(page, "orders"), "click");
  assert.equal(page.$("status").textContent, "");
});

test("41: running SQL closes Relations and shows the result", () => {
  const page = openViewer();
  page.open(shop());
  page.$("sql").value = "SELECT 1";
  page.send(page.$("run"), "click");
  page.reply({ type: "query", ms: 1, changes: 0, columns: ["1"], rows: [[1]] });
  assert.equal(page.$("relations").hidden, true);
  assert.equal(page.$("title").textContent, "Query");
});

test("36: sidebar tables open their diagram, while views and dropped tables open rows", () => {
  const page = openViewer();
  page.open(shop(), [
    { name: "report", type: "view", count: 1 },
    { name: "dropped", type: "table", count: 1 },
  ]);
  page.send(sidebarItem(page, "items"), "click");
  assert.equal(page.$("title").textContent, "items");
  assert.equal(page.$("relations").hidden, false);
  page.send(sidebarItem(page, "report"), "click");
  assert.equal(page.$("relations").hidden, true);
  assert.equal(page.posted.filter((m) => m.type === "page").at(-1).table, "report");
  page.send(page.$("relationsBtn"), "click");
  page.answer(shop());
  assert.equal(page.byClass("marked").length, 0);
  page.send(sidebarItem(page, "dropped"), "click");
  assert.equal(page.posted.filter((m) => m.type === "page").at(-1).table, "dropped");
});

test("38: Escape after three neighbors returns to the exact graph position", () => {
  const page = openViewer();
  page.open(shop());
  page.press(page.find("customers"), { move: 37 });
  const before = cameraOf(page);
  page.press(page.find("customers"));
  for (const name of ["orders", "items", "products"]) {
    page.settle();
    page.press(page.find(name));
  }
  page.settle();
  assert.equal(page.$("title").textContent, "products");
  page.key("Escape");
  page.settle();
  assert.equal(page.layers().length, 1);
  assert.equal(cameraOf(page), before);
  assert.equal(page.document.activeElement, page.find("products"));
  assert.deepEqual(page.byClass("marked"), [page.find("products")]);
  page.key("Escape");
  assert.equal(page.$("title").textContent, "Relations");
});

test("36: Open rows leaves Relations, and missing tables do nothing", () => {
  const page = openViewer();
  page.open(shop());
  page.press(page.find("ghost"));
  assert.equal(page.$("title").textContent, "Relations");
  page.press(page.find("products"));
  page.settle();
  page.press(page.find("ghost"));
  assert.equal(page.$("title").textContent, "products");
  page.send(page.button("Open rows"), "click");
  assert.equal(page.$("relations").hidden, true);
  assert.equal(page.posted.filter((m) => m.type === "page").at(-1).table, "products");
});

test("40: double-clicks and input during a zoom always end in one complete view", () => {
  const page = openViewer();
  page.open(shop());
  page.press(page.find("orders"));
  assert.ok(page.isMoving());
  page.tick(0);
  page.tick(100);
  assert.equal(page.layers().length, 2);
  page.press(page.find("customers"), { detail: 2 });
  assert.equal(page.isMoving(), false);
  assert.equal(page.layers().length, 1);
  assert.equal(page.$("title").textContent, "orders");
  page.press(page.find("customers"));
  page.key("Escape");
  assert.equal(page.$("title").textContent, "Relations");
  page.settle();
  assert.equal(page.layers().length, 1);
  assert.equal(page.layers()[0].getAttribute("opacity"), null);
});

test("39: reduced motion changes the view at once", () => {
  const page = openViewer({ reducedMotion: true });
  page.open(shop());
  page.press(page.find("orders"));
  assert.equal(page.isMoving(), false);
  assert.equal(page.layers().length, 1);
  const editor = openViewer();
  editor.document.body.classList.add("vscode-reduce-motion");
  editor.open(shop());
  editor.press(editor.find("orders"));
  assert.equal(editor.isMoving(), false);
});

test("32: a 4 px drag pans without opening a table, and 3 px is still a click", () => {
  const page = openViewer();
  page.open(shop());
  const before = cameraOf(page);
  page.press(page.find("orders"), { move: 4 });
  assert.equal(page.$("title").textContent, "Relations");
  assert.notEqual(cameraOf(page), before);
  page.press(page.find("orders"), { move: 3 });
  assert.equal(page.$("title").textContent, "orders");
});

test("32: the zoom buttons change the scale and Fit restores it", () => {
  const page = openViewer();
  page.open(shop());
  const before = cameraOf(page);
  page.send(page.button("+"), "click");
  assert.notEqual(cameraOf(page), before);
  page.send(page.button("Fit"), "click");
  assert.equal(cameraOf(page), before);
});

test("31 and 33: focus highlights neighbors, and the filter dims the rest", () => {
  const page = openViewer();
  page.open(shop());
  page.find("orders").focus();
  assert.deepEqual(
    page.byClass("near").map((n) => n.getAttribute("aria-label").split(",")[0]).sort(),
    ["customers", "items"],
  );
  page.$("filter").value = "ORD";
  page.send(page.$("filter"), "input");
  assert.deepEqual(page.byClass("match"), [page.find("orders")]);
  assert.ok(page.find("customers").classList.contains("dim"));
  page.$("filter").value = "";
  page.send(page.$("filter"), "input");
  assert.equal(page.byClass("dim").length + page.byClass("match").length, 0);
});

test("35: selecting a line describes it and highlights its columns", () => {
  const page = openViewer();
  page.open(shop());
  page.press(page.find("orders"));
  page.settle();
  const [line] = page.byClass("rel-line").filter((n) => n.getAttribute("aria-label").includes("orders.ref"));
  const before = cameraOf(page);
  page.press(line);
  const [detail] = page.byClass("rel-detail");
  assert.match(detail.textContent, /Each row in orders belongs to exactly one row in customers\./);
  assert.match(detail.textContent, /orders\.ref → customers\.id/);
  assert.match(detail.textContent, /ON UPDATE NO ACTION · ON DELETE CASCADE/);
  assert.equal(page.byClass("rel-row").filter((n) => n.classList.contains("lit")).length, 2);
  assert.equal(cameraOf(page), before);
  page.press(page.byClass("rel-stage")[0]);
  assert.match(detail.textContent, /Point at a line/);
});

test("42: arrows and Enter open a table, and only one node is a Tab stop", () => {
  const page = openViewer();
  page.open(shop());
  const stops = page.byClass("rel-node").filter((n) => n.getAttribute("tabindex") === "0");
  assert.deepEqual(stops, [page.find("customers")]);
  stops[0].focus();
  const { nodes } = graphLayout(shop());
  const expected = DIRECTIONS.map((d) => nearestNode(nodes, "customers", d)).findIndex((n) => n !== "customers");
  page.key(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"][expected]);
  const reached = nearestNode(nodes, "customers", DIRECTIONS[expected]);
  assert.equal(page.document.activeElement, page.find(reached));
  page.find("orders").focus();
  page.key("Enter");
  assert.equal(page.$("title").textContent, "orders");
  assert.equal(page.document.activeElement, page.find("orders"));
});

test("41: a reload keeps the level and position, or returns to the graph when the table is gone", () => {
  const page = openViewer();
  page.open(shop());
  page.press(page.find("orders"));
  page.settle();
  page.press(page.byClass("rel-stage")[0], { move: 25 });
  const before = cameraOf(page);
  page.find("customers").focus();
  const smaller = shop();
  smaller.tables.shift();
  smaller.relationships.shift();
  page.tables(smaller);
  page.answer(smaller);
  assert.equal(page.$("title").textContent, "orders");
  assert.equal(cameraOf(page), before);
  assert.equal(page.document.activeElement, page.find("orders"));

  const gone = { tables: [table("customers")], relationships: [] };
  page.tables(gone);
  page.answer(gone);
  assert.equal(page.$("title").textContent, "Relations");
  assert.match(page.$("status").textContent, /orders is no longer in this database/);
  assert.match(page.byClass("rel-note")[0].textContent, /declares no foreign keys/);
});

test("40: Show all adds the rest and moves focus to the first new item", () => {
  const names = many(26, "n");
  const wide = [column("id", { pk: true }), ...many(45, "c").map((n) => column(n))];
  const model = { tables: [table("mid", wide), ...names.map((n) => table(n))], relationships: names.map((n) => link(n, "mid")) };
  const page = openViewer();
  page.open(model);
  page.press(page.find("mid"));
  page.settle();
  page.send(page.button("Show all 26 related tables"), "click");
  assert.equal(page.document.activeElement, page.find("n024"));
  page.send(page.button("Show all 46 columns"), "click");
  assert.match(page.document.activeElement.textContent, /c039/);
  assert.ok(page.button("Show all 46 columns").hidden);
  assert.equal(page.byClass("rel-box").length, 27);
});

test("41: a table past the limit opens, and Back says it is not drawn", () => {
  const model = { tables: many(501, "t").map((n) => table(n)), relationships: [] };
  const page = openViewer();
  page.open(model);
  assert.match(
    page.byClass("rel-note")[0].textContent,
    /^Showing 500 of 501 tables\. Hidden: 1 table\. This database declares no foreign keys/,
  );
  const before = cameraOf(page);
  page.send(sidebarItem(page, "t500"), "click");
  assert.equal(page.$("title").textContent, "t500");
  assert.match(page.byClass("rel-detail")[0].textContent, /No relationships declared/);
  page.settle();
  page.send(page.button("← Back"), "click");
  page.settle();
  assert.equal(cameraOf(page), before);
  assert.equal(page.document.activeElement, page.byClass("rel-stage")[0]);
  assert.match(page.$("status").textContent, /t500 is not drawn/);
});

test("41: an empty database says so", () => {
  const page = openViewer();
  page.tables({ tables: [] });
  page.send(page.$("relationsBtn"), "click");
  page.answer({ tables: [], relationships: [] });
  assert.equal(page.byClass("rel-note")[0].textContent, "No tables in this database.");
  page.key("ArrowRight");
  page.send(page.$("relationsBtn"), "click");
  assert.equal(page.$("relations").hidden, true);
});

test("44: 500 tables with 1,000 keys are positioned well inside one second", (t) => {
  const model = large();
  const started = performance.now();
  graphLayout(model);
  const elapsed = performance.now() - started;
  t.diagnostic(`graph layout took ${elapsed.toFixed(0)} ms`);
  assert.ok(elapsed < 1000);
});
