"""Match de LINHA DE PESQUISA (nome + descrição oficial do PPG) x pesquisadores
estrangeiros, via OpenAlex + rerank semântico (Sentence-BERT).

Substitui o critério antigo (keywords OpenAlex do histórico de publicações de UM
professor) por um critério por linha: o texto oficial da linha (título + descrição,
de DATA BASE UEA/PPGS_LINHAS/output/ppgs_linhas.json) vira a "assinatura" comparada
contra o `sample_title` de cada candidato estrangeiro — o mesmo mecanismo de
MATCHING/rerank.py já usado pelos scripts *_match.py por país, só trocando a origem
do texto de busca. Um match de linha vale para TODOS os professores daquele PPG,
não para um professor isolado.

Fontes (mesmos alvos já usados pelos scripts *_match.py existentes, reaproveitando
os arquivos de cache já populados de cada um — só adiciona chaves novas):
  Alemanha (país inteiro), Gana (University of Ghana), Argélia (Univ. of Algiers),
  Moçambique (Eduardo Mondlane), África do Sul (Johannesburg + Stellenbosch),
  Angola (Katyavala Bwila), Reino Unido (8 universidades), Singapura (NUS, NTU, SMU, SUTD, SIT, SUSS, LASALLE+NAFA=UAS, JCU, INSEAD, SP Jain),
  Itália (Sapienza, Pisa, G. d'Annunzio Chieti-Pescara, Bologna, Padova),
  Estados Unidos (Harvard, MIT, NYU, Boston University, Northeastern, Tufts, Boston College,
  Lesley, Bunker Hill CC, Cambridge College),
  China (Tsinghua, Peking, Zhejiang, Nanjing, Hainan Medical, Sun Yat-sen, Hainan,
  South China Agricultural), México (Universidad Mundial), Ruanda (University of Rwanda),
  Brasil (UFT, UFVJM), Botsuana (BUAN, UB, BIUST), RD Congo (Kisangani, Lubumbashi, Kinshasa).

Uso:
    ./etl_venv_or_system_python3 etl/linha_match.py [--limit N] [--fontes ALE,GHA,...]
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date
from pathlib import Path


def _venv_python(pasta: Path) -> Path:
    """Python do .venv de `pasta` (Mac/Linux: bin/python; Windows: Scripts/python.exe).
    Sem venv próprio, usa o Python atual (ambiente único em UEA/.venv)."""
    for rel in ("bin/python", "Scripts/python.exe"):
        if (pasta / ".venv" / rel).exists():
            return pasta / ".venv" / rel
    return Path(sys.executable)


REPO_ROOT = Path(__file__).resolve().parent.parent  # .../FIND AN ACADEMIC PARTNER - FAAP
DASHBOARDS_ROOT = REPO_ROOT.parents[1]  # .../PROJETOS DASHBOARDS

PPGS_LINHAS_PATH = DASHBOARDS_ROOT / "DATA BASE UEA" / "PPGS_LINHAS" / "output" / "ppgs_linhas.json"
OUTPUT_PATH = REPO_ROOT / "output" / "linha_matches.json"

PADRONIZACAO_PY = _venv_python(DASHBOARDS_ROOT / "PADRONIZAÇAO")
PADRONIZACAO_SCRIPT = DASHBOARDS_ROOT / "PADRONIZAÇAO" / "padronizar.py"
MATCHING_PY = _venv_python(DASHBOARDS_ROOT / "MATCHING")
RERANK_SCRIPT = DASHBOARDS_ROOT / "MATCHING" / "rerank.py"

OPENALEX_URL = "https://api.openalex.org/works"
CONTACT_EMAIL = "oticapinheiro.admin@gmail.com"
def _ler_chave(nome: str) -> str:
    """Lê a chave de POSDOC - MAC/TOKENS/chaves.env, fora de qualquer repositório."""
    import os
    from pathlib import Path
    if os.environ.get(nome):
        return os.environ[nome]
    for pasta in Path(__file__).resolve().parents:
        arquivo = pasta / "TOKENS" / "chaves.env"
        if arquivo.exists():
            for linha in arquivo.read_text(encoding="utf-8").splitlines():
                if linha.startswith(nome + "="):
                    return linha.split("=", 1)[1].strip()
    raise RuntimeError(f"Chave {nome} não encontrada em TOKENS/chaves.env")


API_KEY = _ler_chave("OPENALEX_API_KEY")
REQUEST_DELAY_S = 0.12
RESULTS_PER_KEYWORD = 8
YEARS_BACK = 5
OFFLINE = False  # ligado por --offline: não bate no OpenAlex, usa só o cache

TOP_MATCHES_PER_LINHA = MAX_CANDIDATOS_POR_LINHA = 60  # sem corte artificial: todos os candidatos rankeados entram
MAX_FRASES_POR_LINHA = 5

# Pesquisadores-semente: grupos indicados manualmente que a busca por frase não
# alcança (só os 8 trabalhos mais relevantes por frase entram). Para cada semente
# busca os trabalhos recentes dos autores dela e pega os coautores da MESMA
# instituição-alvo com >= min_coautorias trabalhos juntos (a "equipe"). Esses
# candidatos entram no rerank de toda linha, mas só ficam onde o score semântico
# passa de SEMENTE_SCORE_MIN (~mediana dos matches normais) — não são forçados.
SEMENTE_SCORE_MIN = 0.30
SEMENTE_MAX_TITULOS_POR_AUTOR = 15

GENERIC_KEYWORDS_STOPLIST = {
    "biology", "chemistry", "physics", "medicine", "geography", "ecology",
    "geology", "mathematics", "engineering", "sociology", "psychology",
    "computer science", "environmental science", "materials science",
    "genetics", "biochemistry", "political science", "economics",
    "environmental chemistry", "agronomy", "botany", "pathology",
    "immunology", "microbiology", "philosophy", "history", "art",
    "humanities", "research", "study", "studies", "analysis", "development",
    "education", "health", "science", "sciences", "technology", "society",
    "process", "processes", "management", "public",
}

# Mesmos alvos dos scripts WEBSCRAPING/*/etl/*_match.py e etl/germany_match.py —
# reaproveita o cache de cada um (arquivo já populado por aquisições anteriores).
FONTES = [
    {"id": "ALE", "pais": "Alemanha", "country_code": "DE", "institution_id": None,
     "cache": REPO_ROOT / "cache" / "germany_match_cache.json"},
    {"id": "GHA", "pais": "Gana", "country_code": None, "institution_id": "I138690464",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "GHANA" / "cache" / "ghana_match_cache.json"},
    {"id": "DZA", "pais": "Argélia", "country_code": None, "institution_id": "I192268740",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ARGELIA" / "cache" / "ualger_match_cache.json"},
    {"id": "MOZ", "pais": "Moçambique", "country_code": None, "institution_id": "I16904388",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "MOÇAMBIQUE" / "cache" / "uem_match_cache.json"},
    {"id": "ZAF-UJ", "pais": "África do Sul", "country_code": None, "institution_id": "I24027795",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ÁFRICA DO SUL" / "cache" / "uj_match_cache.json"},
    {"id": "ZAF-SUN", "pais": "África do Sul", "country_code": None, "institution_id": "I26092322",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ÁFRICA DO SUL" / "Universidade de Stellenbosch" / "cache" / "stellenbosch_match_cache.json"},
    {"id": "AGO", "pais": "Angola", "country_code": None, "institution_id": "I4210120595",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ANGOLA" / "Universidade Katyavala Bwila" / "cache" / "katyavala_match_cache.json"},
    {"id": "GBR-BHM", "pais": "Reino Unido", "country_code": None, "institution_id": "I79619799",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "REINO UNIDO" / "University of Birmingham" / "cache" / "birmingham_match_cache.json"},
    {"id": "GBR-WAR", "pais": "Reino Unido", "country_code": None, "institution_id": "I39555362",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "REINO UNIDO" / "University of Warwick" / "cache" / "warwick_match_cache.json"},
    {"id": "GBR-COV", "pais": "Reino Unido", "country_code": None, "institution_id": "I73417466",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "REINO UNIDO" / "Coventry University" / "cache" / "coventry_match_cache.json"},
    {"id": "GBR-ICL", "pais": "Reino Unido", "country_code": None, "institution_id": "I47508984",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "REINO UNIDO" / "Imperial College London" / "cache" / "imperial_match_cache.json"},
    {"id": "GBR-KCL", "pais": "Reino Unido", "country_code": None, "institution_id": "I183935753",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "REINO UNIDO" / "King's College London" / "cache" / "kcl_match_cache.json"},
    {"id": "GBR-CAM", "pais": "Reino Unido", "country_code": None, "institution_id": "I241749",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "REINO UNIDO" / "University of Cambridge" / "cache" / "cambridge_match_cache.json"},
    {"id": "GBR-QMUL", "pais": "Reino Unido", "country_code": None, "institution_id": "I166337079",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "REINO UNIDO" / "Queen Mary University of London" / "cache" / "qmul_match_cache.json"},
    {"id": "GBR-STA", "pais": "Reino Unido", "country_code": None, "institution_id": "I16835326",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "REINO UNIDO" / "University of St Andrews" / "cache" / "standrews_match_cache.json"},
    {"id": "SGP-NUS", "pais": "Singapura", "country_code": None, "institution_id": "I165932596",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "National University of Singapore" / "cache" / "nus_match_cache.json"},
    {"id": "SGP-NTU", "pais": "Singapura", "country_code": None, "institution_id": "I172675005",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "Nanyang Technological University" / "cache" / "ntu_match_cache.json"},
    {"id": "SGP-SMU", "pais": "Singapura", "country_code": None, "institution_id": "I79891267",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "Singapore Management University" / "cache" / "smu_match_cache.json"},
    {"id": "SGP-SUTD", "pais": "Singapura", "country_code": None, "institution_id": "I152815399",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "Singapore University of Technology and Design" / "cache" / "sutd_match_cache.json"},
    {"id": "SGP-SIT", "pais": "Singapura", "country_code": None, "institution_id": "I168639165",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "Singapore Institute of Technology" / "cache" / "sit_match_cache.json"},
    {"id": "SGP-SUSS", "pais": "Singapura", "country_code": None, "institution_id": "I8696757",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "Singapore University of Social Sciences" / "cache" / "suss_match_cache.json"},
    {"id": "SGP-LASALLE", "pais": "Singapura", "country_code": None, "institution_id": "I4210157043",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "LASALLE College of the Arts (UAS)" / "cache" / "lasalle_match_cache.json"},
    {"id": "SGP-NAFA", "pais": "Singapura", "country_code": None, "institution_id": "I4210109929",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "Nanyang Academy of Fine Arts (UAS)" / "cache" / "nafa_match_cache.json"},
    {"id": "SGP-JCU", "pais": "Singapura", "country_code": None, "institution_id": "I4210110442",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "James Cook University Singapore" / "cache" / "jcu_match_cache.json"},
    {"id": "SGP-INSEAD", "pais": "Singapura", "country_code": None, "institution_id": "I4210152270",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "INSEAD Singapore" / "cache" / "insead_match_cache.json"},
    {"id": "SGP-SPJAIN", "pais": "Singapura", "country_code": None, "institution_id": "I4403386623",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "SINGAPRA" / "SP Jain School of Global Management Singapore" / "cache" / "spjain_match_cache.json"},
    {"id": "ITA-SAP", "pais": "Itália", "country_code": None, "institution_id": "I861853513",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ITALIA" / "Sapienza Università di Roma" / "cache" / "sapienza_match_cache.json"},
    {"id": "ITA-UNIPI", "pais": "Itália", "country_code": None, "institution_id": "I108290504",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ITALIA" / "Università di Pisa" / "cache" / "unipi_match_cache.json",
     # Anna Maria Raspolli Galletti (catálise/conversão de biomassa) e equipe — indicação do usuário
     "sementes": [{"rotulo": "Raspolli Galletti", "min_coautorias": 4,
                   "autores": ["A5071984076", "A5110145595", "A5062149879"]}]},
    {"id": "ITA-UDA", "pais": "Itália", "country_code": None, "institution_id": "I39387349",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ITALIA" / "Università G. d'Annunzio Chieti-Pescara" / "cache" / "unich_match_cache.json"},
    {"id": "ITA-UNIBO", "pais": "Itália", "country_code": None, "institution_id": "I9360294",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ITALIA" / "Università di Bologna" / "cache" / "unibo_match_cache.json"},
    {"id": "ITA-UNIPD", "pais": "Itália", "country_code": None, "institution_id": "I138689650",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ITALIA" / "Università di Padova" / "cache" / "unipd_match_cache.json"},
    {"id": "USA-HARVARD", "pais": "Estados Unidos", "country_code": None, "institution_id": "I136199984",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Harvard University" / "cache" / "harvard_match_cache.json"},
    {"id": "USA-MIT", "pais": "Estados Unidos", "country_code": None, "institution_id": "I63966007",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Massachusetts Institute of Technology" / "cache" / "mit_match_cache.json"},
    {"id": "USA-NYU", "pais": "Estados Unidos", "country_code": None, "institution_id": "I57206974",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "New York University" / "cache" / "nyu_match_cache.json"},
    {"id": "USA-BU", "pais": "Estados Unidos", "country_code": None, "institution_id": "I111088046",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Boston University" / "cache" / "bu_match_cache.json"},
    {"id": "USA-NEU", "pais": "Estados Unidos", "country_code": None, "institution_id": "I12912129",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Northeastern University" / "cache" / "neu_match_cache.json"},
    {"id": "USA-TUFTS", "pais": "Estados Unidos", "country_code": None, "institution_id": "I121934306",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Tufts University" / "cache" / "tufts_match_cache.json"},
    {"id": "USA-BC", "pais": "Estados Unidos", "country_code": None, "institution_id": "I103531236",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Boston College" / "cache" / "bc_match_cache.json"},
    {"id": "USA-LESLEY", "pais": "Estados Unidos", "country_code": None, "institution_id": "I60997889",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Lesley University" / "cache" / "lesley_match_cache.json"},
    {"id": "USA-BHCC", "pais": "Estados Unidos", "country_code": None, "institution_id": "I127763184",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Bunker Hill Community College" / "cache" / "bhcc_match_cache.json"},
    {"id": "USA-CAMBCOL", "pais": "Estados Unidos", "country_code": None, "institution_id": "I4210137154",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Cambridge College" / "cache" / "cambridgecollege_match_cache.json"},
    {"id": "USA-COLUMBIA", "pais": "Estados Unidos", "country_code": None, "institution_id": "I78577930",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "ESTADOS UNIDOS" / "Columbia University" / "cache" / "columbia_match_cache.json"},
    {"id": "CHN-TSINGHUA", "pais": "China", "country_code": None, "institution_id": "I99065089",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "CHINA" / "Tsinghua University" / "cache" / "tsinghua_match_cache.json"},
    {"id": "CHN-PKU", "pais": "China", "country_code": None, "institution_id": "I20231570",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "CHINA" / "Peking University" / "cache" / "pku_match_cache.json"},
    {"id": "CHN-ZJU", "pais": "China", "country_code": None, "institution_id": "I76130692",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "CHINA" / "Zhejiang University" / "cache" / "zju_match_cache.json"},
    {"id": "CHN-NJU", "pais": "China", "country_code": None, "institution_id": "I881766915",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "CHINA" / "Nanjing University" / "cache" / "nju_match_cache.json"},
    {"id": "CHN-HMU", "pais": "China", "country_code": None, "institution_id": "I79731167",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "CHINA" / "Hainan Medical University" / "cache" / "hainanmed_match_cache.json"},
    {"id": "CHN-SYSU", "pais": "China", "country_code": None, "institution_id": "I157773358",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "CHINA" / "Sun Yat-sen University" / "cache" / "sysu_match_cache.json"},
    {"id": "CHN-HAINANU", "pais": "China", "country_code": None, "institution_id": "I20942203",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "CHINA" / "Hainan University" / "cache" / "hainan_match_cache.json"},
    {"id": "CHN-SCAU", "pais": "China", "country_code": None, "institution_id": "I101479585",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "CHINA" / "South China Agricultural University" / "cache" / "scau_match_cache.json"},
    {"id": "CHN-HEBNU", "pais": "China", "country_code": None, "institution_id": "I94611258",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "CHINA" / "Hebei Normal University" / "cache" / "hebnu_match_cache.json"},
    {"id": "MEX-UMUNDIAL", "pais": "México", "country_code": None, "institution_id": "I4210164539",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "MEXICO" / "Universidad Mundial" / "cache" / "umundial_match_cache.json"},
    {"id": "RWA-UR", "pais": "Ruanda", "country_code": None, "institution_id": "I4210087849",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "RUANDA" / "University of Rwanda" / "cache" / "ur_match_cache.json"},
    {"id": "BRA-UFT", "pais": "Brasil", "country_code": None, "institution_id": "I41458283",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "BRASIL" / "Universidade Federal do Tocantins" / "cache" / "uft_match_cache.json"},
    {"id": "BRA-UFVJM", "pais": "Brasil", "country_code": None, "institution_id": "I4210118133",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "BRASIL" / "Universidade Federal dos Vales do Jequitinhonha e Mucuri" / "cache" / "ufvjm_match_cache.json"},
    {"id": "BWA-BUAN", "pais": "Botsuana", "country_code": None, "institution_id": "I4399598453",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "BOTSUANA" / "Botswana University of Agriculture and Natural Resources" / "cache" / "buan_match_cache.json"},
    {"id": "BWA-UB", "pais": "Botsuana", "country_code": None, "institution_id": "I157273133",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "BOTSUANA" / "University of Botswana" / "cache" / "ub_match_cache.json"},
    {"id": "BWA-BIUST", "pais": "Botsuana", "country_code": None, "institution_id": "I216286881",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "BOTSUANA" / "Botswana International University of Science and Technology" / "cache" / "biust_match_cache.json"},
    {"id": "COD-UNIKIS", "pais": "República Democrática do Congo", "country_code": None, "institution_id": "I63445334",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "RD CONGO" / "Université de Kisangani" / "cache" / "unikis_match_cache.json"},
    {"id": "COD-UNILU", "pais": "República Democrática do Congo", "country_code": None, "institution_id": "I134231150",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "RD CONGO" / "University of Lubumbashi" / "cache" / "unilu_match_cache.json"},
    {"id": "COD-UNIKIN", "pais": "República Democrática do Congo", "country_code": None, "institution_id": "I34942010",
     "cache": DASHBOARDS_ROOT / "WEBSCRAPING" / "RD CONGO" / "University of Kinshasa" / "cache" / "unikin_match_cache.json"},
]


class ForeignMatcher:
    """Generaliza GermanyMatcher/GhanaMatcher/etc: filtra por country_code OU por
    institution_id (nunca os dois), reaproveitando o cache em disco de cada fonte."""

    def __init__(self, cache_path: Path, country_code: str | None, institution_id: str | None):
        self.cache_path = cache_path
        self.country_code = country_code
        self.institution_id = institution_id
        self._cache: dict[str, list[dict]] = {}
        if self.cache_path.exists():
            self._cache = json.loads(self.cache_path.read_text(encoding="utf-8"))

    def _save(self) -> None:
        self.cache_path.parent.mkdir(parents=True, exist_ok=True)
        self.cache_path.write_text(
            json.dumps(self._cache, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    def candidates_for_keyword(self, keyword: str, from_year: int) -> list[dict]:
        chave_filtro = self.country_code or self.institution_id
        cache_key = f"{keyword.lower()}|{chave_filtro}|{from_year}"
        if cache_key in self._cache:
            return self._cache[cache_key]
        if OFFLINE:  # só usa o que já está em cache (ex.: cota do OpenAlex esgotada)
            return []
        candidates = self._fetch(keyword, from_year)
        if candidates is None:  # erro transitório de rede: não grava no cache (senão vira "sem resultado" pra sempre)
            return []
        self._cache[cache_key] = candidates
        self._save()
        return candidates

    def _fetch(self, keyword: str, from_year: int) -> list[dict] | None:
        filtro = (
            f"institutions.country_code:{self.country_code}"
            if self.country_code
            else f"institutions.id:{self.institution_id}"
        )
        params = {
            "search": keyword,
            "filter": f"{filtro},from_publication_date:{from_year}-01-01",
            "per-page": str(RESULTS_PER_KEYWORD),
            "select": "id,doi,title,publication_year,authorships",
            "mailto": CONTACT_EMAIL,
            "api_key": API_KEY,
        }
        url = f"{OPENALEX_URL}?{urllib.parse.urlencode(params)}"
        tentativa = 0
        while True:
            try:
                with urllib.request.urlopen(url, timeout=15) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                break
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    # limite por segundo (retry-after curto): espera e tenta de novo;
                    # cota diária esgotada (retry-after longo): aborta em vez de envenenar o cache
                    try:
                        espera = float(e.headers.get("retry-after") or 0)
                    except ValueError:
                        espera = 0
                    tentativa += 1
                    if espera <= 60 and tentativa <= 8:
                        time.sleep(max(espera, 1) * tentativa)
                        continue
                    raise RuntimeError(
                        f"OpenAlex 429 (cota esgotada ou limite de taxa; retry-after={e.headers.get('retry-after')}s). "
                        "Nada foi gravado no cache para essa busca — rode de novo depois."
                    ) from e
                return None
            except (urllib.error.URLError, TimeoutError, ValueError):
                return None
        time.sleep(REQUEST_DELAY_S)

        out = []
        for w in data.get("results", []):
            doi = w.get("doi")
            if doi:
                doi = doi.replace("https://doi.org/", "")
            for a in w.get("authorships", []):
                institutions = a.get("institutions") or []
                if self.country_code:
                    alvo = [i for i in institutions if i.get("country_code") == self.country_code]
                else:
                    alvo = [
                        i for i in institutions
                        if i.get("id", "").rsplit("/", 1)[-1] == self.institution_id
                    ]
                if not alvo:
                    continue
                author = a.get("author") or {}
                orcid = author.get("orcid")
                if orcid:
                    orcid = orcid.replace("https://orcid.org/", "")
                out.append({
                    "openalex_id": author.get("id"),
                    "nome": author.get("display_name"),
                    "orcid": orcid,
                    "instituicao": alvo[0]["display_name"],
                    "sample_title": w.get("title"),
                    "sample_doi": doi,
                })
        return out


def candidatos_semente(matcher: ForeignMatcher, semente: dict, from_year: int) -> list[dict]:
    """Uma entrada por (autor da equipe x trabalho), pra o rerank escolher o
    título mais próximo de cada linha. Cacheado no mesmo arquivo da fonte."""
    autores = "|".join(sorted(semente["autores"]))
    cache_key = f"semente|{autores}|{matcher.institution_id}|{from_year}"
    works = matcher._cache.get(cache_key)
    if works is None:
        if OFFLINE:
            return []
        works, cursor = [], "*"
        while cursor:
            params = {
                "filter": f"authorships.author.id:{autores},from_publication_date:{from_year}-01-01",
                "per-page": "200", "cursor": cursor,
                "select": "id,doi,title,publication_year,authorships",
                "mailto": CONTACT_EMAIL, "api_key": API_KEY,
            }
            with urllib.request.urlopen(f"{OPENALEX_URL}?{urllib.parse.urlencode(params)}", timeout=30) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            works.extend(data.get("results", []))
            cursor = data["meta"].get("next_cursor") if data.get("results") else None
        matcher._cache[cache_key] = works
        matcher._save()

    por_autor: dict[str, dict] = {}
    for w in works:
        if not w.get("title"):
            continue
        doi = (w.get("doi") or "").replace("https://doi.org/", "") or None
        for a in w.get("authorships", []):
            alvo = [i for i in a.get("institutions") or []
                    if i.get("id", "").rsplit("/", 1)[-1] == matcher.institution_id]
            author = a.get("author") or {}
            if not alvo or not author.get("id"):
                continue
            e = por_autor.setdefault(author["id"], {
                "openalex_id": author["id"], "nome": author.get("display_name"),
                "orcid": (author.get("orcid") or "").replace("https://orcid.org/", "") or None,
                "instituicao": alvo[0]["display_name"], "trabalhos": [],
            })
            e["trabalhos"].append((w["title"], doi))

    out = []
    for e in por_autor.values():
        if len(e["trabalhos"]) < semente["min_coautorias"] or not e["nome"]:
            continue
        for titulo, doi in e["trabalhos"][:SEMENTE_MAX_TITULOS_POR_AUTOR]:
            out.append({
                "openalex_id": e["openalex_id"], "nome": e["nome"], "orcid": e["orcid"],
                "instituicao": e["instituicao"], "sample_title": titulo, "sample_doi": doi,
                "semente": semente["rotulo"],
            })
    return out


def carregar_linhas() -> list[dict]:
    data = json.loads(PPGS_LINHAS_PATH.read_text(encoding="utf-8"))
    linhas = []
    for ppg in data["ppgs"]:
        for linha in ppg["linhas"]:
            linhas.append({
                "linha_id": linha["id"],
                "ppg_codigo": ppg["codigo"],
                "titulo": linha["titulo"],
                "descricao": linha["descricao"],
            })
    return linhas


def derivar_frases_pt(titulo: str, descricao: str | None) -> list[str]:
    """Frases curtas (3-10 palavras) derivadas da descrição, pra diversificar a
    busca OpenAlex além do título isolado (descrições costumam ter várias
    sub-ideias separadas por ; ou .)."""
    texto = descricao or ""
    partes = re.split(r"[;.]", texto)
    frases = []
    for p in partes:
        p = p.strip(" ,:-")
        n_palavras = len(p.split())
        if 3 <= n_palavras <= 12:
            frases.append(p)
    return [titulo] + frases[:MAX_FRASES_POR_LINHA]


def traduzir_em_lote(termos_pt: list[str]) -> dict[str, str]:
    """Uma única chamada ao padronizar.py --traduzir pra todos os termos de
    todas as linhas de uma vez (evita 1 subprocess por termo)."""
    unicos = sorted(set(t for t in termos_pt if t.strip()))
    if not unicos:
        return {}
    with tempfile.TemporaryDirectory() as tmp:
        entrada = Path(tmp) / "entrada.json"
        entrada.write_text(json.dumps(unicos, ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [str(PADRONIZACAO_PY), str(PADRONIZACAO_SCRIPT), "--traduzir", "pt", "en", str(entrada)],
            capture_output=True, text=True, check=True,
        )
    return json.loads(proc.stdout)


def limpar_frase_busca(frase_en: str) -> str | None:
    frase = frase_en.strip().lower()
    if not frase or frase in GENERIC_KEYWORDS_STOPLIST:
        return None
    return frase_en.strip()


def rerank_semantico_em_lote(itens: list[dict], top_n: int) -> list[list[dict]]:
    if not itens:
        return []
    with tempfile.TemporaryDirectory() as tmp:
        entrada = Path(tmp) / "entrada.json"
        entrada.write_text(json.dumps(itens, ensure_ascii=False), encoding="utf-8")
        proc = subprocess.run(
            [str(MATCHING_PY), str(RERANK_SCRIPT), "--batch", str(entrada), str(top_n)],
            capture_output=True, text=True,
        )
    # torch/libomp às vezes aborta no teardown do processo (SIGABRT) DEPOIS de já
    # ter escrito o JSON completo em stdout — checa se o stdout é válido antes de
    # tratar como erro, em vez de confiar só no returncode.
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError:
        print(proc.stderr, file=sys.stderr)
        raise RuntimeError(f"rerank.py --batch falhou (returncode={proc.returncode}) sem stdout JSON válido")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=None, help="processa só as N primeiras linhas (debug)")
    ap.add_argument("--fontes", type=str, default=None, help="lista de ids de FONTES separada por vírgula (default: todas)")
    ap.add_argument("--merge", action="store_true",
                    help="preserva os matches já gravados de OUTROS países (só substitui os do(s) país(es) das --fontes); "
                         "use ao adicionar um país novo sem reprocessar os demais")
    ap.add_argument("--offline", action="store_true",
                    help="não faz buscas novas no OpenAlex: usa só o cache (resultado PARCIAL se o cache estiver incompleto)")
    ap.add_argument("--from-year", type=int, default=date.today().year - YEARS_BACK)
    args = ap.parse_args()

    global OFFLINE
    OFFLINE = args.offline
    linhas = carregar_linhas()
    if args.limit:
        linhas = linhas[: args.limit]

    fontes = FONTES
    if args.fontes:
        ids = set(args.fontes.split(","))
        fontes = [f for f in FONTES if f["id"] in ids]

    print(f"[linha_match] {len(linhas)} linhas de pesquisa, {len(fontes)} fontes estrangeiras")

    # 1) tradução em lote (título + descrição inteira + frases derivadas)
    print("[linha_match] traduzindo título+descrição de cada linha (PT->EN, offline, Argos)...")
    termos_pt: list[str] = []
    frases_por_linha: dict[str, list[str]] = {}
    combinado_por_linha: dict[str, str] = {}
    for linha in linhas:
        frases = derivar_frases_pt(linha["titulo"], linha["descricao"])
        frases_por_linha[linha["linha_id"]] = frases
        termos_pt.extend(frases)
        combinado = linha["titulo"] + (f". {linha['descricao']}" if linha["descricao"] else "")
        combinado_por_linha[linha["linha_id"]] = combinado
        termos_pt.append(combinado)

    traducoes = traduzir_em_lote(termos_pt)

    linha_por_id = {}
    for linha in linhas:
        frases_en = []
        for f in frases_por_linha[linha["linha_id"]]:
            en = traducoes.get(f, f)
            limpo = limpar_frase_busca(en)
            if limpo and limpo not in frases_en:
                frases_en.append(limpo)
        combinado_en = traducoes.get(combinado_por_linha[linha["linha_id"]], combinado_por_linha[linha["linha_id"]])
        linha_por_id[linha["linha_id"]] = {
            **linha,
            "frases_busca_en": frases_en,
            "rerank_keywords": list(dict.fromkeys(frases_en + [combinado_en])),
        }

    # 2) aquisição de candidatos por fonte + linha
    todos_matches: list[dict] = []
    if args.merge and OUTPUT_PATH.exists():
        paises_alvo = {f["pais"] for f in fontes}
        existentes = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
        todos_matches = [m for m in existentes if m.get("foreign_country") not in paises_alvo]
        print(f"[linha_match] --merge: {len(todos_matches)} matches de outros países preservados")
    for fonte in fontes:
        print(f"\n[linha_match] fonte: {fonte['id']} ({fonte['pais']})")
        matcher = ForeignMatcher(fonte["cache"], fonte["country_code"], fonte["institution_id"])
        semente_cands = [
            c for sem in fonte.get("sementes", []) for c in candidatos_semente(matcher, sem, args.from_year)
        ]
        if semente_cands:
            print(f"  sementes: {len({c['openalex_id'] for c in semente_cands})} pesquisadores "
                  f"({len(semente_cands)} títulos) avaliados em todas as linhas")

        fila = []
        for linha in linhas:
            info = linha_por_id[linha["linha_id"]]
            candidatos_por_id: dict[str, dict] = {}
            for frase in info["frases_busca_en"]:
                for cand in matcher.candidates_for_keyword(frase, args.from_year):
                    if not cand.get("openalex_id") or not cand.get("nome"):
                        continue
                    candidatos_por_id.setdefault(cand["openalex_id"], cand)
            candidatos = list(candidatos_por_id.values())[:MAX_CANDIDATOS_POR_LINHA] + semente_cands
            fila.append({
                "linha_id": linha["linha_id"], "ppg_codigo": linha["ppg_codigo"],
                "keywords": info["rerank_keywords"], "candidatos": candidatos,
            })
            print(f"  {linha['linha_id']} ({linha['titulo'][:40]}) -> {len(candidatos)} candidatos brutos")

        print(f"[linha_match] rankeando {len(fila)} linhas via Sentence-BERT (MATCHING/rerank.py --batch)...")
        ranqueados = rerank_semantico_em_lote(
            [{"keywords": f["keywords"], "candidatos": f["candidatos"]} for f in fila],
            TOP_MATCHES_PER_LINHA + len(semente_cands),
        )

        for f, ranqueado in zip(fila, ranqueados):
            normais = [m for m in ranqueado if not m.get("semente")][:TOP_MATCHES_PER_LINHA]
            ja = {m["openalex_id"] for m in normais}
            for m in ranqueado:  # já vem ordenado por score: 1º título de cada autor = o melhor
                if m.get("semente") and m["openalex_id"] not in ja and m["score"] >= SEMENTE_SCORE_MIN:
                    normais.append(m)
                    ja.add(m["openalex_id"])
            matches = sorted(normais, key=lambda m: m["score"], reverse=True)
            for m in matches:
                todos_matches.append({
                    "linha_id": f["linha_id"],
                    "ppg_codigo": f["ppg_codigo"],
                    "foreign_author_name": m.get("nome"),
                    "foreign_author_orcid": m.get("orcid"),
                    "foreign_author_openalex_id": m.get("openalex_id"),
                    "foreign_institution": m.get("instituicao"),
                    "foreign_country": fonte["pais"],
                    "score": m.get("score"),
                    "sample_work_title": m.get("sample_title"),
                    "sample_work_doi": m.get("sample_doi"),
                    **({"semente": m["semente"]} if m.get("semente") else {}),
                })

        # grava progressivamente após cada fonte — uma fonte que falhe no meio
        # (rede/timeout) não derruba o trabalho já feito nas fontes anteriores.
        OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
        OUTPUT_PATH.write_text(json.dumps(todos_matches, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[linha_match] progresso salvo em {OUTPUT_PATH} ({len(todos_matches)} matches até agora)")

    linhas_com_match = len({m["linha_id"] for m in todos_matches})
    print("\n========== RESUMO ==========")
    print(f"Linhas de pesquisa processadas : {len(linhas)}")
    print(f"Linhas com ao menos 1 match     : {linhas_com_match}")
    print(f"Total de matches gravados       : {len(todos_matches)}")
    print(f"Arquivo                         : {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
