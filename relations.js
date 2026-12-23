const HIDDEN_VIRTUAL_COLUMN = 1;
const NOT_UNIQUE_WARNING = "The referenced columns are not declared unique.";
const BELONGS_TO = { one: "exactly one", "zero-one": "zero or one" };
const HAS = { "zero-one": "zero or one row", "zero-many": "zero or many rows" };

const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

const fold = (name) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

const objectsOf = (result) =>
  (result?.values ?? []).map((row) => Object.fromEntries(result.columns.map((column, i) => [column, row[i]])));

const pragma = (db, name, target) => objectsOf(db.exec(`PRAGMA main.${name}(${quoteIdent(target)})`)[0]);

const isRowIdAlias = (keyColumns, indexes) =>
  keyColumns.length === 1 && fold(keyColumns[0].type) === "integer" && !indexes.some((index) => index.origin === "pk");

const readUniqueSets = (db, indexes, primaryKey) => {
  const sets = primaryKey.length ? [primaryKey.map(fold)] : [];
  for (const index of indexes) {
    if (!index.unique || index.partial) continue;
    const columns = pragma(db, "index_info", index.name);
    if (columns.every((column) => column.cid >= 0)) sets.push(columns.map((column) => fold(column.name)));
  }
  return sets;
};

const readTable = (db, name) => {
  const info = pragma(db, "table_xinfo", name).filter((column) => column.hidden !== HIDDEN_VIRTUAL_COLUMN);
  if (!info.length) throw new Error(`No columns found for ${name}`);
  const keyColumns = info.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk);
  const primaryKey = keyColumns.map((column) => column.name);
  const indexes = pragma(db, "index_list", name);
  const alias = isRowIdAlias(keyColumns, indexes) ? primaryKey[0] : null;
  const keyRows = pragma(db, "foreign_key_list", name).sort((a, b) => b.id - a.id || a.seq - b.seq);
  const foreignColumns = new Set(keyRows.map((row) => fold(row.from)));
  return {
    name,
    primaryKey,
    keyRows,
    uniqueSets: readUniqueSets(db, indexes, primaryKey),
    required: new Set(info.filter((column) => column.notnull || column.name === alias).map((column) => fold(column.name))),
    columns: info.map((column) => ({
      name: column.name,
      type: column.type,
      pk: column.pk > 0,
      fk: foreignColumns.has(fold(column.name)),
    })),
  };
};

const resolveTarget = (rows, target) => {
  const from = rows.map((row) => row.from);
  const named = rows.map((row) => row.to);
  const pairWith = (columns) => from.map((column, i) => ({ from: column, to: columns[i] ?? null }));
  if (target.kind === "missing") return { pairs: pairWith(named), problem: `Table "${target.name}" is missing.` };
  if (target.kind === "view") return { pairs: pairWith(named), problem: `"${target.name}" is a view, not a table.` };
  if (target.unreadable) return { pairs: pairWith(named), problem: `Table "${target.name}" could not be read.` };

  if (named.includes(null)) {
    const { primaryKey } = target;
    if (!primaryKey.length) return { pairs: pairWith([]), problem: `"${target.name}" has no primary key to refer to.` };
    if (primaryKey.length !== from.length) {
      const size = `${primaryKey.length} column${primaryKey.length === 1 ? "" : "s"}`;
      return {
        pairs: pairWith([]),
        problem: `The primary key of "${target.name}" has ${size}, but this key has ${from.length}.`,
      };
    }
    return { pairs: pairWith(primaryKey), problem: null };
  }

  const actual = new Map(target.columns.map((column) => [fold(column.name), column.name]));
  const missing = named.filter((column) => !actual.has(fold(column)));
  const pairs = pairWith(named.map((column) => actual.get(fold(column)) ?? column));
  if (!missing.length) return { pairs, problem: null };
  const listed = missing.map((column) => `"${column}"`).join(", ");
  const subject = missing.length === 1 ? `Column ${listed} is` : `Columns ${listed} are`;
  return { pairs, problem: `${subject} missing from "${target.name}".` };
};

const describeRelationship = (rows, child, target) => {
  const { pairs, problem } = resolveTarget(rows, target);
  const childColumns = new Set(pairs.map((pair) => fold(pair.from)));
  const isChildUnique = child.uniqueSets.some((set) => set.every((column) => childColumns.has(column)));
  const childMark = isChildUnique ? "zero-one" : "zero-many";
  const shared = {
    from: child.name,
    to: target.name,
    toKind: target.kind,
    pairs,
    onUpdate: rows[0].on_update,
    onDelete: rows[0].on_delete,
    childMark,
    problem,
  };
  if (problem) return { ...shared, parentMark: null, warning: null, sentences: [] };

  const parentMark = [...childColumns].every((column) => child.required.has(column)) ? "one" : "zero-one";
  const parentColumns = new Set(pairs.map((pair) => fold(pair.to)));
  const isParentUnique = target.uniqueSets.some(
    (set) => set.length === parentColumns.size && set.every((column) => parentColumns.has(column)),
  );
  return {
    ...shared,
    parentMark,
    warning: isParentUnique ? null : NOT_UNIQUE_WARNING,
    sentences: [
      `Each row in ${child.name} belongs to ${BELONGS_TO[parentMark]} row in ${target.name}.`,
      `Each row in ${target.name} has ${HAS[childMark]} in ${child.name}.`,
    ],
  };
};

const withStableIds = (relationships) => {
  const seen = new Map();
  return relationships.map((relationship) => {
    const key = JSON.stringify([relationship.from, relationship.to, relationship.pairs]);
    const repeat = seen.get(key) ?? 0;
    seen.set(key, repeat + 1);
    return { id: `${key}#${repeat}`, ...relationship };
  });
};

const readRelations = (db) => {
  const objects = objectsOf(
    db.exec(
      "SELECT name, type FROM main.sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    )[0],
  );
  const targets = new Map();
  for (const { name, type } of objects) {
    if (type === "view") {
      targets.set(fold(name), { kind: "view", name });
      continue;
    }
    try {
      targets.set(fold(name), { kind: "table", ...readTable(db, name) });
    } catch {
      targets.set(fold(name), { kind: "table", name, unreadable: true, columns: [], keyRows: [] });
    }
  }

  const tables = [...targets.values()].filter((target) => target.kind === "table");
  const findTarget = (name) => {
    const key = fold(name);
    if (!targets.has(key)) targets.set(key, { kind: "missing", name });
    return targets.get(key);
  };
  const relationships = tables.flatMap((child) => {
    const keys = new Map();
    for (const row of child.keyRows) keys.set(row.id, [...(keys.get(row.id) ?? []), row]);
    return [...keys.values()].map((rows) => describeRelationship(rows, child, findTarget(rows[0].table)));
  });

  return {
    tables: tables.map(({ name, columns, unreadable = false }) => ({ name, columns, unreadable })),
    relationships: withStableIds(relationships),
  };
};

module.exports = { quoteIdent, readRelations };
