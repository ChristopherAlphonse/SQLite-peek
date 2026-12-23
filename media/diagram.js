const createDiagram = (() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const { STUB, HEADER_HEIGHT, ROW_HEIGHT, BOX_PADDING } = relationLayout;
  const TRANSITION_MS = 240;
  const DRAG_THRESHOLD = 4;
  const ZOOM_STEP = 1.25;
  const WHEEL_ZOOM_SPEED = 0.01;
  const WHEEL_ZOOM_LIMIT = 30;
  const WHEEL_LINE_HEIGHT = 16;
  const PAN_STEP = 60;
  const REVEAL_MARGIN = 24;
  const REVEAL_SIZE = 40;
  const NAME_SIZE = 13;
  const MIN_NAME_PIXELS = 8;
  const CORNER = 8;
  const TEXT_INSET = 12;
  const NODE_NAME_BASELINE = 20;
  const NODE_COUNT_BASELINE = 36;
  const HEADER_BASELINE = 22;
  const ROW_BASELINE = 14;
  const KEY_LABEL_WIDTH = 46;
  const TYPE_WIDTH = 84;
  const TEXT_GAP = 8;
  const GROUP_BASELINE = 24;
  const HIT_WIDTH = 16;
  const TIP_HEIGHT = 24;
  const TIP_GAP = 6;
  const HALF = 0.5;
  const NAME_FONT = { size: NAME_SIZE, weight: 600 };
  const ROW_FONT = { size: 12, weight: 400 };
  const SMALL_FONT = { size: 11, weight: 400 };
  const FOOT = { apex: 11, half: 7 };
  const BAR = { near: 7, far: 12, half: 6 };
  const CIRCLE = { center: 16, radius: 4 };
  const ARROWS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
  const PAN = { left: [PAN_STEP, 0], right: [-PAN_STEP, 0], up: [0, PAN_STEP], down: [0, -PAN_STEP] };
  const KEY_ENTRIES = [
    ["one", "exactly one"],
    ["zero-one", "zero or one"],
    ["zero-many", "zero or many"],
  ];

  const plural = (count, word) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

  const svg = (tag, attributes = {}, children = []) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };
  const svgText = (content, attributes) => svg("text", attributes, [content]);
  const html = (tag, props = {}, children = []) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  const drawMark = ({ x, y, dx, dy }, mark) => {
    const at = (along, across) => `${x + dx * along - dy * across} ${y + dy * along + dx * across}`;
    const bar = (along) => `M${at(along, -BAR.half)}L${at(along, BAR.half)}`;
    const circle = () =>
      svg("circle", { cx: x + dx * CIRCLE.center, cy: y + dy * CIRCLE.center, r: CIRCLE.radius, class: "rel-mark" });
    const shape = (d) => svg("path", { d, class: "rel-mark" });
    switch (mark) {
      case "one":
        return [shape(bar(BAR.near) + bar(BAR.far))];
      case "zero-one":
        return [shape(bar(BAR.near)), circle()];
      case "zero-many":
        return [shape(`M${at(0, -FOOT.half)}L${at(FOOT.apex, 0)}L${at(0, FOOT.half)}`), circle()];
      default:
        return [];
    }
  };

  const describe = ({ from, to, pairs, onUpdate, onDelete, problem, warning, sentences }) => {
    const columns = pairs.map((pair) => `${from}.${pair.from} → ${to}${pair.to === null ? "" : `.${pair.to}`}`);
    return {
      summary: [...sentences, problem, warning].filter(Boolean),
      details: [columns.join(", "), `ON UPDATE ${onUpdate} · ON DELETE ${onDelete}`],
    };
  };

  const screenRect = (rect, camera) => ({
    x: rect.x * camera.scale + camera.x,
    y: rect.y * camera.scale + camera.y,
    width: rect.width * camera.scale,
    height: rect.height * camera.scale,
  });

  const placeLayer = (layer, camera) =>
    layer.setAttribute("transform", `translate(${camera.x} ${camera.y}) scale(${camera.scale})`);

  const followRect = (camera, rect, target) => {
    const zoom = target.width / rect.width;
    const center = (r) => [r.x + r.width / 2, r.y + r.height / 2];
    const [fromX, fromY] = center(rect);
    const [toX, toY] = center(target);
    return { x: toX - (fromX - camera.x) * zoom, y: toY - (fromY - camera.y) * zoom, scale: camera.scale * zoom };
  };

  const prefersReducedMotion = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    document.body.classList.contains("vscode-reduce-motion");

  return (root, { onOpenRows, onStatus, onView }) => {
    let model = null;
    let level = "graph";
    let marked = null;
    let chosen = null;
    let filter = "";
    let showAll = { neighbors: false, columns: false };
    let graph = null;
    let er = null;
    let graphCamera = null;
    let erCamera = null;
    let rover = null;
    let litNode = null;
    let pointedLine = null;
    let selectedLine = null;
    let transition = null;
    let drag = null;
    let suppressClick = false;
    let isTabbing = false;

    const measure = document.createElement("canvas").getContext("2d");
    let fontFamily = "sans-serif";
    const textWidth = (text, font) => {
      measure.font = `${font.weight} ${font.size}px ${fontFamily}`;
      return measure.measureText(text).width;
    };
    const fitText = (text, width, font) => {
      if (textWidth(text, font) <= width) return text;
      const letters = Array.from(text);
      let low = 0;
      let high = letters.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (textWidth(`${letters.slice(0, middle).join("")}…`, font) <= width) low = middle;
        else high = middle - 1;
      }
      return `${letters.slice(0, low).join("")}…`;
    };

    const button = (text, onclick, props = {}) =>
      html("button", { type: "button", className: "ghost", textContent: text, onclick, ...props });
    const backButton = button("← Back to graph", () => back());
    const rowsButton = button("Open rows", () => onOpenRows(chosen));
    const neighborsButton = button("", () => expand("neighbors"));
    const columnsButton = button("", () => expand("columns"));
    const note = html("span", { className: "rel-note muted" });
    const zoomOut = button("−", () => zoomBy(1 / ZOOM_STEP), { title: "Zoom out", ariaLabel: "Zoom out" });
    const zoomIn = button("+", () => zoomBy(ZOOM_STEP), { title: "Zoom in", ariaLabel: "Zoom in" });
    const fitButton = button("Fit", () => fit(), { title: "Fit the whole diagram in the window" });
    const toolbar = html("div", { className: "rel-toolbar" }, [
      backButton,
      rowsButton,
      neighborsButton,
      columnsButton,
      note,
      html("div", { className: "rel-zoom" }, [zoomOut, zoomIn, fitButton]),
    ]);

    const graphLayer = svg("g", { class: "rel-layer" });
    const erHost = svg("g");
    const ghostRect = svg("rect", { class: "rel-ghost-box", rx: CORNER });
    const ghostTitle = svg("text", { class: "rel-ghost-title" });
    const ghost = svg("g", { class: "rel-ghost", display: "none" }, [ghostRect, ghostTitle]);
    const tip = svg("g", { class: "rel-tip", display: "none" });
    const stage = html("div", { className: "rel-stage", tabIndex: -1 }, [
      svg("svg", { class: "rel-canvas" }, [graphLayer, erHost, ghost, tip]),
    ]);
    stage.setAttribute("role", "group");

    const keySample = (mark) =>
      svg("svg", { class: "rel-key-mark", viewBox: "0 0 40 16", width: 60, height: 24, "aria-hidden": "true" }, [
        svg("path", { d: "M1 8H40", class: "rel-mark" }),
        ...drawMark({ x: 1, y: 8, dx: 1, dy: 0 }, mark),
      ]);
    const key = html("details", { className: "rel-key", open: true }, [
      html("summary", { textContent: "Key" }),
      ...KEY_ENTRIES.map(([mark, label]) =>
        html("div", { className: "rel-key-row" }, [keySample(mark), html("span", { textContent: label })]),
      ),
      html("p", { className: "muted", textContent: "Many-to-many is drawn through a junction table, with a line to each side." }),
      html("p", { className: "muted", textContent: "“One or many” is never drawn: SQLite cannot declare it." }),
    ]);
    const detail = html("div", { className: "rel-detail" });
    root.replaceChildren(toolbar, html("div", { className: "rel-view" }, [stage, key]), detail);

    const viewSize = () => {
      const { width, height } = stage.getBoundingClientRect();
      return { width, height };
    };
    const camera = () => (level === "graph" ? graphCamera : erCamera);
    const isInStage = (node) => stage.contains(node);
    const itemOf = (target) => {
      const items = level === "graph" ? graph?.items : er?.items;
      for (let node = target; node && node !== stage; node = node.parentNode) {
        if (items?.has(node)) return items.get(node);
      }
      return null;
    };
    const focusQuietly = (element) => {
      isTabbing = false;
      element.focus({ preventScroll: true });
    };

    const updateTip = () => {
      const entry = level === "graph" && !transition ? graph?.entries.get(litNode) : null;
      const isNameReadable = entry && !entry.isCut && graphCamera.scale * NAME_SIZE >= MIN_NAME_PIXELS;
      if (!entry || isNameReadable) {
        tip.setAttribute("display", "none");
        return;
      }
      const text = `${entry.node.name} · ${plural(entry.node.count, "relationship")}`;
      const view = viewSize();
      const rect = screenRect(entry.node, graphCamera);
      const width = textWidth(text, ROW_FONT) + TEXT_INSET * 2;
      const clamp = (value, limit) => Math.max(0, Math.min(value, limit));
      const x = clamp(rect.x + rect.width / 2 - width / 2, view.width - width);
      const above = rect.y - TIP_HEIGHT - TIP_GAP;
      const y = above >= 0 ? above : clamp(rect.y + rect.height + TIP_GAP, view.height - TIP_HEIGHT);
      tip.replaceChildren(
        svg("rect", { width, height: TIP_HEIGHT, rx: TIP_GAP }),
        svgText(text, { x: TEXT_INSET, y: ROW_BASELINE + 2 }),
      );
      tip.setAttribute("transform", `translate(${x} ${y})`);
      tip.removeAttribute("display");
    };

    const setCamera = (next) => {
      if (level === "graph") {
        graphCamera = next;
        graphLayer.classList.toggle("tiny", next.scale * NAME_SIZE < MIN_NAME_PIXELS);
        placeLayer(graphLayer, next);
        updateTip();
        return;
      }
      erCamera = next;
      placeLayer(er.layer, next);
    };

    const reveal = (rect) => {
      const current = camera();
      const view = viewSize();
      const target = screenRect(rect, current);
      const shift = (start, size, limit) => {
        if (start < REVEAL_MARGIN || size > limit - REVEAL_MARGIN * 2) return REVEAL_MARGIN - start;
        return Math.min(0, limit - REVEAL_MARGIN - start - size);
      };
      const dx = shift(target.x, target.width, view.width);
      const dy = shift(target.y, target.height, view.height);
      if (dx || dy) setCamera({ ...current, x: current.x + dx, y: current.y + dy });
    };

    const highlightNode = (name) => {
      if (!graph) return;
      const mark = (target, isLit) => {
        const entry = graph.entries.get(target);
        if (!entry) return;
        entry.element.classList.toggle("lit", isLit);
        for (const link of entry.links) {
          link.element.classList.toggle("lit", isLit);
          graph.entries.get(link.from === target ? link.to : link.from).element.classList.toggle("near", isLit);
        }
      };
      if (name !== litNode) {
        mark(litNode, false);
        litNode = name;
        mark(litNode, true);
      }
      updateTip();
    };

    const setRover = (name) => {
      graph.entries.get(rover)?.element.setAttribute("tabindex", "-1");
      rover = name;
      graph.entries.get(rover)?.element.setAttribute("tabindex", "0");
    };

    const applyFilter = () => {
      if (!graph) return;
      const matches = (name) => name.toLowerCase().includes(filter);
      for (const { node, element } of graph.entries.values()) {
        element.classList.toggle("dim", filter !== "" && !matches(node.name));
        element.classList.toggle("match", filter !== "" && matches(node.name));
      }
      for (const link of graph.links) {
        link.element.classList.toggle("dim", filter !== "" && !(matches(link.from) && matches(link.to)));
      }
    };

    const nodeStatus = (node) => {
      if (node.unreadable) return "could not read";
      return node.kind === "table" ? null : node.kind;
    };

    const drawNode = (node) => {
      const status = nodeStatus(node);
      const count = plural(node.count, "relationship");
      const name = fitText(node.name, node.width - TEXT_INSET * 2, NAME_FONT);
      const label = [node.name, status, count, node.name === marked ? "current table" : null].filter(Boolean).join(", ");
      const classes = ["rel-node", node.kind === "table" ? "" : "absent", node.name === marked ? "marked" : ""];
      const element = svg(
        "g",
        {
          class: classes.filter(Boolean).join(" "),
          transform: `translate(${node.x} ${node.y})`,
          tabindex: "-1",
          role: node.kind === "table" ? "button" : "img",
          "aria-label": label,
        },
        [
          svg("rect", { width: node.width, height: node.height, rx: CORNER }),
          svgText(name, { class: "rel-name", x: TEXT_INSET, y: NODE_NAME_BASELINE }),
          svgText(status ? `${status} · ${node.count.toLocaleString()}` : count, {
            class: "rel-count",
            x: TEXT_INSET,
            y: NODE_COUNT_BASELINE,
          }),
        ],
      );
      if (node.loop) element.append(svg("path", { class: "rel-loop", d: `M${node.width} 14c22 -10 22 28 0 18` }));
      return { node, element, links: [], isCut: name !== node.name };
    };

    const drawLink = (link, entries) => {
      const center = ({ node }) => [node.x + node.width / 2, node.y + node.height / 2];
      const [x1, y1] = center(entries.get(link.from));
      const [x2, y2] = center(entries.get(link.to));
      const element = svg("g", { class: link.broken ? "rel-link broken" : "rel-link" }, [svg("line", { x1, y1, x2, y2 })]);
      if (link.count > 1) {
        element.append(svgText(`×${link.count}`, { class: "rel-link-count", x: (x1 + x2) / 2, y: (y1 + y2) / 2 }));
      }
      return { ...link, element };
    };

    const buildGraph = () => {
      const plan = relationLayout.graphLayout(model);
      const entries = new Map(plan.nodes.map((node) => [node.name, drawNode(node)]));
      const links = plan.links.map((link) => drawLink(link, entries));
      for (const link of links) {
        entries.get(link.from).links.push(link);
        entries.get(link.to).links.push(link);
      }
      const { group } = plan;
      const groupParts = group
        ? [
            svg("rect", { class: "rel-group", x: group.x, y: group.y, width: group.width, height: group.height, rx: CORNER }),
            svgText(group.label, { class: "rel-group-label", x: group.x + TEXT_INSET, y: group.y + GROUP_BASELINE }),
          ]
        : [];
      const nodes = [...entries.values()];
      graphLayer.replaceChildren(...groupParts, ...links.map((l) => l.element), ...nodes.map((entry) => entry.element));
      graph = {
        plan,
        entries,
        links,
        items: new Map(nodes.map(({ node, element }) => [element, { type: "node", name: node.name, node, element }])),
      };
      litNode = null;
      const start = [rover, marked, plan.nodes[0]?.name].find((name) => entries.has(name)) ?? null;
      setRover(start);
      applyFilter();
    };

    const drawRow = (row, i, box) => {
      const typeText = fitText(row.type.toLowerCase(), TYPE_WIDTH, SMALL_FONT);
      const nameX = TEXT_INSET + KEY_LABEL_WIDTH;
      const room = box.width - nameX - TEXT_INSET - TEXT_GAP - textWidth(typeText, SMALL_FONT);
      const keyText = [row.pk ? "PK" : "", row.fk ? "FK" : ""].filter(Boolean).join(" ");
      return svg("g", { class: "rel-row", tabindex: "-1", transform: `translate(0 ${HEADER_HEIGHT + BOX_PADDING + i * ROW_HEIGHT})` }, [
        svg("title", {}, [[row.name, row.type].filter(Boolean).join(" ")]),
        svg("rect", { x: 1, width: box.width - 2, height: ROW_HEIGHT }),
        svgText(keyText, { class: "rel-key-label", x: TEXT_INSET, y: ROW_BASELINE }),
        svgText(fitText(row.name, room, ROW_FONT), { class: "rel-column", x: nameX, y: ROW_BASELINE }),
        svgText(typeText, { class: "rel-type", x: box.width - TEXT_INSET, y: ROW_BASELINE, "text-anchor": "end" }),
      ]);
    };

    const drawBox = (box) => {
      const isTable = box.kind === "table";
      const statusWidth = isTable ? 0 : textWidth(box.kind, SMALL_FONT) + TEXT_GAP;
      const title = fitText(box.name, box.width - TEXT_INSET * 2 - statusWidth, NAME_FONT);
      const count = plural(graph.counts.get(box.name) ?? 0, "relationship");
      const status = box.unreadable ? "could not read" : isTable ? null : box.kind;
      const action = box.chosen ? "chosen table" : isTable ? "show its diagram" : null;
      const element = svg(
        "g",
        {
          class: ["rel-box", box.chosen ? "chosen" : "", isTable ? "" : "absent"].filter(Boolean).join(" "),
          transform: `translate(${box.x} ${box.y})`,
          tabindex: isTable && !box.chosen ? "0" : "-1",
          role: isTable && !box.chosen ? "button" : "group",
          "aria-label": [box.name, status, count, action].filter(Boolean).join(", "),
        },
        [
          svg("rect", { class: "rel-box-body", width: box.width, height: box.height, rx: CORNER }),
          svg("path", { class: "rel-box-rule", d: `M0 ${HEADER_HEIGHT}H${box.width}` }),
          svg("g", {}, [
            svg("title", {}, [box.name]),
            svgText(title, { class: "rel-name", x: TEXT_INSET, y: HEADER_BASELINE }),
          ]),
        ],
      );
      if (!isTable) {
        element.append(
          svgText(box.kind, { class: "rel-type", x: box.width - TEXT_INSET, y: HEADER_BASELINE, "text-anchor": "end" }),
        );
      }
      const rows = new Map(box.rows.map((row, i) => [row.name, drawRow(row, i, box)]));
      element.append(...rows.values());
      if (box.note) {
        const y = HEADER_HEIGHT + BOX_PADDING + box.rows.length * ROW_HEIGHT + ROW_BASELINE;
        element.append(svgText(box.note, { class: "rel-type", x: TEXT_INSET + KEY_LABEL_WIDTH, y }));
      }
      return { box, element, rows, title };
    };

    const drawLine = (line) => {
      const { relationship } = line;
      const { summary, details } = describe(relationship);
      const element = svg(
        "g",
        {
          class: relationship.problem ? "rel-line broken" : "rel-line",
          tabindex: "0",
          role: "button",
          "aria-pressed": "false",
          "aria-label": [...summary, ...details].join(" "),
        },
        [
          svg("path", { class: "rel-hit", d: line.path, "stroke-width": HIT_WIDTH }),
          svg("path", { class: "rel-wire", d: line.path }),
          ...drawMark(line.childEnd, relationship.childMark),
          ...drawMark(line.parentEnd, relationship.parentMark),
        ],
      );
      return { line, element };
    };

    const buildEr = () => {
      const plan = relationLayout.erLayout(model, chosen, { allNeighbors: showAll.neighbors, allColumns: showAll.columns });
      const boxes = new Map(plan.boxes.map((box) => [box.name, drawBox(box)]));
      const lines = new Map(plan.lines.map((line) => [line.id, drawLine(line)]));
      const linesOf = (neighbor) =>
        [...lines.values()].filter(({ line }) => line.neighbor === neighbor).map(({ element }) => element);
      const ordered = [...boxes.values()].flatMap(({ box, element }) => [element, ...linesOf(box.chosen ? null : box.name)]);
      const layer = svg("g", { class: "rel-layer" }, ordered);
      const items = new Map();
      for (const { box, element } of boxes.values()) items.set(element, { type: "box", name: box.name, box, element });
      for (const { line, element } of lines.values()) items.set(element, { type: "line", id: line.id, line, element });
      er = { plan, boxes, lines, layer, items };
      erHost.replaceChildren(layer);
      pointedLine = null;
      if (!lines.has(selectedLine)) selectedLine = null;
      showLine();
    };

    const showLine = () => {
      const active = pointedLine ?? selectedLine;
      for (const { rows } of er.boxes.values()) for (const row of rows.values()) row.classList.remove("lit");
      for (const [id, { element }] of er.lines) {
        element.classList.toggle("lit", id === active);
        element.setAttribute("aria-pressed", String(id === selectedLine));
      }
      const entry = er.lines.get(active);
      if (!entry) {
        const hint = er.plan.lines.length
          ? "Point at a line, or select it, to read the relationship."
          : "No relationships declared.";
        detail.replaceChildren(html("p", { className: "muted", textContent: hint }));
        return;
      }
      const { relationship } = entry.line;
      for (const pair of relationship.pairs) {
        er.boxes.get(relationship.from).rows.get(pair.from)?.classList.add("lit");
        er.boxes.get(relationship.to).rows.get(pair.to)?.classList.add("lit");
      }
      const { summary, details } = describe(relationship);
      detail.replaceChildren(
        html("p", { textContent: summary.join(" ") }),
        ...details.map((text) => html("p", { className: "muted", textContent: text })),
      );
    };

    const graphNote = () => {
      if (!model.tables.length) return "No tables in this database.";
      const { tables, missing, relationships } = graph.plan.hidden;
      const intro = model.relationships.length
        ? ""
        : "This database declares no foreign keys, so there are no links to draw.";
      const hidden = [
        tables ? plural(tables, "table") : null,
        missing ? plural(missing, "missing or view target") : null,
        relationships ? plural(relationships, "relationship") : null,
      ].filter(Boolean);
      if (!hidden.length) return intro;
      const shown = model.tables.length - tables;
      const limit = `Showing ${shown.toLocaleString()} of ${plural(model.tables.length, "table")}. Hidden: ${hidden.join(", ")}.`;
      return [limit, intro].filter(Boolean).join(" ");
    };

    const updateChrome = () => {
      const isEr = level === "er";
      for (const element of [backButton, rowsButton, key, detail]) element.hidden = !isEr;
      neighborsButton.hidden = !isEr || !er.plan.hiddenNeighbors;
      columnsButton.hidden = !isEr || !er.plan.hiddenColumns;
      if (isEr) {
        neighborsButton.textContent = `Show all ${er.plan.neighborCount} related tables`;
        columnsButton.textContent = `Show all ${er.plan.columnCount} columns`;
      }
      note.textContent = isEr ? "" : graphNote();
      note.title = note.textContent;
      stage.setAttribute(
        "aria-label",
        isEr
          ? `ER diagram of ${chosen}. Tab moves between tables and lines, Escape returns to the graph.`
          : "Graph of tables. Arrow keys move between tables, Enter opens the ER diagram.",
      );
      const chips = isEr
        ? ["ER diagram", plural(er.plan.columnCount, "column"), plural(graph.counts.get(chosen) ?? 0, "relationship")]
        : [plural(model.tables.length, "table"), plural(model.relationships.length, "relationship")];
      onView({ title: isEr ? chosen : "Relations", chips, table: isEr ? chosen : marked });
    };

    const finishTransition = () => {
      if (!transition) return;
      const { frame, oldLayer, newLayer, newCamera } = transition;
      cancelAnimationFrame(frame);
      transition = null;
      oldLayer.removeAttribute("opacity");
      oldLayer.classList.remove("leaving");
      if (oldLayer === graphLayer) graphLayer.setAttribute("display", "none");
      else oldLayer.remove();
      newLayer.removeAttribute("opacity");
      placeLayer(newLayer, newCamera);
      ghost.setAttribute("display", "none");
      updateTip();
    };

    const drawFrame = (progress) => {
      const { oldLayer, oldCamera, newLayer, newCamera, from, to, title } = transition;
      const rect = relationLayout.transitionRect(from.rect, to.rect, progress);
      placeLayer(oldLayer, followRect(oldCamera, from.rect, rect));
      placeLayer(newLayer, followRect(newCamera, to.rect, rect));
      oldLayer.setAttribute("opacity", Math.max(0, 1 - progress / HALF));
      newLayer.setAttribute("opacity", Math.max(0, (progress - HALF) / HALF));
      if (title === null) return;
      const amount = relationLayout.ease(progress);
      const mix = (a, b) => a + (b - a) * amount;
      const scale = mix(oldCamera.scale, newCamera.scale);
      for (const [name, value] of Object.entries(rect)) ghostRect.setAttribute(name, value);
      ghostRect.setAttribute("rx", CORNER * scale);
      ghostTitle.setAttribute("x", rect.x + TEXT_INSET * scale);
      ghostTitle.setAttribute("y", rect.y + mix(from.baseline * oldCamera.scale, to.baseline * newCamera.scale));
      ghostTitle.setAttribute("font-size", NAME_SIZE * scale);
      ghost.setAttribute("opacity", Math.min(1, (1 - progress) / HALF));
    };

    const animate = ({ oldLayer, oldCamera, newLayer, newCamera, from, to, title }) => {
      const end = to ?? from;
      transition = {
        oldLayer,
        oldCamera,
        newLayer,
        newCamera,
        from: from ?? end,
        to: end,
        title: from && to ? title : null,
        frame: 0,
      };
      if (prefersReducedMotion()) {
        finishTransition();
        return;
      }
      oldLayer.classList.add("leaving");
      if (transition.title !== null) {
        ghostTitle.textContent = title;
        ghost.removeAttribute("display");
      }
      updateTip();
      drawFrame(0);
      let started = null;
      const tick = (now) => {
        started ??= now;
        const progress = (now - started) / TRANSITION_MS;
        if (progress >= 1) {
          finishTransition();
          return;
        }
        drawFrame(progress);
        transition.frame = requestAnimationFrame(tick);
      };
      transition.frame = requestAnimationFrame(tick);
    };

    const nodeAnchor = (name) => {
      const node = graph.entries.get(name)?.node;
      return node ? { rect: screenRect(node, graphCamera), baseline: NODE_NAME_BASELINE } : null;
    };
    const boxAnchor = (name) => {
      const box = er.boxes.get(name)?.box;
      return box ? { rect: screenRect(box, erCamera), baseline: HEADER_BASELINE } : null;
    };

    const markNode = (name) => {
      const redraw = (target, isMarked) => {
        const entry = graph.entries.get(target);
        if (!entry) return;
        entry.element.classList.toggle("marked", isMarked);
        const label = entry.element.getAttribute("aria-label").replace(/, current table$/, "");
        entry.element.setAttribute("aria-label", isMarked ? `${label}, current table` : label);
      };
      redraw(marked, false);
      marked = name;
      redraw(marked, true);
    };

    const choose = (name) => {
      finishTransition();
      if (!has(name) || (level === "er" && name === chosen)) return;
      const isFromGraph = level === "graph";
      const from = isFromGraph ? nodeAnchor(name) : boxAnchor(name);
      const oldLayer = isFromGraph ? graphLayer : er.layer;
      const oldCamera = camera();
      highlightNode(null);
      chosen = name;
      markNode(name);
      showAll = { neighbors: false, columns: false };
      selectedLine = null;
      level = "er";
      buildEr();
      if (!isFromGraph) erHost.prepend(oldLayer);
      updateChrome();
      const { box, title } = er.boxes.get(name);
      setCamera(relationLayout.openCamera(er.plan.bounds, box, viewSize()));
      focusQuietly(er.boxes.get(name).element);
      animate({ oldLayer, oldCamera, newLayer: er.layer, newCamera: erCamera, from, to: boxAnchor(name), title });
    };

    const back = () => {
      finishTransition();
      if (level !== "er") return;
      const from = boxAnchor(chosen);
      const { title } = er.boxes.get(chosen);
      const oldLayer = er.layer;
      const name = chosen;
      level = "graph";
      chosen = null;
      graphLayer.removeAttribute("display");
      updateChrome();
      setCamera(graphCamera);
      const entry = graph.entries.get(name);
      if (entry) {
        setRover(name);
        focusQuietly(entry.element);
      } else {
        focusQuietly(stage);
        onStatus(`${name} is not drawn in the graph, which shows the ${graph.entries.size} tables with the most relationships.`);
      }
      animate({ oldLayer, oldCamera: erCamera, newLayer: graphLayer, newCamera: graphCamera, from, to: nodeAnchor(name), title });
    };

    const expand = (part) => {
      finishTransition();
      const before = part === "neighbors" ? er.boxes : er.boxes.get(chosen).rows;
      showAll = { ...showAll, [part]: true };
      buildEr();
      setCamera(erCamera);
      updateChrome();
      const { box, rows } = er.boxes.get(chosen);
      if (part === "neighbors") {
        const added = [...er.boxes.values()]
          .filter((entry) => !before.has(entry.box.name))
          .sort((a, b) => (a.box.name < b.box.name ? -1 : 1))[0];
        focusQuietly(added.element);
        reveal(added.box);
        return;
      }
      const index = box.rows.findIndex((row) => !before.has(row.name));
      focusQuietly(rows.get(box.rows[index].name));
      const y = box.y + HEADER_HEIGHT + BOX_PADDING + index * ROW_HEIGHT;
      reveal({ x: box.x, y, width: box.width, height: ROW_HEIGHT });
    };

    const fitScale = () => relationLayout.fitCamera(currentBounds(), viewSize()).scale;
    const currentBounds = () => (level === "graph" ? graph.plan.bounds : er.plan.bounds);
    const zoomTo = (point, factor) => setCamera(relationLayout.zoomAt(camera(), point, factor, fitScale()));
    const zoomBy = (factor) => {
      finishTransition();
      const { width, height } = viewSize();
      zoomTo({ x: width / 2, y: height / 2 }, factor);
    };
    const fit = () => {
      finishTransition();
      setCamera(relationLayout.fitCamera(currentBounds(), viewSize()));
    };

    const activate = (item) => {
      if (level === "graph") {
        if (item?.type === "node" && item.node.kind === "table") choose(item.name);
        return;
      }
      if (item?.type === "box" && item.box.kind !== "table") return;
      if (item?.type === "box" && !item.box.chosen) {
        choose(item.name);
        return;
      }
      selectedLine = item?.type === "line" ? item.id : null;
      showLine();
    };

    const point = (item) => {
      if (level === "graph") {
        highlightNode(item?.name ?? null);
        return;
      }
      const next = item?.type === "line" ? item.id : null;
      if (next === pointedLine) return;
      pointedLine = next;
      showLine();
    };

    const endOf = ({ line }) => {
      const isChild = line.relationship.from === chosen;
      const end = isChild ? line.parentEnd : line.childEnd;
      return { x: end.x + end.dx * STUB - REVEAL_SIZE / 2, y: end.y - REVEAL_SIZE / 2, width: REVEAL_SIZE, height: REVEAL_SIZE };
    };

    root.addEventListener("pointerdown", finishTransition, true);
    stage.addEventListener("pointerdown", (event) => {
      suppressClick = false;
      if (event.button !== 0) return;
      drag = { x: event.clientX, y: event.clientY, camera: camera(), isMoving: false };
    });
    stage.addEventListener("pointermove", (event) => {
      if (!drag) return;
      if (!event.buttons) {
        drag = null;
        return;
      }
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.isMoving && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      if (!drag.isMoving) {
        drag.isMoving = true;
        stage.setPointerCapture(event.pointerId);
        stage.classList.add("dragging");
      }
      setCamera({ ...drag.camera, x: drag.camera.x + dx, y: drag.camera.y + dy });
    });
    const endDrag = () => {
      suppressClick = Boolean(drag?.isMoving);
      drag = null;
      stage.classList.remove("dragging");
    };
    stage.addEventListener("pointerup", endDrag);
    stage.addEventListener("pointercancel", endDrag);
    stage.addEventListener("click", (event) => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      if (event.detail > 1) return;
      const target = event.detail === 0 ? event.target : document.elementFromPoint(event.clientX, event.clientY);
      activate(itemOf(target));
      if (!root.contains(document.activeElement)) focusQuietly(stage);
    });
    stage.addEventListener("pointerover", (event) => {
      if (!drag?.isMoving) point(itemOf(event.target));
    });
    stage.addEventListener("pointerleave", () => point(itemOf(document.activeElement)));
    stage.addEventListener("focusin", (event) => {
      const item = itemOf(event.target);
      if (item?.type === "node") setRover(item.name);
      point(item);
      if (!isTabbing || !item) return;
      reveal(item.node ?? item.box ?? endOf(item));
    });
    stage.addEventListener("focusout", (event) => {
      if (!isInStage(event.relatedTarget)) point(null);
    });
    stage.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        finishTransition();
        const unit = event.deltaMode ? WHEEL_LINE_HEIGHT : 1;
        const current = camera();
        if (!event.ctrlKey && !event.metaKey) {
          setCamera({ ...current, x: current.x - event.deltaX * unit, y: current.y - event.deltaY * unit });
          return;
        }
        const { left, top } = stage.getBoundingClientRect();
        const delta = Math.max(-WHEEL_ZOOM_LIMIT, Math.min(WHEEL_ZOOM_LIMIT, event.deltaY * unit));
        zoomTo({ x: event.clientX - left, y: event.clientY - top }, Math.exp(-delta * WHEEL_ZOOM_SPEED));
      },
      { passive: false },
    );

    document.addEventListener("keydown", (event) => (isTabbing = event.key === "Tab"), true);
    document.addEventListener("pointerdown", () => (isTabbing = false), true);
    root.addEventListener("keydown", (event) => {
      if (!model) return;
      finishTransition();
      if (event.key === "Escape" && level === "er") {
        event.preventDefault();
        back();
        return;
      }
      if (!isInStage(event.target)) return;
      const direction = ARROWS[event.key];
      if (direction) {
        event.preventDefault();
        if (level === "graph") moveRover(direction);
        else setCamera({ ...erCamera, x: erCamera.x + PAN[direction][0], y: erCamera.y + PAN[direction][1] });
        return;
      }
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      const item = itemOf(document.activeElement);
      if (item && !event.repeat) activate(item);
    });

    const moveRover = (direction) => {
      if (rover === null) return;
      const isOnNode = itemOf(document.activeElement)?.type === "node";
      const name = isOnNode ? relationLayout.nearestNode(graph.plan.nodes, rover, direction) : rover;
      const { node, element } = graph.entries.get(name);
      setRover(name);
      focusQuietly(element);
      reveal(node);
    };

    const has = (name) => Boolean(model?.tables.some((table) => table.name === name));

    const load = (next) => {
      fontFamily = getComputedStyle(root).fontFamily || fontFamily;
      model = next;
      buildGraph();
      const counts = new Map(graph.plan.nodes.map((node) => [node.name, 0]));
      for (const { from, to } of model.relationships) {
        for (const name of new Set([from, to])) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      graph.counts = counts;
    };

    const show = (next, current) => {
      finishTransition();
      level = "graph";
      chosen = null;
      rover = null;
      marked = current;
      er = null;
      erHost.replaceChildren();
      graphLayer.removeAttribute("display");
      load(next);
      updateChrome();
      setCamera(relationLayout.fitCamera(graph.plan.bounds, viewSize()));
    };

    const keyOf = (item) => item && JSON.stringify([item.type, item.id ?? item.name]);

    const update = (next) => {
      finishTransition();
      const hadFocus = isInStage(document.activeElement);
      const focused = keyOf(itemOf(document.activeElement));
      load(next);
      const lost = level === "er" && !has(chosen) ? chosen : null;
      if (lost !== null) {
        level = "graph";
        chosen = null;
        erHost.replaceChildren();
        graphLayer.removeAttribute("display");
      }
      if (level === "er") buildEr();
      updateChrome();
      setCamera(camera());
      if (lost !== null) {
        focusQuietly(stage);
        onStatus(`${lost} is no longer in this database. Showing the graph.`);
        return;
      }
      if (!hadFocus) return;
      const { items } = level === "graph" ? graph : er;
      const same = [...items.values()].find((item) => keyOf(item) === focused);
      focusQuietly(same?.element ?? er?.boxes.get(chosen)?.element ?? stage);
    };

    return {
      show,
      update,
      choose,
      has,
      hide: finishTransition,
      setFilter: (text) => {
        filter = text;
        applyFilter();
      },
    };
  };
})();
