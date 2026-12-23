const relationLayout = (() => {
  const NODE_LIMIT = 500;
  const NODE_WIDTH = 168;
  const NODE_HEIGHT = 46;
  const NODE_GAP_X = 44;
  const NODE_GAP_Y = 34;
  const SPREAD_X = 250;
  const SPREAD_Y = 140;
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  const SMALL_COMPONENT = 100;
  const SMALL_ITERATIONS = 400;
  const LARGE_ITERATIONS = 160;
  const START_HEAT = 0.12;
  const PUSH_ROUNDS = 60;
  const SEARCH_STEP_X = 53;
  const SEARCH_STEP_Y = 20;
  const SEARCH_RINGS_PER_ROOT = 8;
  const COMPONENT_GAP = 90;
  const SHELF_ASPECT = 1.7;
  const GROUP_LABEL_HEIGHT = 34;
  const GROUP_PADDING = 20;
  const MIN_NODE_DISTANCE = 0.01;

  const NEIGHBOR_LIMIT = 24;
  const COLUMN_LIMIT = 40;
  const NEIGHBOR_COLUMN_LIMIT = 8;
  const CHOSEN_WIDTH = 320;
  const NEIGHBOR_WIDTH = 260;
  const HEADER_HEIGHT = 34;
  const ROW_HEIGHT = 20;
  const BOX_PADDING = 8;
  const BOX_GAP = 28;
  const SLOT = 20;
  const STUB = 28;
  const MARK_LENGTH = 21;
  const MARK_HALF = 7;
  const MIN_SIDE_GAP = 170;
  const MAX_SIDE_GAP = 460;
  const SIDE_GAP_RATIO = 0.12;
  const DECIMALS = 100;

  const MIN_SCALE = 0.1;
  const MAX_SCALE = 2;
  const READABLE_SCALE = 0.7;
  const FIT_MARGIN = 28;

  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const byName = (a, b) => compare(a.name, b.name);
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  const round = (value) => Math.round(value * DECIMALS) / DECIMALS;
  const centerOf = (rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

  const boundsOf = (rects) => {
    if (!rects.length) return { x: 0, y: 0, width: 0, height: 0 };
    const x = Math.min(...rects.map((r) => r.x));
    const y = Math.min(...rects.map((r) => r.y));
    return {
      x,
      y,
      width: Math.max(...rects.map((r) => r.x + r.width)) - x,
      height: Math.max(...rects.map((r) => r.y + r.height)) - y,
    };
  };

  const sortedRelationships = (relationships) =>
    [...relationships].sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to) || compare(a.id, b.id));

  const buildNodes = ({ tables, relationships }) => {
    const nodes = new Map(
      [...tables].sort(byName).map(({ name, unreadable }) => [name, { name, kind: "table", unreadable, count: 0, loop: false }]),
    );
    const neighbors = new Map();
    for (const { from, to, toKind } of relationships) {
      if (!nodes.has(to)) nodes.set(to, { name: to, kind: toKind, unreadable: false, count: 0, loop: false });
      nodes.get(from).count++;
      if (from === to) {
        nodes.get(from).loop = true;
        continue;
      }
      nodes.get(to).count++;
      neighbors.set(from, (neighbors.get(from) ?? new Set()).add(to));
      neighbors.set(to, (neighbors.get(to) ?? new Set()).add(from));
    }
    const rank = (node) => (node.kind === "table" ? 0 : 1);
    const ordered = [...nodes.values()].sort((a, b) => rank(a) - rank(b) || b.count - a.count || byName(a, b));
    return { ordered, neighbors };
  };

  const buildLinks = (relationships, placed) => {
    const links = new Map();
    for (const { from, to, problem } of relationships) {
      if (from === to || !placed.has(from) || !placed.has(to)) continue;
      const [a, b] = [from, to].sort(compare);
      const key = JSON.stringify([a, b]);
      const link = links.get(key) ?? { from: a, to: b, count: 0, broken: true };
      link.count++;
      link.broken &&= problem !== null;
      links.set(key, link);
    }
    return [...links.values()];
  };

  const componentsOf = (names, neighbors) => {
    const waiting = new Set(names);
    const components = [];
    for (const start of names) {
      if (!waiting.delete(start)) continue;
      const component = [start];
      for (const name of component) {
        for (const next of [...(neighbors.get(name) ?? [])].sort(compare)) if (waiting.delete(next)) component.push(next);
      }
      components.push(component);
    }
    return components;
  };

  const relax = (component, neighbors) => {
    const index = new Map(component.map((name, i) => [name, i]));
    const edges = component.flatMap((name, i) =>
      [...(neighbors.get(name) ?? [])]
        .filter((other) => index.has(other) && index.get(other) > i)
        .map((other) => [i, index.get(other)])
        .sort((a, b) => a[1] - b[1]),
    );
    const size = component.length;
    const points = component.map((_, i) => ({
      x: Math.sqrt(i) * Math.cos(i * GOLDEN_ANGLE),
      y: Math.sqrt(i) * Math.sin(i * GOLDEN_ANGLE),
    }));
    const iterations = size <= SMALL_COMPONENT ? SMALL_ITERATIONS : LARGE_ITERATIONS;
    const heat = Math.max(1, Math.sqrt(size) * START_HEAT);
    const moveX = new Float64Array(size);
    const moveY = new Float64Array(size);
    for (let step = 0; step < iterations; step++) {
      moveX.fill(0);
      moveY.fill(0);
      for (let i = 0; i < size; i++) {
        for (let j = i + 1; j < size; j++) {
          const dx = points[i].x - points[j].x;
          const dy = points[i].y - points[j].y;
          const force = 1 / Math.max(dx * dx + dy * dy, MIN_NODE_DISTANCE);
          moveX[i] += dx * force;
          moveY[i] += dy * force;
          moveX[j] -= dx * force;
          moveY[j] -= dy * force;
        }
      }
      for (const [i, j] of edges) {
        const dx = points[i].x - points[j].x;
        const dy = points[i].y - points[j].y;
        const pull = Math.sqrt(dx * dx + dy * dy);
        moveX[i] -= dx * pull;
        moveY[i] -= dy * pull;
        moveX[j] += dx * pull;
        moveY[j] += dy * pull;
      }
      const limit = heat * (1 - step / iterations);
      for (let i = 0; i < size; i++) {
        const length = Math.sqrt(moveX[i] ** 2 + moveY[i] ** 2) || 1;
        const scale = Math.min(length, limit) / length;
        points[i].x += moveX[i] * scale;
        points[i].y += moveY[i] * scale;
      }
    }
    return points.map((p) => ({ x: p.x * SPREAD_X, y: p.y * SPREAD_Y }));
  };

  const PITCH_X = NODE_WIDTH + NODE_GAP_X;
  const PITCH_Y = NODE_HEIGHT + NODE_GAP_Y;
  const collides = (a, b) => Math.abs(a.x - b.x) < PITCH_X && Math.abs(a.y - b.y) < PITCH_Y;

  const pushApart = (points) => {
    for (let attempt = 0; attempt < PUSH_ROUNDS; attempt++) {
      let moved = false;
      for (let i = 0; i < points.length; i++) {
        for (let j = i + 1; j < points.length; j++) {
          const [a, b] = [points[i], points[j]];
          if (!collides(a, b)) continue;
          moved = true;
          const gapX = PITCH_X - Math.abs(a.x - b.x);
          const gapY = PITCH_Y - Math.abs(a.y - b.y);
          if (gapX / PITCH_X < gapY / PITCH_Y) {
            const shift = (a.x < b.x ? -gapX : gapX) / 2;
            a.x += shift;
            b.x -= shift;
          } else {
            const shift = (a.y < b.y ? -gapY : gapY) / 2;
            a.y += shift;
            b.y -= shift;
          }
        }
      }
      if (!moved) return;
    }
  };

  const ringOffsets = (ring) => {
    if (ring === 0) return [{ x: 0, y: 0 }];
    const offsets = [];
    for (let i = -ring; i <= ring; i++) {
      offsets.push({ x: i, y: -ring }, { x: i, y: ring });
      if (Math.abs(i) < ring) offsets.push({ x: -ring, y: i }, { x: ring, y: i });
    }
    return offsets.sort((a, b) => a.x ** 2 + a.y ** 2 - b.x ** 2 - b.y ** 2 || a.y - b.y || a.x - b.x);
  };

  const settle = (points) => {
    const rings = Math.ceil(Math.sqrt(points.length)) * SEARCH_RINGS_PER_ROOT;
    const offsets = [];
    const settled = [];
    for (const point of points) {
      const origin = { x: Math.round(point.x), y: Math.round(point.y) };
      let spot = null;
      for (let ring = 0; ring <= rings && !spot; ring++) {
        offsets[ring] ??= ringOffsets(ring);
        spot = offsets[ring]
          .map((o) => ({ x: origin.x + o.x * SEARCH_STEP_X, y: origin.y + o.y * SEARCH_STEP_Y }))
          .find((candidate) => !settled.some((other) => collides(candidate, other)));
      }
      if (!spot) throw new Error("No free position for a table");
      settled.push(spot);
    }
    return settled;
  };

  const placeComponent = (component, neighbors) => {
    const points = relax(component, neighbors);
    pushApart(points);
    const rects = settle(points).map((p, i) => ({ name: component[i], ...p, width: NODE_WIDTH, height: NODE_HEIGHT }));
    const bounds = boundsOf(rects);
    return {
      width: bounds.width,
      height: bounds.height,
      rects: rects.map((r) => ({ ...r, x: r.x - bounds.x, y: r.y - bounds.y })),
    };
  };

  const packShelves = (blocks) => {
    const area = sum(blocks.map((b) => (b.width + COMPONENT_GAP) * (b.height + COMPONENT_GAP)));
    const limit = Math.max(Math.sqrt(area * SHELF_ASPECT), ...blocks.map((b) => b.width));
    const placed = [];
    let [x, y, shelf] = [0, 0, 0];
    for (const block of blocks) {
      if (x > 0 && x + block.width > limit) {
        y += shelf + COMPONENT_GAP;
        [x, shelf] = [0, 0];
      }
      for (const rect of block.rects) placed.push({ ...rect, x: rect.x + x, y: rect.y + y });
      x += block.width + COMPONENT_GAP;
      shelf = Math.max(shelf, block.height);
    }
    return placed;
  };

  const placeGroup = (names, total, linkedBounds) => {
    if (!names.length) return { rects: [], group: null };
    const wide = Math.floor(linkedBounds.width / PITCH_X);
    const square = Math.ceil(Math.sqrt((names.length * PITCH_Y * SHELF_ASPECT) / PITCH_X));
    const perRow = Math.min(names.length, Math.max(wide, square));
    const top = linkedBounds.height ? linkedBounds.y + linkedBounds.height + COMPONENT_GAP : 0;
    const rects = names.map((name, i) => ({
      name,
      x: linkedBounds.x + GROUP_PADDING + (i % perRow) * PITCH_X,
      y: top + GROUP_LABEL_HEIGHT + GROUP_PADDING + Math.floor(i / perRow) * PITCH_Y,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    }));
    const rows = Math.ceil(names.length / perRow);
    const label =
      names.length === total ? `No relationships (${total})` : `No relationships (${names.length} of ${total} shown)`;
    return {
      rects,
      group: {
        label,
        x: linkedBounds.x,
        y: top,
        width: perRow * PITCH_X - NODE_GAP_X + GROUP_PADDING * 2,
        height: GROUP_LABEL_HEIGHT + rows * PITCH_Y - NODE_GAP_Y + GROUP_PADDING * 2,
      },
    };
  };

  const graphLayout = (model) => {
    const relationships = sortedRelationships(model.relationships);
    const { ordered, neighbors } = buildNodes({ tables: model.tables, relationships });
    const drawn = ordered.slice(0, NODE_LIMIT);
    const cut = ordered.slice(NODE_LIMIT);
    const isUnlinked = (node) => !neighbors.has(node.name);
    const linkedNames = drawn.filter((node) => !isUnlinked(node)).map((node) => node.name);
    const linkedSet = new Set(linkedNames);
    const visible = new Map(
      linkedNames.map((name) => [name, new Set([...neighbors.get(name)].filter((other) => linkedSet.has(other)))]),
    );
    const blocks = componentsOf(linkedNames, visible)
      .map((component) => placeComponent(component, visible))
      .sort((a, b) => b.rects.length - a.rects.length || compare(a.rects[0].name, b.rects[0].name));
    const linked = packShelves(blocks);
    const single = drawn.filter(isUnlinked).map((node) => node.name).sort(compare);
    const { rects, group } = placeGroup(single, ordered.filter(isUnlinked).length, boundsOf(linked));
    const position = new Map([...linked, ...rects].map((rect) => [rect.name, rect]));
    return {
      nodes: drawn.map((node) => ({ ...node, ...position.get(node.name), unlinked: isUnlinked(node) })),
      links: buildLinks(relationships, position),
      group,
      hidden: {
        tables: cut.filter((node) => node.kind === "table").length,
        missing: cut.filter((node) => node.kind !== "table").length,
        relationships: relationships.filter((r) => !position.has(r.from) || !position.has(r.to)).length,
      },
      bounds: boundsOf(group ? [...linked, group] : linked),
    };
  };

  const pickRows = (columns, isKey, limit, countsKeys) => {
    const keys = columns.filter(isKey).length;
    let room = countsKeys ? Math.max(0, limit - keys) : limit;
    return columns.filter((column) => isKey(column) || room-- > 0);
  };

  const makeBox = ({ name, kind, columns, unreadable }, { chosen, used, slots, loops, allColumns }) => {
    const isKey = (column) => column.pk || column.fk || used.has(column.name);
    const limit = chosen ? COLUMN_LIMIT : NEIGHBOR_COLUMN_LIMIT;
    const rows = chosen && allColumns ? columns : pickRows(columns, isKey, limit, chosen);
    const more = columns.length - rows.length;
    const note = unreadable ? "Could not read this table" : more ? `+ ${more} more` : null;
    const lines = rows.length + (note ? 1 : 0);
    const content = HEADER_HEIGHT + (lines ? lines * ROW_HEIGHT + BOX_PADDING * 2 : 0);
    const width = chosen ? CHOSEN_WIDTH : NEIGHBOR_WIDTH;
    return {
      name,
      kind,
      chosen,
      unreadable: Boolean(unreadable),
      rows,
      more,
      note,
      width: Math.max(width, loops * 2 * SLOT + BOX_PADDING * 2),
      height: Math.max(content, slots * SLOT + BOX_PADDING * 2),
    };
  };

  const stack = (boxes, x) => {
    const total = sum(boxes.map((b) => b.height)) + BOX_GAP * Math.max(0, boxes.length - 1);
    let y = -total / 2;
    return boxes.map((box) => {
      const placed = { ...box, x, y };
      y += box.height + BOX_GAP;
      return placed;
    });
  };

  const makeEnd = (x, y, dx, dy) => ({
    x,
    y,
    dx,
    dy,
    area: {
      x: dx ? Math.min(x, x + dx * MARK_LENGTH) : x - MARK_HALF,
      y: dy ? Math.min(y, y + dy * MARK_LENGTH) : y - MARK_HALF,
      width: dx ? MARK_LENGTH : MARK_HALF * 2,
      height: dy ? MARK_LENGTH : MARK_HALF * 2,
    },
  });

  const slotAt = (box, i, count) => box.y + box.height / 2 + (i - (count - 1) / 2) * SLOT;

  const connect = (relationship, neighbor, chosenEnd, neighborEnd) => {
    const [a, b] = [chosenEnd.x + chosenEnd.dx * STUB, neighborEnd.x + neighborEnd.dx * STUB].map(round);
    const middle = round((a + b) / 2);
    const [ay, by] = [round(chosenEnd.y), round(neighborEnd.y)];
    const isChild = relationship.from !== neighbor;
    return {
      id: relationship.id,
      relationship,
      neighbor,
      childEnd: isChild ? chosenEnd : neighborEnd,
      parentEnd: isChild ? neighborEnd : chosenEnd,
      path: `M${round(chosenEnd.x)} ${ay}H${a}C${middle} ${ay} ${middle} ${by} ${b} ${by}H${round(neighborEnd.x)}`,
    };
  };

  const connectSide = (chosen, boxes, linesOf, direction) => {
    const total = sum(boxes.map((box) => linesOf(box.name).length));
    const edge = direction > 0 ? chosen.x + chosen.width : chosen.x;
    let slot = 0;
    return boxes.flatMap((box) => {
      const relationships = linesOf(box.name);
      const neighborEdge = direction > 0 ? box.x : box.x + box.width;
      return relationships.map((relationship, i) =>
        connect(
          relationship,
          box.name,
          makeEnd(edge, slotAt(chosen, slot++, total), direction, 0),
          makeEnd(neighborEdge, slotAt(box, i, relationships.length), -direction, 0),
        ),
      );
    });
  };

  const connectLoops = (chosen, loops) => {
    const bottom = chosen.y + chosen.height;
    const start = chosen.x + chosen.width / 2 - (loops.length * 2 - 1) * (SLOT / 2);
    return loops.map((relationship, i) => {
      const childEnd = makeEnd(start + i * 2 * SLOT, bottom, 0, 1);
      const parentEnd = makeEnd(childEnd.x + SLOT, bottom, 0, 1);
      const turn = round(bottom + STUB);
      return {
        id: relationship.id,
        relationship,
        neighbor: null,
        childEnd,
        parentEnd,
        path: `M${round(childEnd.x)} ${round(bottom)}V${turn}A${SLOT / 2} ${SLOT / 2} 0 0 0 ${round(parentEnd.x)} ${turn}V${round(bottom)}`,
      };
    });
  };

  const erLayout = (model, name, { allNeighbors = false, allColumns = false } = {}) => {
    const byTable = new Map(model.tables.map((table) => [table.name, table]));
    const touching = sortedRelationships(model.relationships.filter((r) => r.from === name || r.to === name));
    const loops = touching.filter((r) => r.from === r.to);
    const groups = new Map();
    for (const relationship of touching) {
      if (relationship.from === relationship.to) continue;
      const other = relationship.from === name ? relationship.to : relationship.from;
      groups.set(other, [...(groups.get(other) ?? []), relationship]);
    }
    const names = [...groups.keys()].sort(compare);
    const shown = allNeighbors ? names : names.slice(0, NEIGHBOR_LIMIT);
    const linesOf = (other) => groups.get(other);
    const usedBy = (table) =>
      new Set(
        touching.flatMap((r) => [
          ...(r.from === table ? r.pairs.map((pair) => pair.from) : []),
          ...(r.to === table ? r.pairs.map((pair) => pair.to) : []),
        ]),
      );
    const isTarget = (other) => linesOf(other).some((r) => r.from === name);
    const neighborBox = (other) => {
      const kind = linesOf(other).find((r) => r.to === other)?.toKind ?? "table";
      const table = byTable.get(other) ?? { name: other, columns: [] };
      return makeBox({ ...table, kind }, { used: usedBy(other), slots: linesOf(other).length, loops: 0 });
    };
    const left = shown.filter(isTarget).map(neighborBox);
    const right = shown.filter((other) => !isTarget(other)).map(neighborBox);
    const slots = Math.max(...[left, right].map((side) => sum(side.map((box) => linesOf(box.name).length))));
    const chosen = makeBox(
      { ...byTable.get(name), kind: "table" },
      { chosen: true, used: usedBy(name), slots, loops: loops.length, allColumns },
    );
    const [placed] = stack([chosen], -chosen.width / 2);
    const tallest = Math.max(...[left, right].map((side) => sum(side.map((box) => box.height + BOX_GAP))));
    const gap = Math.min(MAX_SIDE_GAP, Math.max(MIN_SIDE_GAP, tallest * SIDE_GAP_RATIO));
    const leftBoxes = stack(left, placed.x - gap - NEIGHBOR_WIDTH);
    const rightBoxes = stack(right, placed.x + placed.width + gap);
    const boxes = [placed, ...leftBoxes, ...rightBoxes];
    const loopArea = {
      x: placed.x,
      y: placed.y + placed.height,
      width: placed.width,
      height: loops.length ? STUB + SLOT / 2 : 0,
    };
    return {
      boxes,
      lines: [
        ...connectSide(placed, leftBoxes, linesOf, -1),
        ...connectSide(placed, rightBoxes, linesOf, 1),
        ...connectLoops(placed, loops),
      ],
      neighborCount: names.length,
      hiddenNeighbors: names.length - shown.length,
      columnCount: byTable.get(name).columns.length,
      hiddenColumns: placed.more,
      bounds: boundsOf([...boxes, loopArea]),
    };
  };

  const nearestNode = (nodes, name, direction) => {
    const start = centerOf(nodes.find((node) => node.name === name));
    const isVertical = direction === "up" || direction === "down";
    const sign = direction === "left" || direction === "up" ? -1 : 1;
    let best = { name, distance: Infinity };
    for (const node of nodes) {
      const center = centerOf(node);
      const [dx, dy] = [center.x - start.x, center.y - start.y];
      const along = (isVertical ? dy : dx) * sign;
      const across = Math.abs(isVertical ? dx : dy);
      if (along <= 0 || across > along) continue;
      const distance = dx * dx + dy * dy;
      if (distance < best.distance) best = { name: node.name, distance };
    }
    return best.name;
  };

  const ease = (progress) => progress * progress * (3 - 2 * progress);

  const transitionRect = (from, to, progress) => {
    if (progress <= 0) return { ...from };
    if (progress >= 1) return { ...to };
    const amount = ease(progress);
    const mix = (key) => from[key] + (to[key] - from[key]) * amount;
    return { x: mix("x"), y: mix("y"), width: mix("width"), height: mix("height") };
  };

  const centered = (rect, view, scale) => {
    const center = centerOf(rect);
    return { x: view.width / 2 - center.x * scale, y: view.height / 2 - center.y * scale, scale };
  };

  const fitCamera = (bounds, view) => {
    const room = (size) => Math.max(1, size - FIT_MARGIN * 2);
    const scale = Math.min(1, room(view.width) / (bounds.width || 1), room(view.height) / (bounds.height || 1));
    return centered(bounds, view, scale);
  };

  const openCamera = (bounds, chosen, view) => {
    const fitted = fitCamera(bounds, view);
    return fitted.scale >= READABLE_SCALE ? fitted : centered(chosen, view, READABLE_SCALE);
  };

  const zoomAt = (camera, point, factor, fitScale) => {
    const scale = Math.min(MAX_SCALE, Math.max(Math.min(MIN_SCALE, fitScale), camera.scale * factor));
    const ratio = scale / camera.scale;
    return { x: point.x - (point.x - camera.x) * ratio, y: point.y - (point.y - camera.y) * ratio, scale };
  };

  return {
    STUB,
    HEADER_HEIGHT,
    ROW_HEIGHT,
    BOX_PADDING,
    graphLayout,
    erLayout,
    nearestNode,
    transitionRect,
    fitCamera,
    openCamera,
    zoomAt,
    ease,
  };
})();

if (typeof module !== "undefined") module.exports = relationLayout;
