/* ==========================================================================
   FAAP Dashboard — funções de gráfico (D3): Sankey, mapa, barras
   ========================================================================== */

/* ---------------- Sankey: linha de pesquisa (oficial do PPG) -> instituição estrangeira ---------------- */
const OTHER_INSTITUTIONS_LABEL = "Outras instituições";
const OTHER_LINHAS_LABEL = "Outras linhas de pesquisa";

const SANKEY_COLUMN_ORDER = ["linha", "instituicao"];
const SANKEY_COLUMN_DEFS = {
  linha: { label: "Linha de pesquisa", key: (m) => m.linha_titulo },
  instituicao: { label: "Instituição estrangeira", key: (m) => m.foreign_institution },
};

function buildSankeyGraph(matchSubset, opts) {
  // cada linha pertence a exatamente um PPG — usado pra colorir os nós de
  // "linha" pela cor do PPG dono (ver colorForPPG/buildPPGColorScale em common.js)
  const ppgByTitulo = new Map(matchSubset.map((m) => [m.linha_titulo, m.ppg_codigo]));

  const cols = SANKEY_COLUMN_ORDER.map((id) => {
    const def = SANKEY_COLUMN_DEFS[id];
    const maxN = id === "linha" ? opts.maxLinhas : opts.maxInstitutions;
    const otherLabel = id === "linha" ? OTHER_LINHAS_LABEL : OTHER_INSTITUTIONS_LABEL;
    const counts = countBy(matchSubset, def.key);
    const topList = topEntries(counts, maxN).map(([k]) => k);
    return { id, key: def.key, label: def.label, otherLabel, topSet: new Set(topList), topList };
  });

  const nodeRealTotal = new Map();
  const linkMap = new Map();
  // similaridade SBERT (linha oficial x publicação do candidato) — score já
  // vem calculado por linha_match.py, um valor por match
  const linkScoreAgg = new Map();
  const linkMatches = new Map();   // matches de cada faixa (abre a página da conexão)
  const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);

  for (const m of matchSubset) {
    const vals = cols.map((c) => (c.topSet.has(c.key(m)) ? c.key(m) : c.otherLabel));
    vals.forEach((v, i) => bump(nodeRealTotal, i + "::" + v));
    const linkKey = vals[0] + "|||" + vals[1];
    bump(linkMap, linkKey);
    if (!linkMatches.has(linkKey)) linkMatches.set(linkKey, []);
    linkMatches.get(linkKey).push(m);
    if (m.score != null) {
      const agg = linkScoreAgg.get(linkKey) || { sum: 0, n: 0 };
      agg.sum += m.score;
      agg.n += 1;
      linkScoreAgg.set(linkKey, agg);
    }
  }

  const nodes = [];
  const nodeIndex = new Map();
  cols.forEach((c, i) => {
    const order = [...c.topList, c.otherLabel].filter((n) => nodeRealTotal.has(i + "::" + n));
    order.forEach((name) => {
      nodeIndex.set(i + "::" + name, nodes.length);
      nodes.push({
        name, colId: c.id, colIndex: i,
        isFirst: i === 0, isLast: i === cols.length - 1,
        realValue: nodeRealTotal.get(i + "::" + name) || 0,
      });
    });
  });

  const OTHER_LINK_WEIGHT = 1;
  const links = [];
  const colA = cols[0], colB = cols[1];
  for (const [key, value] of linkMap.entries()) {
    const [a, b] = key.split("|||");
    const isOther = a === colA.otherLabel || b === colB.otherLabel;
    const scoreAgg = linkScoreAgg.get(key);
    links.push({
      source: nodeIndex.get("0::" + a),
      target: nodeIndex.get("1::" + b),
      value: isOther ? OTHER_LINK_WEIGHT : value,
      realValue: value,
      linha: a,
      tooltipLabel: a,
      avgSimilarity: scoreAgg ? scoreAgg.sum / scoreAgg.n : null,
      isOther,
      matches: linkMatches.get(key) || [],
    });
  }
  links.sort((a, b) => (a.isOther === b.isOther ? 0 : a.isOther ? -1 : 1));

  return { nodes, links, cols, ppgByTitulo };
}

/* Miniatura do card SBERT para o tooltip das conexões: setas com o ângulo
   θ = arccos(similaridade) + régua 0–1 com as faixas (0,3 e 0,5) e marcador. */
function miniSimilarityHTML(sim) {
  const s = Math.max(0, Math.min(1, sim));
  const deg = Math.acos(s) * 180 / Math.PI, r = deg * Math.PI / 180;
  const O = { x: 6, y: 46 }, L = 44, RA = 16;
  const px = O.x + L * Math.cos(r), py = O.y - L * Math.sin(r);
  const head = (x, y, ang) => {
    const sz = 6, w = 3, bx = x - sz * Math.cos(ang), by = y + sz * Math.sin(ang);
    const nx = -Math.sin(ang) * w, ny = -Math.cos(ang) * w;
    return `M${x.toFixed(1)},${y.toFixed(1)}L${(bx + nx).toFixed(1)},${(by + ny).toFixed(1)}L${(bx - nx).toFixed(1)},${(by - ny).toFixed(1)}Z`;
  };
  const ax = O.x + RA * Math.cos(r), ay = O.y - RA * Math.sin(r);
  const wedge = `M${O.x},${O.y}L${O.x + RA},${O.y}A${RA},${RA} 0 0 0 ${ax.toFixed(1)},${ay.toFixed(1)}Z`;
  const faixa = s >= 0.5 ? "alta" : s >= 0.3 ? "moderada" : "fraca";
  const W = 132, mx = (s * W).toFixed(1);
  return `<div class="tt-sim">
    <svg class="tt-sim__angle" viewBox="0 0 64 52" width="64" height="52" aria-hidden="true">
      <line class="tt-sim__axis" x1="${O.x}" y1="${O.y}" x2="${O.x}" y2="${O.y - L}"/>
      <path class="tt-sim__wedge" d="${wedge}"/>
      <line class="tt-sim__uea" x1="${O.x}" y1="${O.y}" x2="${O.x + L - 5}" y2="${O.y}"/>
      <path class="tt-sim__uea-h" d="${head(O.x + L, O.y, 0)}"/>
      <line class="tt-sim__pub" x1="${O.x}" y1="${O.y}" x2="${(px - 5 * Math.cos(r)).toFixed(1)}" y2="${(py + 5 * Math.sin(r)).toFixed(1)}"/>
      <path class="tt-sim__pub-h" d="${head(px, py, r)}"/>
    </svg>
    <div class="tt-sim__right">
      <div class="tt-sim__val">θ ≈ ${Math.round(deg)}° · <b>${faixa}</b></div>
      <svg class="tt-sim__gauge" viewBox="0 0 ${W} 16" width="${W}" height="16" aria-hidden="true">
        <rect class="tt-sim__b1" x="0" y="5" width="${0.3 * W}" height="6" rx="3"/>
        <rect class="tt-sim__b2" x="${0.3 * W}" y="5" width="${0.2 * W}" height="6"/>
        <rect class="tt-sim__b3" x="${0.5 * W}" y="5" width="${0.5 * W}" height="6" rx="3"/>
        <line class="tt-sim__mark" x1="${mx}" y1="1" x2="${mx}" y2="15"/>
      </svg>
      <div class="tt-sim__scale"><span>0</span><span>0,3</span><span>0,5</span><span>1</span></div>
    </div>
  </div>`;
}

function renderSankey(el, matchSubset, ppgColorInfo, opts = {}) {
  const container = d3.select(el);
  container.selectAll("*").remove();
  const width = el.clientWidth, height = el.clientHeight;

  if (!matchSubset.length || width < 10 || height < 10) {
    container.append("div").attr("class", "empty-hint").text("Nenhuma parceria potencial para os filtros selecionados.");
    return;
  }

  const maxInst = opts.maxInstitutions || 24;
  const maxLinhas = opts.maxLinhas || 22;
  const graph = buildSankeyGraph(matchSubset, { maxInstitutions: maxInst, maxLinhas });

  const HEADER_H = 30;
  const sankeyLayout = d3.sankey()
    .nodeId((d) => d.index)
    .nodeWidth(10)
    .nodePadding(10)
    .nodeSort((a, b) => (b.value || 0) - (a.value || 0))
    .extent([[150, HEADER_H], [width - 165, height - 6]]);

  const graphNodes = graph.nodes.map((d, i) => ({ ...d, index: i }));
  const graphLinks = graph.links.map((d) => ({ ...d }));
  const { nodes, links } = sankeyLayout({ nodes: graphNodes, links: graphLinks });

  const svg = container.append("svg").attr("width", width).attr("height", height);

  // cor de um nó/link de "linha" = cor do PPG dono dela (mesma cor usada na
  // checklist de PPGs e na lista de linhas — ver buildPPGColorScale/colorForPPG
  // em common.js); o balde "Outras linhas de pesquisa" fica neutro (mistura PPGs)
  const colorForName = (name) => {
    if (name === OTHER_LINHAS_LABEL) return OTHER_COLOR;
    const ppg = graph.ppgByTitulo.get(name);
    return ppg ? colorForPPG(ppg, ppgColorInfo) : OTHER_COLOR;
  };
  const colorForNode = (d) => (d.colId === "linha" ? colorForName(d.name) : CHART_NODE_NEUTRAL);
  const colorForLink = (linha) => (linha == null ? CHART_NODE_NEUTRAL : colorForName(linha));

  const headerG = svg.append("g").attr("class", "sankey-col-headers");
  graph.cols.forEach((c, i) => {
    const colNodes = nodes.filter((n) => n.colIndex === i);
    if (!colNodes.length) return;
    const cx = (d3.min(colNodes, (n) => n.x0) + d3.max(colNodes, (n) => n.x1)) / 2;
    headerG.append("text")
      .attr("class", "sankey-col-title")
      .attr("x", cx).attr("y", HEADER_H - 12).attr("text-anchor", "middle")
      .text(c.label);
  });

  const linkG = svg.append("g").attr("fill", "none");
  const linkPaths = linkG.selectAll("path")
    .data(links)
    .join("path")
    .attr("class", "sankey-link")
    .attr("pathLength", 1)
    .attr("d", d3.sankeyLinkHorizontal())
    .attr("stroke", (d) => colorForLink(d.linha))
    .attr("stroke-opacity", (d) => (d.isOther ? 0.22 : 0.42))
    .attr("stroke-width", (d) => Math.max(d.isOther ? 0.6 : 1.2, d.width));

  // entrada orgânica (só no 1º carregamento): cada conexão começa a se
  // desenhar num tempo próprio — segue a altura de origem (de cima p/ baixo)
  // com um pouco de acaso, e cada uma tem uma duração diferente
  if (isIntroAnim()) {
    const yMax = d3.max(links, (l) => l.y0) || 1;
    linkPaths
      .style("--d", (l) => Math.round(450 + (l.y0 / yMax) * 650 + Math.random() * 450) + "ms")
      .style("--dur", () => Math.round(800 + Math.random() * 700) + "ms");
  }

  const nodeG = svg.append("g");
  const nodeSel = nodeG.selectAll("g")
    .data(nodes)
    .join("g")
    .attr("class", "sankey-node")
    .style("--i", (d) => d.colIndex);

  nodeSel.append("rect")
    .attr("x", (d) => d.x0)
    .attr("y", (d) => d.y0)
    .attr("width", (d) => d.x1 - d.x0)
    .attr("height", (d) => Math.max(2, d.y1 - d.y0))
    .attr("rx", 3)
    .attr("fill", colorForNode);

  nodeSel.filter((d) => d.isFirst || d.isLast).append("text")
    .attr("x", (d) => (d.isFirst ? d.x0 - 8 : d.x1 + 8))
    .attr("y", (d) => (d.y0 + d.y1) / 2)
    .attr("dy", "0.35em")
    .attr("text-anchor", (d) => (d.isFirst ? "end" : "start"))
    .text((d) => truncateLabel(d.name, d.isFirst ? 26 : 30));

  nodeSel.append("title").text((d) => `${d.name}\n${fmt(d.realValue)} conexão(ões)`);

  function dim(predicateLink, predicateNode) {
    linkPaths.classed("is-dim", predicateLink);
    nodeSel.classed("is-dim", predicateNode);
  }

  const isClickable = (d) =>
    (d.colId === "linha" && d.name !== OTHER_LINHAS_LABEL) ||
    (d.colId === "instituicao" && d.name !== OTHER_INSTITUTIONS_LABEL);
  const activeLinhas = opts.activeLinhaTitulos || new Set();
  nodeSel.classed("is-selected", (d) =>
    (d.colId === "linha" && activeLinhas.has(d.name)) ||
    (d.colId === "instituicao" && !!opts.activeInstituicao && d.name === opts.activeInstituicao)
  );

  linkPaths
    .on("mousemove", function (ev, d) {
      dim((l) => l !== d, (n) => n !== d.source && n !== d.target);
      showTooltip(ev.clientX, ev.clientY,
        `<b>${d.tooltipLabel}</b><br>${truncateLabel(d.target.name, 40)}<br>${fmt(d.realValue)} conexão(ões)` +
        (d.avgSimilarity != null
          ? `<br>Similaridade (SBERT): ${d.avgSimilarity.toFixed(2)}` + miniSimilarityHTML(d.avgSimilarity)
          : "") +
        (opts.onLinkClick ? `<div class="tt-hint">Clique para ver as publicações</div>` : ""));
      opts.onLinkHover && opts.onLinkHover(d);
    })
    .on("mouseleave", function () { dim(() => false, () => false); hideTooltip(); opts.onLinkHover && opts.onLinkHover(null); })
    .on("click", (ev, d) => { if (!opts.onLinkClick) return; hideTooltip(); opts.onLinkClick(d); });
  if (opts.onLinkClick) linkPaths.classed("is-clickable", true);

  nodeSel
    .style("cursor", (d) => (isClickable(d) ? "pointer" : "default"))
    .on("click", (ev, d) => {
      if (!isClickable(d)) return;
      if (d.colId === "linha") opts.onLinhaClick && opts.onLinhaClick(d.name);
      else if (d.colId === "instituicao") opts.onInstituicaoClick && opts.onInstituicaoClick(d.name);
    })
    .on("mousemove", function (ev, d) {
      dim((l) => l.source !== d && l.target !== d, (n) => n !== d);
      showTooltip(ev.clientX, ev.clientY, `<b>${d.name}</b><br>${fmt(d.realValue)} conexão(ões)`);
    })
    .on("mouseleave", function () { dim(() => false, () => false); hideTooltip(); opts.onLinkHover && opts.onLinkHover(null); });
}

/* ---------------- Nuvem de palavras: ODS mais recorrentes ----------------
   items: [{ n, nome, cor, conexoes, pesquisadores }]. Layout em espiral
   (maior palavra no centro, as demais encaixadas sem sobreposição).
   opts: height, width (default: largura do el), static, onClick. */
function renderOdsWordCloud(el, items, opts = {}) {
  const W = opts.width || el.clientWidth || 400;
  const H = opts.height || 220;
  const root = d3.select(el);
  root.selectAll("*").remove();

  const data = items.filter((d) => d.conexoes > 0).sort((a, b) => b.conexoes - a.conexoes);
  if (!data.length) { root.html('<div class="empty-hint">Sem ODS para os filtros atuais.</div>'); return; }

  const size = d3.scaleSqrt()
    .domain(d3.extent(data, (d) => d.conexoes))
    .range(data.length > 1 ? [12, 34] : [30, 30]);

  const svg = root.append("svg").attr("width", W).attr("height", H).attr("class", "ods-cloud__svg");
  const placed = [];
  const PAD = 3;
  const overlaps = (r) => placed.some((p) =>
    r.x < p.x + p.w + PAD && r.x + r.w + PAD > p.x && r.y < p.y + p.h + PAD && r.y + r.h + PAD > p.y);
  const inside = (r) => r.x >= 2 && r.y >= 2 && r.x + r.w <= W - 2 && r.y + r.h <= H - 2;

  for (const d of data) {
    const text = svg.append("text")
      .attr("class", "ods-cloud__word")
      .attr("text-anchor", "middle")
      .attr("dominant-baseline", "central")
      .style("fill", d.cor)
      .text(`ODS ${d.n} - ${d.nome}`);

    let fs = size(d.conexoes);
    let spot = null;
    while (!spot && fs >= 9) {
      text.style("font-size", fs + "px");
      const bb = text.node().getBBox();
      const w = bb.width, h = bb.height * 0.82;
      if (w <= W - 8) {
        // espiral de Arquimedes achatada na proporção do painel
        for (let t = 0; t < 600; t += 0.15) {
          const r = 3 * t;
          const cx = W / 2 + r * Math.cos(t) * (W / H) * 0.6;
          const cy = H / 2 + r * Math.sin(t) * 0.6;
          const rect = { x: cx - w / 2, y: cy - h / 2, w, h };
          if (inside(rect) && !overlaps(rect)) { spot = { cx, cy, rect }; break; }
        }
      }
      if (!spot) fs -= 2;
    }
    if (!spot) { text.remove(); continue; }
    placed.push(spot.rect);

    text.attr("x", spot.cx).attr("y", spot.cy);
    // static: sem animação nem eventos (cópia serializada para o relatório)
    if (opts.static) continue;
    const animar = isIntroAnim();
    text
      .style("opacity", animar ? 0 : 1)
      .on("mousemove", (ev) => showTooltip(ev.clientX, ev.clientY,
        `<b>ODS ${d.n} · ${d.nome}</b><br>${fmt(d.conexoes)} conexão(ões)<br>${fmt(d.pesquisadores)} pesquisador(es) estrangeiro(s)`))
      .on("mouseleave", hideTooltip)
      .on("click", () => { hideTooltip(); opts.onClick && opts.onClick(d); });
    if (animar) text.transition().duration(450).delay(300 + placed.length * 35).style("opacity", 1);
  }
}

function truncateLabel(s, n) { return s.length > n ? s.slice(0, n - 1) + "…" : s; }

/* ---------------- Mapa: países estrangeiros com match ---------------- */
const _worldCache = {};
async function getWorld(detail = "110m") {
  if (!_worldCache[detail]) {
    const topo = await fetch(`lib/countries-${detail}.json`).then((r) => r.json());
    _worldCache[detail] = topojson.feature(topo, topo.objects.countries);
  }
  return _worldCache[detail];
}

/* ---------------- Mini-mapa: localização de uma instituição ---------------- */
async function renderInstitutionMap(el, lat, lon, label) {
  const container = d3.select(el);
  container.selectAll("*").remove();
  const width = el.clientWidth, height = el.clientHeight;
  if (width < 10 || height < 10) return;

  const world = await getWorld();
  const pad = 5;
  const bbox = {
    type: "Polygon",
    coordinates: [[[lon - pad, lat - pad], [lon + pad, lat - pad], [lon + pad, lat + pad], [lon - pad, lat + pad], [lon - pad, lat - pad]]],
  };
  const projection = d3.geoMercator().fitExtent([[10, 10], [width - 10, height - 10]], bbox);
  const path = d3.geoPath(projection);

  const svg = container.append("svg").attr("width", width).attr("height", height);
  svg.append("g").selectAll("path.country")
    .data(world.features)
    .join("path")
    .attr("class", "map-country")
    .attr("fill", CHART_MAP_FILL)
    .attr("stroke", CHART_MAP_BORDER)
    .attr("stroke-width", 1)
    .attr("d", path);

  const xy = projection([lon, lat]);
  const g = svg.append("g").attr("transform", `translate(${xy[0]},${xy[1]})`);
  g.append("circle").attr("r", 7).attr("fill", CHART_NODE_NEUTRAL).attr("stroke", CHART_MAP_BORDER).attr("stroke-width", 2);
  g.append("circle").attr("r", 7).attr("fill", "none").attr("stroke", CHART_NODE_NEUTRAL).attr("stroke-width", 1.4).attr("opacity", 0.5)
    .append("animate").attr("attributeName", "r").attr("values", "7;20;7").attr("dur", "2.4s").attr("repeatCount", "indefinite");

  if (label) {
    svg.append("text").attr("x", xy[0]).attr("y", xy[1] - 14).attr("text-anchor", "middle")
      .attr("class", "bar-label").style("font-weight", 800)
      .text(truncateLabel(label, 30));
  }
}

async function renderCountryMap(el, matchSubset) {
  const container = d3.select(el);
  container.selectAll("*").remove();
  const width = el.clientWidth, height = el.clientHeight;
  if (width < 10 || height < 10) return;

  let world = await getWorld();
  const counts = countBy(matchSubset, (m) => m.foreign_country);
  const maxV = d3.max([...counts.values()]) || 1;
  const colorScale = d3.scaleQuantize().domain([0, maxV]).range(GREEN_SEQUENTIAL);

  const countryNameToCount = new Map();
  for (const [pt, v] of counts) countryNameToCount.set(normalizeCountry(pt), v);

  const svg = container.append("svg").attr("width", width).attr("height", height);

  const matchedIn = (w) => w.features.filter((f) => countryNameToCount.has(normalizeCountry(f.properties.name)));
  let matchedFeatures = matchedIn(world);
  // o mapa 110m omite países pequenos (ex.: Singapura): se algum país com match não
  // tem polígono, usa a versão 50m (mais detalhada, carregada só quando necessário)
  if (matchedFeatures.length < countryNameToCount.size) {
    world = await getWorld("50m");
    matchedFeatures = matchedIn(world);
  }
  let frame = matchedFeatures.length
    ? { type: "FeatureCollection", features: matchedFeatures }
    : { type: "Sphere" };
  if (matchedFeatures.length) {
    // país minúsculo (ex.: Singapura ~0,35° de largura): amplia o enquadramento para mostrar a vizinhança
    const [[x0, y0], [x1, y1]] = d3.geoBounds(frame);
    const minSpan = 3;
    if (x1 - x0 < minSpan && y1 - y0 < minSpan) {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, h = minSpan / 2;
      frame = { type: "Polygon", coordinates: [[[cx - h, cy - h], [cx - h, cy + h], [cx + h, cy + h], [cx + h, cy - h], [cx - h, cy - h]]] };  // horário (convenção d3)
    }
  }
  const projection = d3.geoMercator().fitExtent([[10, 10], [width - 10, height - 10]], frame);
  const path = d3.geoPath(projection);

  svg.append("path").attr("class", "map-sphere").attr("d", path({ type: "Sphere" }));
  svg.append("path").attr("class", "map-graticule").attr("d", path(d3.geoGraticule10()));

  svg.selectAll("path.country")
    .data(world.features)
    .join("path")
    .attr("class", "map-country")
    .attr("d", path)
    .attr("fill", (d) => {
      const v = countryNameToCount.get(normalizeCountry(d.properties.name));
      return v ? colorScale(v) : CHART_MAP_FILL;
    })
    .attr("stroke", CHART_MAP_BORDER)
    .attr("stroke-width", 1)
    .on("mousemove", (ev, d) => {
      const v = countryNameToCount.get(normalizeCountry(d.properties.name));
      if (!v) return;
      showTooltip(ev.clientX, ev.clientY, `<b>${d.properties.name}</b><br>${fmt(v)} conexão(ões)`);
    })
    .on("mouseleave", hideTooltip);
}

function normalizeCountry(name) {
  const map = {
    Germany: "Alemanha", Ghana: "Gana", Angola: "Angola", Algeria: "Argélia",
    Mozambique: "Moçambique", "South Africa": "África do Sul", "United Kingdom": "Reino Unido", Singapore: "Singapura", Italy: "Itália",
    "United States of America": "Estados Unidos", "United States": "Estados Unidos",
    Mexico: "México", Rwanda: "Ruanda", Brazil: "Brasil", Botswana: "Botsuana",
    "Dem. Rep. Congo": "República Democrática do Congo",
  };
  return map[name] || name;
}
