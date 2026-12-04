/* ==========================================================================
   FAAP Dashboard — Página 1: orquestração de filtros e gráficos

   Cascata de filtro: PPG (agrupa todos os professores daquele PPG) -> Linha
   de pesquisa oficial daquele(s) PPG(s). Os matches (linha_matches) já
   pertencem a uma linha canônica — não a um professor isolado — então o
   mesmo conjunto de parcerias vale para todos os professores do PPG/linha.
   ========================================================================== */
(async function () {
  const { ppgs, professores, linha_matches, institutions, manaus, professorById, linhaById, capesByCode, capesOpcoes } = await loadData();
  // classificação das linhas da UEA em ODS (etl/ods_classify.py); se faltar, o painel de ODS só some
  const odsData = await fetch("../data/ods.json", { cache: "no-cache" }).then((r) => r.json()).catch(() => null);

  let filters = readFiltersFromURL();
  let profSearchText = filters.q || "";

  /* ---- se chegamos de um link do Flow Map / perfil (?professor=ID), deriva
     o filtro de PPG a partir do professor ---- */
  if (filters.professorId && filters.ppgs.size === 0) {
    const prof = professorById.get(filters.professorId);
    if (prof) filters.ppgs = new Set(prof.programas);
  }

  const ALL_PPGS = ppgs.map((p) => p.codigo).sort((a, b) => a.localeCompare(b, "pt-BR"));
  const ALL_PAISES = [...new Set(linha_matches.map((m) => m.foreign_country))].sort();
  // cor fixa por PPG (mesma cor em toda parte: checklist, lista de linhas,
  // Sankey) — calculada uma vez só, não muda com o filtro ativo
  const ppgColorInfo = buildPPGColorScale(ppgs);

  function linhasDisponiveis() {
    const codigos = filters.ppgs.size ? [...filters.ppgs] : ALL_PPGS;
    return codigos.flatMap((c) => {
      const ppg = ppgs.find((p) => p.codigo === c);
      return ppg ? ppg.linhas.map((l) => ({ ...l, ppg_codigo: c })) : [];
    });
  }

  function populateSelect(sel, options, current) {
    const el = d3.select(sel);
    el.selectAll("option:not(:first-child)").remove();
    el.selectAll(null)
      .data(options)
      .join("option")
      .attr("value", (d) => d)
      .text((d) => d);
    el.property("value", options.includes(current) ? current : "");
  }

  populateSelect("#filter-pais", ALL_PAISES, filters.pais);
  populateSelect("#filter-nivel", capesOpcoes.niveis, filters.nivel);
  populateSelect("#filter-modalidade", capesOpcoes.modalidades, filters.modalidade);
  populateSelect("#filter-situacao", capesOpcoes.situacoes, filters.situacao);
  populateSelect("#filter-conceito", capesOpcoes.conceitos.map(String), filters.conceito);

  /* ---- topbar stats ---- */
  d3.select("#topbar-stats").html(`
    <div class="topbar__stat" data-help="Número de Programas de Pós-Graduação da UEA na base."><b>${fmt(ppgs.length)}</b><small>PPGs</small></div>
    <div class="topbar__stat" data-help="Número de docentes da UEA na base, agrupados por PPG."><b>${fmt(professores.length)}</b><small>Docentes UEA</small></div>
    <div class="topbar__stat" data-help="Número de instituições estrangeiras distintas com pelo menos um pesquisador com linha de pesquisa semelhante a alguma linha oficial de um PPG da UEA."><b>${fmt(institutions.length)}</b><small>Instituições estrangeiras</small></div>
    <div class="topbar__stat" data-help="Número total de pares (linha de pesquisa do PPG, pesquisador estrangeiro) identificados como possível parceria, considerando os filtros ativos."><b>${fmt(linha_matches.length)}</b><small>Conexões</small></div>
  `);

  /* ---- eventos ---- */
  d3.select("#filter-pais").on("change", function () {
    filters.pais = this.value;
    if (filters.instituicao && filters.pais) {
      const stillValid = linha_matches.some(
        (m) => m.foreign_institution === filters.instituicao && m.foreign_country === filters.pais
      );
      if (!stillValid) filters.instituicao = "";
    }
    syncURL(); replayIntroAnim(); render();
  });
  d3.select("#filter-ods-inst").on("change", function () { filters.instituicao = this.value; syncURL(); replayIntroAnim(); render(); });
  d3.select("#prof-search").property("value", profSearchText).on("input", debounce(function (ev) {
    profSearchText = ev.target.value;
    renderProfessorList();
  }, 120));
  d3.select("#filter-nivel").on("change", function () { filters.nivel = this.value; syncURL(); replayIntroAnim(); render(); });
  d3.select("#filter-modalidade").on("change", function () { filters.modalidade = this.value; syncURL(); replayIntroAnim(); render(); });
  d3.select("#filter-situacao").on("change", function () { filters.situacao = this.value; syncURL(); replayIntroAnim(); render(); });
  d3.select("#filter-conceito").on("change", function () { filters.conceito = this.value; syncURL(); replayIntroAnim(); render(); });

  d3.select("#btn-clear-filters").on("click", clearAllFilters);
  // filtro de força da conexão (topo do Sankey): ignora relações fracas
  d3.selectAll("#forca-filter button").on("click", function () {
    const v = this.dataset.forca || "";
    if (v === (filters.forca || "")) return;
    filters.forca = v;
    syncURL(); replayIntroAnim(); render();
  });

  function clearAllFilters() {
    filters = {
      ppgs: new Set(), linhaIds: new Set(), pais: "", instituicao: "", professorId: null, q: "",
      nivel: "", modalidade: "", situacao: "", conceito: "", forca: "",
    };
    profSearchText = "";
    d3.select("#prof-search").property("value", "");
    populateSelect("#filter-pais", ALL_PAISES, "");
    populateSelect("#filter-nivel", capesOpcoes.niveis, "");
    populateSelect("#filter-modalidade", capesOpcoes.modalidades, "");
    populateSelect("#filter-situacao", capesOpcoes.situacoes, "");
    populateSelect("#filter-conceito", capesOpcoes.conceitos.map(String), "");
    syncURL(); replayIntroAnim(); render();
  }
  d3.select("#btn-report").on("click", () => {
    generateProspectingReport({
      professores: currentFilteredProfessores,
      matches: currentMatchesForReport,
      filters, professorById, linhaById, odsData,
      odsCloudSVG: odsCloudSVGForReport(),
      totals: { professores: professores.length, institutions: institutions.length },
    });
  });

  window.addEventListener("resize", debounce(render, 200));
  window.addEventListener("faap:themechange", render);
  initThemeToggle();

  function syncURL() {
    const qs = filtersToURL(filters);
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : ""));
  }

  function togglePPG(codigo) {
    filters.ppgs.has(codigo) ? filters.ppgs.delete(codigo) : filters.ppgs.add(codigo);
    // uma linha selecionada que não pertence mais a nenhum PPG ativo some do filtro
    if (filters.ppgs.size) {
      const codigosAtivos = filters.ppgs;
      for (const id of [...filters.linhaIds]) {
        const linha = linhaById.get(id);
        if (!linha || !codigosAtivos.has(linha.ppg_codigo)) filters.linhaIds.delete(id);
      }
    }
    syncURL(); replayIntroAnim(); render();
  }
  function toggleLinha(linhaId) {
    filters.linhaIds.has(linhaId) ? filters.linhaIds.delete(linhaId) : filters.linhaIds.add(linhaId);
    syncURL(); replayIntroAnim(); render();
  }
  function toggleLinhaByTitulo(titulo) {
    const linha = linhasDisponiveis().find((l) => l.titulo === titulo);
    if (linha) toggleLinha(linha.id);
  }
  function toggleInstituicao(inst) {
    filters.instituicao = filters.instituicao === inst ? "" : inst;
    syncURL(); replayIntroAnim(); render();
  }

  /* ---- estado corrente derivado, preenchido a cada render() ---- */
  let currentFilteredProfessores = [];
  let currentMatchesForReport = [];
  let currentOdsCloudItems = [];

  function render() {
    currentFilteredProfessores = applyProfessorFilters(professores, filters, capesByCode);
    const linhasAtuais = linhasDisponiveis();
    const linhaIdsAtuais = new Set(linhasAtuais.map((l) => l.id));

    // matches para os painéis/gráficos: respeita PPG + linha + país + instituição
    const matchesForCharts = applyLinhaMatchFilters(linha_matches, filters)
      .filter((m) => linhaIdsAtuais.has(m.linha_id));
    currentMatchesForReport = matchesForCharts;

    renderPPGChecklist();
    renderLinhasList(linhasAtuais, matchesForCharts);
    renderProfessorList();
    renderForeignRanking(matchesForCharts);

    renderSankey(document.getElementById("sankey-chart"), matchesForCharts, ppgColorInfo, {
      onLinhaClick: toggleLinhaByTitulo,
      onInstituicaoClick: toggleInstituicao,
      activeLinhaTitulos: new Set([...filters.linhaIds].map((id) => linhaById.get(id)?.titulo).filter(Boolean)),
      activeInstituicao: filters.instituicao,
      onLinkHover: updateSbertCard,
      onLinkClick: openConexao,
    });
    updateSbertCard(null);
    renderCountryMap(document.getElementById("map-chart"), matchesForCharts);
    renderOdsPanel(matchesForCharts, linhaIdsAtuais);
    renderOdsCloud(matchesForCharts);
    renderActiveFilters();

    d3.select("#sankey-hint").text(`${fmt(matchesForCharts.length)} conexões`);
    d3.selectAll("#forca-filter button")
      .classed("is-active", function () { return this.dataset.forca === (filters.forca || ""); })
      .attr("aria-pressed", function () { return this.dataset.forca === (filters.forca || ""); });
    d3.select("#prof-count-hint").text(`${fmt(currentFilteredProfessores.length)} / ${fmt(professores.length)}`);
  }

  /* ---- painel ODS: pesquisadores estrangeiros distintos por ODS (via linha da UEA → ODS) ---- */
  function renderOdsPanel(matchesForCharts, linhaIdsAtuais) {
    const panel = document.getElementById("ods-panel");
    if (!odsData) { panel.style.display = "none"; return; }

    // opções de universidade: respeita PPG + linha + país, mas NÃO a própria instituição escolhida
    const semInst = applyLinhaMatchFilters(linha_matches, { ...filters, instituicao: "" })
      .filter((m) => linhaIdsAtuais.has(m.linha_id));
    const nomes = [...new Set(semInst.map((m) => m.foreign_institution))].sort((a, b) => a.localeCompare(b, "pt-BR"));
    if (filters.instituicao && !nomes.includes(filters.instituicao)) nomes.unshift(filters.instituicao);
    const sel = d3.select("#filter-ods-inst");
    sel.selectAll("option:not(:first-child)").remove();
    sel.selectAll(null).data(nomes).join("option").attr("value", (d) => d).text((d) => d);
    sel.property("value", filters.instituicao || "");

    const porOds = new Map(odsData.ods.map((o) => [o.n, new Set()]));
    for (const m of matchesForCharts) {
      const c = odsData.linhas[m.linha_id];
      if (!c) continue;
      const autor = m.foreign_author_openalex_id || m.foreign_author_name;
      for (const o of c.ods) porOds.get(o.n).add(autor);
    }

    const qs = filters.pais ? `&pais=${encodeURIComponent(filters.pais)}` : "";
    const grid = document.getElementById("ods-mini-grid");
    grid.innerHTML = odsData.ods.map((o, i) => {
      const n = porOds.get(o.n).size;
      const tip = `ODS ${o.n} · ${o.nome} — ${n} pesquisador${n === 1 ? "" : "es"} estrangeiro${n === 1 ? "" : "s"}`;
      return `<button type="button" class="ods-tile${n ? "" : " is-empty"}" style="--i:${i}" title="${tip}" aria-label="${tip}"
          onclick="location.href='ods.html?ods=${o.n}${qs}'">
          <img src="${o.imagem}" alt="ODS ${o.n}" loading="lazy" /><span class="ods-tile__count">${fmt(n)}</span></button>`;
    }).join("") +
      `<div class="ods-logo"><img src="image/ods/ods.png" alt="Objetivos de Desenvolvimento Sustentável" /></div>`;
    document.getElementById("ods-panel-link").href = "ods.html" + (filters.pais ? `?pais=${encodeURIComponent(filters.pais)}` : "");
  }

  /* ---- nuvem de ODS: conexões por ODS, com todos os filtros (inclusive os da CAPES) ---- */
  function renderOdsCloud(matchesForCharts) {
    const card = document.getElementById("ods-cloud-card");
    if (!odsData) { card.style.display = "none"; return; }

    const { items, subset } = odsCloudItems(matchesForCharts);
    currentOdsCloudItems = items;
    const qs = filters.pais ? `&pais=${encodeURIComponent(filters.pais)}` : "";
    renderOdsWordCloud(document.getElementById("ods-cloud"), items, {
      onClick: (d) => { location.href = `ods.html?ods=${d.n}${qs}`; },
    });
    const nOds = items.filter((d) => d.conexoes > 0).length;
    d3.select("#ods-cloud-hint").text(nOds ? `${nOds} ODS · ${fmt(subset.length)} conexões` : "");
  }

  /* mesma nuvem, desenhada fora da tela na largura do relatório e serializada em SVG */
  function odsCloudSVGForReport() {
    if (!odsData || !currentOdsCloudItems.some((d) => d.conexoes > 0)) return null;
    const W = 900, H = 300;
    const tmp = document.createElement("div");
    tmp.style.cssText = `position:absolute;left:-9999px;top:0;width:${W}px;`;
    document.body.appendChild(tmp);
    try {
      renderOdsWordCloud(tmp, currentOdsCloudItems, { width: W, height: H, static: true });
      const svg = tmp.querySelector("svg");
      if (!svg) return null;
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.removeAttribute("width"); svg.removeAttribute("height");
      return svg.outerHTML;
    } finally {
      tmp.remove();
    }
  }

  function odsCloudItems(matchesForCharts) {
    const capesActive = filters.nivel || filters.modalidade || filters.situacao || filters.conceito;
    const subset = capesActive
      ? matchesForCharts.filter((m) => ppgMatchesCapesFilters(m.ppg_codigo, capesByCode, filters))
      : matchesForCharts;

    const conexoes = new Map(odsData.ods.map((o) => [o.n, 0]));
    const autores = new Map(odsData.ods.map((o) => [o.n, new Set()]));
    for (const m of subset) {
      const c = odsData.linhas[m.linha_id];
      if (!c) continue;
      for (const o of c.ods) {
        conexoes.set(o.n, conexoes.get(o.n) + 1);
        autores.get(o.n).add(m.foreign_author_openalex_id || m.foreign_author_name);
      }
    }
    const items = odsData.ods.map((o) => ({
      n: o.n, nome: o.nome, cor: o.cor, conexoes: conexoes.get(o.n), pesquisadores: autores.get(o.n).size,
    }));
    return { items, subset };
  }

  /* ---- barra de filtros selecionados (abaixo dos cards de estatística) ---- */
  function renderActiveFilters() {
    const chips = [];
    const selects = { nivel: "#filter-nivel", modalidade: "#filter-modalidade", situacao: "#filter-situacao", conceito: "#filter-conceito", pais: "#filter-pais" };
    const clearField = (key) => () => {
      filters[key] = "";
      if (selects[key]) d3.select(selects[key]).property("value", "");
      syncURL(); replayIntroAnim(); render();
    };
    for (const c of [...filters.ppgs].sort((a, b) => a.localeCompare(b, "pt-BR"))) {
      chips.push({ tipo: "PPG", valor: c, remove: () => togglePPG(c) });
    }
    if (filters.nivel) chips.push({ tipo: "Nível", valor: filters.nivel, remove: clearField("nivel") });
    if (filters.modalidade) chips.push({ tipo: "Modalidade", valor: filters.modalidade, remove: clearField("modalidade") });
    if (filters.situacao) chips.push({ tipo: "Situação", valor: filters.situacao, remove: clearField("situacao") });
    if (filters.conceito) chips.push({ tipo: "Conceito CAPES", valor: filters.conceito, remove: clearField("conceito") });
    for (const id of filters.linhaIds) {
      chips.push({ tipo: "Linha", valor: linhaById.get(id)?.titulo || id, remove: () => toggleLinha(id) });
    }
    if (filters.forca) {
      chips.push({
        tipo: "Força da conexão",
        valor: filters.forca === "alta" ? "só altas (≥ 0,50)" : "sem as fracas (≥ 0,30)",
        remove: clearField("forca"),
      });
    }
    if (filters.pais) chips.push({ tipo: "País", valor: filters.pais, remove: clearField("pais") });
    if (filters.instituicao) chips.push({ tipo: "Universidade", valor: filters.instituicao, remove: clearField("instituicao") });

    const bar = d3.select("#active-filters").html("");
    bar.append("span").attr("class", "filterbar__label").text("Filtros selecionados");
    if (!chips.length) { bar.append("span").attr("class", "filterbar__empty").text("nenhum — mostrando toda a base"); return; }

    for (const c of chips) {
      const chip = bar.append("span").attr("class", "filter-chip").attr("title", `${c.tipo}: ${c.valor}`);
      chip.append("small").text(c.tipo);
      chip.append("span").text(c.valor);
      chip.append("button").attr("type", "button").attr("aria-label", `Remover filtro ${c.tipo}: ${c.valor}`)
        .text("×").on("click", c.remove);
    }
    if (chips.length > 1) {
      bar.append("button").attr("type", "button").attr("class", "filterbar__clear").text("Limpar tudo").on("click", clearAllFilters);
    }
  }

  function capesConceitoBadge(codigo) {
    const p = capesByCode.get(codigo.normalize("NFC"));
    if (!p || p.conceito == null) return "";
    const label = String(p.conceito).replace(/"/g, "&quot;");
    const nome = (p.nome || "").replace(/"/g, "&quot;");
    if (label === "A") {
      return `<small class="ppg-grade ppg-grade--pending" title="Conceito CAPES ainda não atribuído (curso novo) · ${nome}">A</small>`;
    }
    return `<small class="ppg-grade" title="Conceito CAPES ${label} · Avaliação Quadrienal 2021-2024 · ${nome}">${label}</small>`;
  }

  function renderPPGChecklist() {
    const capesActive = filters.nivel || filters.modalidade || filters.situacao || filters.conceito;

    const rows = d3.select("#filter-ppg-list")
      .selectAll(".checkrow")
      .data(ALL_PPGS, (d) => d)
      .join("label")
      .attr("class", "checkrow");

    rows
      .classed("checkrow--dim", (d) => capesActive && !ppgMatchesCapesFilters(d, capesByCode, filters))
      .html((d) => `
        <input type="checkbox" ${filters.ppgs.has(d) ? "checked" : ""} />
        <span class="dot" style="background:${colorForPPG(d, ppgColorInfo)}"></span>
        <span>${d}</span>${capesConceitoBadge(d)}`);
    rows.select("input").on("change", (_, d) => togglePPG(d));

    d3.select("#ppg-count-hint").text(filters.ppgs.size ? `${filters.ppgs.size} selecionado(s)` : "");
  }

  /* ---- card SBERT: setas + ângulo (θ = arccos sim) e régua com faixas ---- */
  const sbertAngle = (function () {
    const svgEl = document.getElementById("sbert-angle");
    if (!svgEl) return null;
    const svg = d3.select(svgEl);
    const O = { x: 40, y: 116 }, L = 112, R_ARC = 34;
    const ponta = (deg) => ({ x: O.x + L * Math.cos(deg * Math.PI / 180), y: O.y - L * Math.sin(deg * Math.PI / 180) });
    const cabeca = (deg) => {            // triângulo da ponta da seta
      const r = deg * Math.PI / 180, p = ponta(deg), s = 9, w = 4.5;
      const bx = p.x - s * Math.cos(r), by = p.y + s * Math.sin(r);
      const nx = -Math.sin(r) * w, ny = -Math.cos(r) * w;
      return `M${p.x},${p.y}L${bx + nx},${by + ny}L${bx - nx},${by - ny}Z`;
    };
    const arco = d3.arc().innerRadius(0).outerRadius(R_ARC);

    // eixos de referência leves (0° e 90°)
    svg.append("line").attr("class", "sbert-angle__axis")
      .attr("x1", O.x).attr("y1", O.y).attr("x2", O.x).attr("y2", O.y - L - 6);
    svg.append("text").attr("class", "sbert-angle__tick").attr("x", O.x - 6).attr("y", O.y - L + 6)
      .attr("text-anchor", "end").text("90°");
    svg.append("text").attr("class", "sbert-angle__tick").attr("x", O.x + L + 4).attr("y", O.y + 4).text("0°");
    const wedge = svg.append("path").attr("class", "sbert-angle__wedge").attr("transform", `translate(${O.x},${O.y})`);
    // vetor fixo: linha de pesquisa da UEA (horizontal)
    svg.append("line").attr("class", "sbert-angle__vec sbert-angle__vec--uea")
      .attr("x1", O.x).attr("y1", O.y).attr("x2", O.x + L - 8).attr("y2", O.y);
    svg.append("path").attr("class", "sbert-angle__head sbert-angle__head--uea").attr("d", cabeca(0));
    svg.append("text").attr("class", "sbert-angle__lbl sbert-angle__lbl--uea")
      .attr("x", O.x + L).attr("y", O.y + 15).attr("text-anchor", "end").text("linha UEA");
    // vetor móvel: publicação do pesquisador estrangeiro
    const vec = svg.append("line").attr("class", "sbert-angle__vec sbert-angle__vec--pub").attr("x1", O.x).attr("y1", O.y);
    const head = svg.append("path").attr("class", "sbert-angle__head sbert-angle__head--pub");
    const lblPub = svg.append("text").attr("class", "sbert-angle__lbl sbert-angle__lbl--pub").text("publicação");
    const lblTheta = svg.append("text").attr("class", "sbert-angle__theta");
    svg.append("circle").attr("class", "sbert-angle__origin").attr("cx", O.x).attr("cy", O.y).attr("r", 3);

    let atual = 90;
    function desenhar(deg, ativo) {
      const p = ponta(deg), r = deg * Math.PI / 180;
      vec.attr("x2", p.x - 8 * Math.cos(r)).attr("y2", p.y + 8 * Math.sin(r));
      head.attr("d", cabeca(deg));
      lblPub.attr("x", p.x + 6 * Math.cos(r) + 2).attr("y", p.y - 6 * Math.sin(r) - 2)
        .attr("text-anchor", deg > 60 ? "start" : "start");
      // d3.arc mede a partir do eixo vertical, no sentido horário
      wedge.attr("d", arco({ startAngle: Math.PI / 2 - r, endAngle: Math.PI / 2 }));
      const m = (deg / 2) * Math.PI / 180, rt = R_ARC + 14;
      lblTheta.attr("x", O.x + rt * Math.cos(m)).attr("y", O.y - rt * Math.sin(m) + 4)
        .text(ativo ? `θ ≈ ${Math.round(deg)}°` : "θ");
      svg.classed("is-idle", !ativo);
    }
    desenhar(atual, false);

    return function atualizar(sim) {
      const ativo = sim != null;
      const alvo = ativo ? Math.acos(Math.max(0, Math.min(1, sim))) * 180 / Math.PI : 90;
      const de = atual;
      atual = alvo;
      svg.interrupt().transition().duration(520).ease(d3.easeCubicOut)
        .tween("angulo", () => { const i = d3.interpolateNumber(de, alvo); return (t) => desenhar(i(t), ativo); });
    };
  })();

  /* clique numa faixa do Sankey: abre a página com as publicações que geraram a ligação */
  const matchIndex = new Map(linha_matches.map((m, i) => [m, i]));
  function openConexao(link) {
    const q = new URLSearchParams(filtersToURL(filters));
    q.set("cl", link.linha);
    q.set("ci", link.target.name);
    try {
      sessionStorage.setItem("conexao", JSON.stringify({
        cl: link.linha, ci: link.target.name,
        ids: (link.matches || []).map((m) => matchIndex.get(m)),
      }));
    } catch (e) { /* sem sessionStorage: a página refaz pelos filtros da URL */ }
    location.href = `conexao.html?${q.toString()}`;
  }

  function updateSbertCard(link) {
    const scoreEl = document.getElementById("sbert-score");
    const markerEl = document.getElementById("sbert-marker");
    const pairEl = document.getElementById("sbert-pair");
    const hintEl = document.getElementById("sbert-hint");
    if (!scoreEl) return;
    const bandLabels = document.querySelectorAll(".sbert-gauge__bands span");

    // card fica abaixo da nuvem de ODS, longe do Sankey: ao tirar o mouse da
    // conexão, mantém o último par mostrado (só volta ao estado vazio sem dados)
    if (!link && scoreEl.dataset.temPar) return;
    if (!link || link.avgSimilarity == null) {
      delete scoreEl.dataset.temPar;
      scoreEl.textContent = "—";
      scoreEl.style.color = "";
      markerEl.classList.remove("is-on");
      bandLabels.forEach((s) => s.classList.remove("is-on"));
      hintEl.textContent = "";
      pairEl.innerHTML = "Passe o mouse sobre uma conexão entre <b>Linha de pesquisa</b> e <b>Instituição estrangeira</b>.";
      sbertAngle && sbertAngle(null);
      return;
    }

    const sim = Math.max(0, Math.min(1, link.avgSimilarity));
    const faixa = sim >= 0.5 ? "high" : sim >= 0.3 ? "mid" : "low";
    scoreEl.dataset.temPar = "1";
    scoreEl.textContent = sim.toFixed(3).replace(".", ",");
    scoreEl.style.color = sim >= 0.3 ? "var(--ink-primary)" : "var(--ink-muted)";
    markerEl.style.left = `${(sim * 100).toFixed(1)}%`;
    markerEl.classList.add("is-on");
    bandLabels.forEach((s) => s.classList.toggle("is-on", s.dataset.band === faixa));
    hintEl.textContent = `${fmt(link.realValue)} conexão(ões)`;
    pairEl.innerHTML = `<b>${link.tooltipLabel}</b> ↔ ${link.target.name}`;
    sbertAngle && sbertAngle(sim);
  }

  function renderLinhasList(linhasAtuais, matchSubset) {
    const counts = countBy(matchSubset, (m) => m.linha_id);

    const linhasOrdenadas = [...linhasAtuais].sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0));

    const wrap = d3.select("#linhas-list");
    if (!linhasOrdenadas.length) { wrap.html('<div class="empty-hint">Nenhuma linha de pesquisa para os filtros atuais.</div>'); return; }

    const rows = wrap.selectAll(".pickrow").data(linhasOrdenadas, (d) => d.id).join("div")
      .attr("class", (d) => "pickrow" + (filters.linhaIds.has(d.id) ? " is-active" : ""));
    rows.attr("title", (d) => d.descricao || d.titulo);
    rows.html((d) => `
      <span class="dot" style="background:${colorForPPG(d.ppg_codigo, ppgColorInfo)}"></span>
      <span class="label">${d.titulo}</span><span class="count">${fmt(counts.get(d.id) || 0)}</span>`);
    rows.on("click", (_, d) => toggleLinha(d.id));
  }

  function renderProfessorList() {
    const filtered = currentFilteredProfessores.filter((p) =>
      !profSearchText || p.nome.toLowerCase().includes(profSearchText.toLowerCase())
    ).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

    const wrap = d3.select("#prof-list");
    if (!filtered.length) { wrap.html('<div class="empty-hint">Nenhum docente encontrado.</div>'); return; }

    const rows = wrap.selectAll(".pickrow").data(filtered, (d) => d.id).join("div")
      .attr("class", "pickrow");
    rows.html((d) => `
      <span class="dot" style="background:var(--accent)"></span>
      <span class="label" title="${d.nome} · ${d.programas.join(', ')}">${d.nome}</span>
      ${d.orcid
        ? `<a class="orcid-link" href="https://orcid.org/${d.orcid}" target="_blank" rel="noopener" title="Perfil ORCID de ${d.nome}"><img src="image/orcid-icon.webp" alt="ORCID" class="orcid-icon" /></a>`
        : `<span class="orcid-link orcid-link--empty" title="ORCID não cadastrado"></span>`}`);
    rows.select(".orcid-link").on("click", (ev) => ev.stopPropagation());
    rows.style("cursor", "pointer").on("click", (_, d) => { location.href = `docente.html?id=${d.id}`; });
  }

  function renderForeignRanking(matchSubset) {
    const byAuthor = new Map();
    for (const m of matchSubset) {
      const key = m.foreign_author_orcid || m.foreign_author_name;
      if (!byAuthor.has(key)) {
        byAuthor.set(key, {
          nome: m.foreign_author_name, instituicao: m.foreign_institution,
          oaId: (m.foreign_author_openalex_id || "").split("/").pop(), count: 0,
        });
      }
      byAuthor.get(key).count += 1;
    }
    const ranked = [...byAuthor.values()].sort((a, b) => b.count - a.count).slice(0, 12);

    const wrap = d3.select("#foreign-ranking");
    if (!ranked.length) { wrap.html('<div class="empty-hint">Sem pesquisadores para os filtros atuais.</div>'); return; }

    if (isIntroAnim()) wrap.selectAll(".rank").remove(); // recria as linhas para a animação rodar de novo
    const rows = wrap.selectAll(".rank").data(ranked, (d) => d.nome).join("div").attr("class", "rank");
    rows.style("--i", (_, i) => i).style("cursor", "pointer").on("click", (_, d) => {
      const q = new URLSearchParams({ oa: d.oaId, name: d.nome });
      location.href = `professor.html?${q.toString()}`;
    });
    rows.html((d, i) => `
      <span class="rank__pos">${i + 1}</span>
      <span class="rank__name" title="${d.nome} · ${d.instituicao}">${d.nome}</span>
      <span class="rank__val">${d.count}</span>`);
  }

  render();
})();
