/* ==========================================================================
   Página "Conexão": publicações que geraram uma ligação do Sankey
   (linha de pesquisa da UEA × instituição parceira). Aberta pelo clique
   numa faixa do Sankey do painel.
   ========================================================================== */
(async function () {
  const { linha_matches, linhaById, ppgByCodigo } = await loadData();
  initThemeToggle();
  wireBackButton();

  const params = new URLSearchParams(location.search);
  const cl = params.get("cl") || "";   // linha (título) ou "Outras linhas de pesquisa"
  const ci = params.get("ci") || "";   // instituição ou "Outras instituições"
  const linhaOutras = cl === OTHER_LINHAS_LABEL;
  const instOutras = ci === OTHER_INSTITUTIONS_LABEL;

  // 1º: exatamente os matches da faixa clicada (guardados pelo painel);
  // 2º (link aberto direto/compartilhado): refaz pelos filtros da URL
  let matches = null;
  let aproximado = false;
  try {
    const s = JSON.parse(sessionStorage.getItem("conexao") || "null");
    if (s && s.cl === cl && s.ci === ci && Array.isArray(s.ids)) {
      matches = s.ids.map((i) => linha_matches[i]).filter(Boolean);
    }
  } catch (e) { /* sessionStorage indisponível */ }
  if (!matches) {
    const filters = readFiltersFromURL();
    matches = applyLinhaMatchFilters(linha_matches, filters).filter((m) =>
      (linhaOutras || m.linha_titulo === cl) && (instOutras || m.foreign_institution === ci));
    aproximado = linhaOutras || instOutras;
  }

  if (!cl || !ci || !matches.length) {
    document.querySelector("main").innerHTML =
      '<div class="empty-hint" style="padding:80px; font-size:14px;">Conexão não encontrada. Volte ao painel e clique numa faixa do Sankey.</div>';
    return;
  }

  const forca = params.get("forca");
  const faixa = (s) => (s >= 0.5 ? "high" : s >= 0.3 ? "mid" : "low");
  const faixaNome = { high: "alta", mid: "moderada", low: "fraca" };
  const fmtSim = (s) => (s == null ? "—" : s.toFixed(3).replace(".", ","));
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  /* ---------------- cabeçalho ---------------- */
  const scores = matches.map((m) => m.score).filter((s) => s != null);
  const media = scores.length ? d3.mean(scores) : null;
  const autores = new Set(matches.map((m) => m.foreign_author_openalex_id || m.foreign_author_name));
  const titulos = new Set(matches.map((m) => (m.sample_work_title || "").toLowerCase()).filter(Boolean));
  const altas = scores.filter((s) => s >= 0.5).length;

  d3.select("#topbar-stats").html(`
    <div class="topbar__stat"><b>${fmt(matches.length)}</b><small>Conexões</small></div>
    <div class="topbar__stat"><b>${fmt(titulos.size)}</b><small>Publicações</small></div>
    <div class="topbar__stat"><b>${fmt(autores.size)}</b><small>Pesquisadores</small></div>
    <div class="topbar__stat"><b>${fmtSim(media)}</b><small>Similaridade média</small></div>
    <div class="topbar__stat"><b>${fmt(altas)}</b><small>Altas (≥ 0,50)</small></div>
  `);

  const linhaUnica = !linhaOutras && matches[0] ? linhaById.get(matches[0].linha_id) : null;
  const ppg = linhaUnica ? ppgByCodigo.get(matches[0].ppg_codigo) : null;
  const paises = [...new Set(matches.map((m) => m.foreign_country))];
  document.title = `${cl} × ${ci} · ${document.title}`;
  d3.select("#c-linha").text(cl);
  d3.select("#c-inst").text(ci);
  const sub = [];
  if (ppg) sub.push(ppg.nome || `PPG ${ppg.codigo}`);
  else if (linhaUnica) sub.push(`PPG ${matches[0].ppg_codigo}`);
  sub.push(paises.length === 1 ? paises[0] : `${paises.length} países`);
  if (forca) sub.push(forca === "alta" ? "só conexões altas (≥ 0,50)" : "sem as conexões fracas (≥ 0,30)");
  d3.select("#c-sub").text(sub.join(" · "));
  if (aproximado) {
    d3.select("#c-note").style("display", null)
      .text("Link aberto fora do painel: a lista mostra todas as conexões com os filtros do link, não só as que estavam agrupadas em “Outras”.");
  }

  if (media != null) {
    d3.select("#c-score").text(fmtSim(media)).attr("data-band", faixa(media));
    d3.select("#c-marker").style("left", `${(Math.max(0, Math.min(1, media)) * 100).toFixed(1)}%`).classed("is-on", true);
    d3.selectAll("#c-gauge .sbert-gauge__bands span").classed("is-on", function () { return this.dataset.band === faixa(media); });
  }

  /* ---------------- lista ---------------- */
  const PAGE = 150;
  let limite = PAGE;
  let ordem = "score";
  let busca = "";

  d3.select("#c-search").on("input", debounce(function () { busca = this.value.trim().toLowerCase(); limite = PAGE; renderLista(); }, 150));
  d3.select("#c-sort").on("change", function () { ordem = this.value; limite = PAGE; renderLista(); });
  d3.select("#c-more").on("click", () => { limite += PAGE; renderLista(false); });

  function renderLista(animar = true) {
    let lista = matches;
    if (busca) {
      lista = lista.filter((m) =>
        [m.sample_work_title, m.foreign_author_name, m.foreign_institution, m.linha_titulo]
          .some((v) => (v || "").toLowerCase().includes(busca)));
    }
    const cmp = {
      score: (a, b) => (b.score ?? -1) - (a.score ?? -1),
      autor: (a, b) => (a.foreign_author_name || "").localeCompare(b.foreign_author_name || "", "pt-BR"),
      titulo: (a, b) => (a.sample_work_title || "").localeCompare(b.sample_work_title || "", "pt-BR"),
    }[ordem];
    lista = [...lista].sort(cmp);

    d3.select("#c-list-hint").text(busca ? `${fmt(lista.length)} de ${fmt(matches.length)}` : `${fmt(lista.length)} conexões`);
    const visiveis = lista.slice(0, limite);
    if (animar && INTRO_ANIM_OK) replayIntroAnim();

    const el = document.getElementById("c-list");
    if (!visiveis.length) { el.innerHTML = '<div class="empty-hint">Nenhuma publicação para essa busca.</div>'; }
    else el.innerHTML = visiveis.map((m, i) => itemHtml(m, i)).join("");
    d3.select("#c-more").style("display", lista.length > limite ? null : "none")
      .text(`Mostrar mais ${fmt(Math.min(PAGE, lista.length - limite))}`);
  }

  function itemHtml(m, i) {
    const s = m.score;
    const b = s == null ? "low" : faixa(s);
    const titulo = esc(m.sample_work_title || "(publicação sem título)");
    const doi = m.sample_work_doi ? String(m.sample_work_doi).replace(/^https?:\/\/(dx\.)?doi\.org\//, "") : "";
    const tituloHtml = doi
      ? `<a href="https://doi.org/${esc(doi)}" target="_blank" rel="noopener">${titulo}</a>`
      : titulo;
    const oa = (m.foreign_author_openalex_id || "").split("/").pop();
    const perfil = `professor.html?${new URLSearchParams({ oa, name: m.foreign_author_name || "" }).toString()}`;
    const meta = [
      `<a href="${perfil}" class="conn-item__author">${esc(m.foreign_author_name || "—")}</a>`,
      instOutras || !ci ? `<span>${esc(m.foreign_institution)} · ${esc(m.foreign_country)}</span>` : "",
      linhaOutras ? `<span>Linha: ${esc(m.linha_titulo)}</span>` : "",
      doi ? `<a href="https://doi.org/${esc(doi)}" target="_blank" rel="noopener">DOI ↗</a>` : '<span class="muted">sem DOI</span>',
      m.foreign_author_openalex_id
        ? `<a href="${esc(m.foreign_author_openalex_id)}" target="_blank" rel="noopener">OpenAlex ↗</a>` : "",
    ].filter(Boolean);
    return `<div class="conn-item" style="--i:${i}">
      <div class="conn-score" data-band="${b}" title="Similaridade SBERT entre a linha de pesquisa e esta publicação">
        <b>${fmtSim(s)}</b><small>${faixaNome[b]}</small>
        <span class="conn-score__bar"><span style="width:${s == null ? 0 : (Math.max(0, Math.min(1, s)) * 100).toFixed(1)}%"></span></span>
      </div>
      <div>
        <div class="conn-item__title">${tituloHtml}</div>
        <div class="conn-item__meta">${meta.join("")}</div>
      </div>
    </div>`;
  }

  renderLista();
  endIntroAnimSoon();

  function wireBackButton() {
    d3.select("#btn-back").on("click", (ev) => {
      ev.preventDefault();
      if (document.referrer && document.referrer.includes(location.host)) history.back();
      else location.href = "index.html";
    });
  }
})();
