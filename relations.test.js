const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const initSqlJs = require("sql.js/dist/sql-wasm.js");
const { readRelations } = require("./relations.js");

const wasm = path.join(path.dirname(require.resolve("sql.js/dist/sql-wasm.js")), "sql-wasm.wasm");
const sqlReady = initSqlJs({ locateFile: () => wasm });

const open = async (sql, bytes) => {
  const SQL = await sqlReady;
  const db = new SQL.Database(bytes);
  if (sql) db.run(sql);
  return db;
};

const read = async (sql) => readRelations(await open(sql));
const only = ({ relationships }) => {
  assert.equal(relationships.length, 1);
  return relationships[0];
};
const between = (model, from) => model.relationships.find((r) => r.from === from);
const names = (model) => model.tables.map((t) => t.name);

const PARENT = "CREATE TABLE customers (id INTEGER PRIMARY KEY, code TEXT);";
const REGIONS = "CREATE TABLE regions (a INTEGER, b INTEGER, PRIMARY KEY (a, b));";

test("1: parent end is exactly one when every key column is NOT NULL", async () => {
  const simple = await read(`${PARENT} CREATE TABLE orders (c INTEGER NOT NULL REFERENCES customers(id));`);
  assert.equal(only(simple).parentMark, "one");
  const composite = await read(
    `${REGIONS} CREATE TABLE shops (x INTEGER NOT NULL, y INTEGER NOT NULL, FOREIGN KEY (x, y) REFERENCES regions(a, b));`,
  );
  assert.equal(only(composite).parentMark, "one");
});

test("2: parent end is zero or one when any key column is nullable", async () => {
  const simple = await read(`${PARENT} CREATE TABLE orders (c INTEGER REFERENCES customers(id));`);
  assert.equal(only(simple).parentMark, "zero-one");
  const composite = await read(
    `${REGIONS} CREATE TABLE shops (x INTEGER NOT NULL, y INTEGER, FOREIGN KEY (x, y) REFERENCES regions(a, b));`,
  );
  assert.equal(only(composite).parentMark, "zero-one");
});

test("3: only a row ID alias or a WITHOUT ROWID primary key is required without NOT NULL", async () => {
  const cases = [
    ["id INTEGER PRIMARY KEY REFERENCES customers(id)", "", "one"],
    ["id INTEGER PRIMARY KEY DESC REFERENCES customers(id)", "", "zero-one"],
    ["id TEXT PRIMARY KEY REFERENCES customers(id)", "", "zero-one"],
    ["id TEXT NOT NULL PRIMARY KEY REFERENCES customers(id)", "", "one"],
    ["id INTEGER NOT NULL PRIMARY KEY DESC REFERENCES customers(id)", "", "one"],
    ["id TEXT PRIMARY KEY REFERENCES customers(id)", "WITHOUT ROWID", "one"],
  ];
  for (const [column, suffix, expected] of cases) {
    const model = await read(`${PARENT} CREATE TABLE profiles (${column}) ${suffix};`);
    assert.equal(only(model).parentMark, expected, `${column} ${suffix}`);
  }
});

test("3: SQLite itself stores NULL exactly where the mark says the key is optional", async () => {
  const optional = await open(`${PARENT} CREATE TABLE p (id INTEGER PRIMARY KEY DESC REFERENCES customers(id));`);
  optional.run("INSERT INTO p VALUES (NULL)");
  assert.equal(optional.exec("SELECT id IS NULL FROM p")[0].values[0][0], 1);
  const alias = await open(`${PARENT} CREATE TABLE p (id INTEGER PRIMARY KEY REFERENCES customers(id));`);
  alias.run("INSERT INTO p VALUES (NULL)");
  assert.equal(alias.exec("SELECT id IS NULL FROM p")[0].values[0][0], 0);
});

test("4: child end is zero or one when the key columns cover a declared key", async () => {
  const cases = [
    "CREATE TABLE d (x INTEGER PRIMARY KEY REFERENCES customers(id));",
    "CREATE TABLE d (x INTEGER UNIQUE REFERENCES customers(id));",
    "CREATE TABLE d (x INTEGER REFERENCES customers(id)); CREATE UNIQUE INDEX u ON d(x);",
  ];
  for (const sql of cases) assert.equal(only(await read(PARENT + sql)).childMark, "zero-one", sql);

  const composites = [
    "x INTEGER, y INTEGER, PRIMARY KEY (x, y)",
    "x INTEGER, y INTEGER, UNIQUE (y, x)",
    "x INTEGER, y INTEGER, UNIQUE (y)",
    "x INTEGER PRIMARY KEY, y INTEGER",
  ];
  for (const columns of composites) {
    const model = await read(`${REGIONS} CREATE TABLE d (${columns}, FOREIGN KEY (x, y) REFERENCES regions(a, b));`);
    assert.equal(only(model).childMark, "zero-one", columns);
  }
});

test("5: child end is zero or many without a covering full unique index", async () => {
  const base = "CREATE TABLE d (x INTEGER REFERENCES customers(id), y INTEGER);";
  const cases = [
    base,
    `${base} CREATE INDEX i ON d(x);`,
    `${base} CREATE UNIQUE INDEX i ON d(x) WHERE y > 0;`,
    `${base} CREATE UNIQUE INDEX i ON d(abs(x));`,
    `${base} CREATE UNIQUE INDEX i ON d(x, abs(y));`,
    `${base} CREATE UNIQUE INDEX i ON d(x, y);`,
    "CREATE TABLE d (x INTEGER REFERENCES customers(id), y INTEGER, PRIMARY KEY (x, y));",
  ];
  for (const sql of cases) assert.equal(only(await read(PARENT + sql)).childMark, "zero-many", sql);
});

test("6 and 7: the four mark pairs give the approved sentences and never one or many", async () => {
  const belongs = { one: "exactly one", "zero-one": "zero or one" };
  const has = { "zero-one": "zero or one row", "zero-many": "zero or many rows" };
  const seen = new Set();
  for (const required of ["", "NOT NULL"]) {
    for (const unique of ["", "UNIQUE"]) {
      const model = await read(`${PARENT} CREATE TABLE orders (c INTEGER ${required} ${unique} REFERENCES customers(id));`);
      const { parentMark, childMark, sentences } = only(model);
      seen.add(`${parentMark}/${childMark}`);
      assert.deepEqual(sentences, [
        `Each row in orders belongs to ${belongs[parentMark]} row in customers.`,
        `Each row in customers has ${has[childMark]} in orders.`,
      ]);
    }
  }
  assert.deepEqual([...seen].sort(), ["one/zero-many", "one/zero-one", "zero-one/zero-many", "zero-one/zero-one"]);
});

test("8: a simple key returns its tables, columns and actions", async () => {
  const model = await read(
    `${PARENT} CREATE TABLE orders (c INTEGER REFERENCES customers(id) ON UPDATE CASCADE ON DELETE SET NULL);`,
  );
  const key = only(model);
  assert.equal(key.from, "orders");
  assert.equal(key.to, "customers");
  assert.deepEqual(key.pairs, [{ from: "c", to: "id" }]);
  assert.equal(key.onUpdate, "CASCADE");
  assert.equal(key.onDelete, "SET NULL");
  assert.equal(key.problem, null);
  assert.equal(key.warning, null);
});

test("9: omitted target columns resolve to the primary key in key order", async () => {
  const model = await read(
    `CREATE TABLE regions (a INTEGER, b INTEGER, PRIMARY KEY (b, a));
     CREATE TABLE shops (x INTEGER, y INTEGER, FOREIGN KEY (x, y) REFERENCES regions);`,
  );
  assert.deepEqual(only(model).pairs, [
    { from: "x", to: "b" },
    { from: "y", to: "a" },
  ]);
  assert.equal(only(model).warning, null);
});

test("10: a composite key is one relationship with ordered pairs", async () => {
  const model = await read(`${REGIONS} CREATE TABLE shops (x INT, y INT, FOREIGN KEY (y, x) REFERENCES regions(b, a));`);
  assert.deepEqual(only(model).pairs, [
    { from: "y", to: "b" },
    { from: "x", to: "a" },
  ]);
});

test("11: two keys between the same tables are two relationships with different ids", async () => {
  const model = await read(
    `${PARENT} CREATE TABLE orders (buyer INT REFERENCES customers(id), payer INT REFERENCES customers(id),
     FOREIGN KEY (buyer) REFERENCES customers(id));`,
  );
  assert.equal(model.relationships.length, 3);
  assert.equal(new Set(model.relationships.map((r) => r.id)).size, 3);
});

test("12: self, circular and broken keys return and say what is missing", async () => {
  const model = await read(
    `CREATE TABLE staff (id INTEGER PRIMARY KEY, boss INT REFERENCES staff(id));
     CREATE TABLE a (id INTEGER PRIMARY KEY, b INT REFERENCES b(id));
     CREATE TABLE b (id INTEGER PRIMARY KEY, a INT REFERENCES a(id));
     CREATE TABLE lost (x INT REFERENCES ghosts(id));
     CREATE TABLE odd (x INT REFERENCES staff(badge));
     CREATE VIEW seen AS SELECT id FROM staff;
     CREATE TABLE peek (x INT REFERENCES seen(id));
     CREATE TABLE bare (n INT);
     CREATE TABLE keyless (x INT REFERENCES bare);`,
  );
  assert.equal(model.relationships.length, 7);
  assert.equal(between(model, "staff").to, "staff");
  assert.equal(between(model, "a").to, "b");
  assert.equal(between(model, "b").to, "a");

  const broken = [
    ["lost", "missing", /Table "ghosts" is missing/],
    ["odd", "table", /Column "badge" is missing from "staff"/],
    ["peek", "view", /"seen" is a view/],
    ["keyless", "table", /"bare" has no primary key/],
  ];
  for (const [from, toKind, message] of broken) {
    const key = between(model, from);
    assert.equal(key.toKind, toKind);
    assert.match(key.problem, message);
    assert.equal(key.parentMark, null);
    assert.equal(key.childMark, "zero-many");
    assert.deepEqual(key.sentences, []);
  }
});

test("12: a key with a different column count than the primary key is broken, not misread", async () => {
  const key = only(await read(`${REGIONS} CREATE TABLE shops (x INT REFERENCES regions);`));
  assert.match(key.problem, /primary key of "regions" has 2 columns, but this key has 1/);
  assert.deepEqual(key.pairs, [{ from: "x", to: null }]);
});

test("13: a key to non-unique columns keeps its marks and carries the warning", async () => {
  const key = only(await read(`${PARENT} CREATE TABLE orders (c TEXT REFERENCES customers(code));`));
  assert.equal(key.warning, "The referenced columns are not declared unique.");
  assert.equal(key.problem, null);
  assert.equal(key.parentMark, "zero-one");
  const partial = await read(
    `${PARENT} CREATE UNIQUE INDEX u ON customers(code) WHERE id > 5; CREATE TABLE orders (c TEXT REFERENCES customers(code));`,
  );
  assert.ok(only(partial).warning);
  const unique = await read(
    `${PARENT} CREATE UNIQUE INDEX u ON customers(code); CREATE TABLE orders (c TEXT REFERENCES customers(code));`,
  );
  assert.equal(only(unique).warning, null);
});

test("14: names match regardless of ASCII case only", async () => {
  const same = only(await read(`${PARENT} CREATE TABLE orders (c INT REFERENCES CUSTOMERS(ID));`));
  assert.equal(same.to, "customers");
  assert.deepEqual(same.pairs, [{ from: "c", to: "id" }]);
  assert.equal(same.problem, null);
  const accent = only(await read(`CREATE TABLE "É" (id INTEGER PRIMARY KEY); CREATE TABLE o (c INT REFERENCES "é"(id));`));
  assert.equal(accent.toKind, "missing");
  const ghosts = await read(`CREATE TABLE a (x INT REFERENCES Ghost(id)); CREATE TABLE b (x INT REFERENCES GHOST(id));`);
  assert.equal(new Set(ghosts.relationships.map((r) => r.to)).size, 1);
});

test("15: unusual names survive unchanged", async () => {
  const odd = ['say "hi"', "two words", "<b>bold</b>", "__proto__", "constructor", "it's", "semi;colon"];
  const quote = (name) => `"${name.replaceAll('"', '""')}"`;
  const model = await read(
    odd
      .map((name) => `CREATE TABLE ${quote(name)} (${quote(name)} INTEGER PRIMARY KEY REFERENCES ${quote(name)}(${quote(name)}));`)
      .join("\n"),
  );
  assert.deepEqual(names(model).sort(), [...odd].sort());
  assert.equal(model.relationships.length, odd.length);
  for (const key of model.relationships) {
    assert.equal(key.to, key.from);
    assert.deepEqual(key.pairs, [{ from: key.from, to: key.from }]);
    assert.equal(key.problem, null);
  }
});

test("16: views and internal tables are left out and generated columns are listed", async () => {
  const model = await read(
    `CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, a INT, b INT AS (a + 1) VIRTUAL, c INT AS (a + 2) STORED);
     CREATE VIEW v AS SELECT a FROM t;`,
  );
  assert.deepEqual(names(model), ["t"]);
  assert.deepEqual(
    model.tables[0].columns.map((c) => c.name),
    ["id", "a", "b", "c"],
  );
});

test("16: a temporary table does not hide the real one", async () => {
  const model = await read(`${PARENT} CREATE TEMP TABLE customers (fake TEXT);`);
  assert.deepEqual(
    model.tables[0].columns.map((c) => c.name),
    ["id", "code"],
  );
});

test("17: one unreadable table is marked and the others still return", async () => {
  const source = await open(
    `${PARENT}
     CREATE TABLE orders (c INT REFERENCES customers(id));
     CREATE TABLE notes (x INT REFERENCES broken(id));
     PRAGMA writable_schema = ON;
     INSERT INTO sqlite_master VALUES ('table', 'broken', 'broken', 0, 'CREATE VIRTUAL TABLE broken USING absent_module');`,
  );
  const model = readRelations(await open("", source.export()));
  const broken = model.tables.find((t) => t.name === "broken");
  assert.equal(broken.unreadable, true);
  assert.deepEqual(broken.columns, []);
  assert.deepEqual(names(model), ["broken", "customers", "notes", "orders"]);
  assert.equal(between(model, "orders").problem, null);
  assert.match(between(model, "notes").problem, /Table "broken" could not be read/);
});

test("18: the reply holds no row values and reading changes nothing", async () => {
  const db = await open(
    `${PARENT} CREATE TABLE orders (c INT REFERENCES customers(id));
     INSERT INTO customers VALUES (90210, 'fabricated-secret'); INSERT INTO orders VALUES (90210);`,
  );
  const before = Buffer.from(db.export());
  const reply = JSON.stringify(readRelations(db));
  assert.ok(!reply.includes("fabricated-secret"));
  assert.ok(!reply.includes("90210"));
  assert.ok(before.equals(Buffer.from(db.export())));
});

const loadExtension = (bytes) => {
  class EventEmitter {
    constructor() {
      this.event = () => ({ dispose() {} });
    }
    fire() {}
    dispose() {}
  }
  const uri = (fsPath) => ({ fsPath, toString: () => fsPath });
  let provider;
  const watcher = { onDidChange() {}, onDidCreate() {}, dispose() {} };
  const vscode = {
    EventEmitter,
    RelativePattern: class {},
    Uri: { joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts)) },
    workspace: { createFileSystemWatcher: () => watcher, fs: { readFile: async () => bytes } },
    window: {
      registerCustomEditorProvider: (_type, created) => {
        provider = created;
        return { dispose() {} };
      },
    },
  };
  const load = Module._load;
  Module._load = (request, ...rest) => (request === "vscode" ? vscode : load(request, ...rest));
  try {
    require("./extension.js").activate({ subscriptions: [], extensionUri: uri("/ext") });
  } finally {
    Module._load = load;
    delete require.cache[require.resolve("./extension.js")];
  }
  return { provider, uri };
};

const openEditor = async (sql) => {
  const { provider, uri } = loadExtension((await open(sql)).export());
  const replies = [];
  let receive;
  const webview = {
    cspSource: "https://webview.test",
    asWebviewUri: (value) => value.fsPath,
    postMessage: (message) => replies.push(message),
    onDidReceiveMessage: (listener) => {
      receive = listener;
      return { dispose() {} };
    },
  };
  const doc = await provider.openCustomDocument(uri("/data/sample.db"));
  await provider.resolveCustomEditor(doc, { webview, onDidDispose() {} });
  const send = (message) => {
    replies.length = 0;
    receive(message);
    return [...replies];
  };
  return { send, webview, doc };
};

const SHOP = `${PARENT} CREATE TABLE orders (c INT REFERENCES customers(id));`;

test("messages: relations answers with its request number, tables and relationships", async () => {
  const { send, doc } = await openEditor(SHOP);
  const [reply] = send({ type: "relations", request: 7 });
  assert.deepEqual(Object.keys(reply).sort(), ["relationships", "request", "tables", "type"]);
  assert.equal(reply.request, 7);
  assert.equal(reply.relationships.length, 1);

  doc.db.close();
  const [failure] = send({ type: "relations", request: 8 });
  assert.deepEqual(Object.keys(failure).sort(), ["error", "request", "type"]);
  assert.equal(failure.request, 8);
});

test("messages: existing replies keep their fields", async () => {
  const { send } = await openEditor(SHOP);
  const fields = (message) => Object.keys(send(message)[0]).sort();
  assert.deepEqual(fields({ type: "ready" }), ["bytes", "file", "tables", "type"]);
  assert.deepEqual(fields({ type: "page", table: "orders", offset: 0 }), [
    "columns",
    "meta",
    "offset",
    "pageSize",
    "rows",
    "table",
    "type",
  ]);
  assert.deepEqual(fields({ type: "schema", table: "orders" }), ["sql", "table", "type"]);
  assert.deepEqual(fields({ type: "query", sql: "SELECT 1" }), ["changes", "columns", "ms", "rows", "type"]);
  assert.deepEqual(fields({ type: "query", sql: "SELECT nope" }), ["message", "type"]);
});

test("page: the security policy is unchanged and every script carries the nonce", async () => {
  const { webview } = await openEditor(SHOP);
  const [, policy, nonce] = webview.html.match(/content="([^"]*'nonce-([^']+)'[^"]*)"/);
  assert.equal(policy, `default-src 'none'; style-src https://webview.test; script-src 'nonce-${nonce}';`);
  const scripts = [...webview.html.matchAll(/<script ([^>]*)>/g)].map(([, attributes]) => attributes);
  assert.deepEqual(
    scripts,
    ["layout.js", "diagram.js", "viewer.js"].map((file) => `nonce="${nonce}" src="/ext/media/${file}"`),
  );
  assert.ok(!webview.html.includes("style="));
});
