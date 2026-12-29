// Painel de TV (substitui os BIs "STOPBALL PREVISÕES" e "Reposição"). Abas:
//  Previsões 1 – pedidos em aberto por dia da semana da DATA DE ENTREGA
//  Logística   – só pedidos no setor LOGÍSTICA, por dia da DATA LIMITE (entrega − 3 dias)
//  Em processo – em qual setor estão os pedidos com entrega no período
//  Design      – setores DESIGN-*, por dia da PREVISÃO DO SETOR
//  Reposição   – perdas (kg e peças) por código do motivo
// Regras do time: TR, SASP e cópias DIV2 não aparecem nem contam; ao ir para EXPEDIÇÃO/ENTREGUE o pedido some.
import { db } from '../estado.js';
import { h, num } from '../util.js';

const ABAS = [
  ['prev1', 'PREVISÕES 1'], ['prev2', 'LOGÍSTICA'],
  ['processo', 'EM PROCESSO'], ['design', 'DESIGN'], ['reposicao', 'REPOSIÇÃO'],
];
const DIAS = ['SEGUNDA', 'TERÇA', 'QUARTA', 'QUINTA', 'SEXTA'];
const FORA = ['EXPEDIÇÃO', 'ENTREGUE'];
const KG_POR_PECA = 0.15;          // "perda em peça" do BI: kg ÷ 0,15
const ATUALIZA_SEG = 60;
const CORES = ['#ffffff', '#c6e51b', '#bdbdbd', '#7a7a7a', '#5b7a1f', '#8fae2a', '#e0b84a', '#7c5cff', '#e14fd3', '#3b82f6', '#ef4444', '#14b8a6'];
const pref = {
  get(k, p) { try { return localStorage.getItem('stopball.tv.' + k) ?? p; } catch (_) { return p; } },
  set(k, v) { try { localStorage.setItem('stopball.tv.' + k, v); } catch (_) { /* sem armazenamento */ } },
};

// ---------- datas ----------
const isoLocal = (d) => d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const utc = (iso) => { const [a, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(a, m - 1, d)); };
const iso = (dt) => dt.toISOString().slice(0, 10);
const soma = (isoD, dias) => { const x = utc(isoD); x.setUTCDate(x.getUTCDate() + dias); return iso(x); };
const dow = (isoD) => utc(isoD).getUTCDay() || 7; // 1 = segunda … 7 = domingo
const dm = (d) => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '';
const dmy = (d) => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '';
// sábado volta para sexta, domingo vai para segunda (como nas planilhas)
const diaUtil = (d) => { if (!d) return null; const w = dow(d); return w === 6 ? soma(d, -1) : w === 7 ? soma(d, 1) : d; };
function semana(desloc = 0) {
  const hoje = isoLocal(new Date()); const seg = soma(hoje, -(dow(hoje) - 1) + desloc * 7);
  return { ini: seg, fim: soma(seg, 4) };
}
function hojeRef() {
  const hoje = isoLocal(new Date()); const w = dow(hoje);
  return { hoje, coluna: w === 6 ? soma(hoje, 2) : w === 7 ? soma(hoje, 1) : hoje };
}

// ---------- regras ----------
const ORDENS_OCULTAS = ['SASP'];
export const oculto = (p) => !!p.dividido || /\(TR\)/i.test(p.ordem || '') || /TERCEI?R/i.test(p.artigo || '')
  || ORDENS_OCULTAS.includes(String(p.ordem || '').trim().toUpperCase());
export function setorPersonalizado(p) {
  if (p.setor === 'FACÇÃO') return `${p.faccao || 'AGUARDANDO FACÇÃO'}${p.dividido ? ' (DIV2)' : ''}`;
  return p.operador && p.inicio_setor ? `${p.setor} / ${p.operador}` : p.setor;
}
// data de cada visão de semana; o que venceu e não saiu do lugar aparece hoje como ATRASADO
const DATA_ABA = {
  prev1: (p) => p.data_entrega,
  prev2: (p) => p.data_entrega ? diaUtil(soma(p.data_entrega, -3)) : null,   // data limite da logística
  design: (p) => diaUtil(p.previsao_setor),
};
function naSemana(p, aba, ref) {
  const d = DATA_ABA[aba](p);
  if (!d) return { data: null, atrasado: false, original: null };
  return d < ref.hoje ? { data: ref.coluna, atrasado: true, original: d } : { data: d, atrasado: false, original: d };
}

// ---------- estado ----------
let pedidos = [], reposicoes = [], timer = null, rolagem = null, ultima = null, abaAtual = 'prev1';
const filtro = { setor: pref.get('setor', ''), artigo: pref.get('artigo', ''), ordem: '', operador: pref.get('operador', '') };
if (filtro.artigo === '!TERC') filtro.artigo = '';
const periodo = { auto: true, ...semana(), desloc: 0 };            // abas de semana
const periodoProc = { ini: '', fim: '' };                             // em processo (vazio = tudo)
const mesAtual = () => { const h0 = isoLocal(new Date()); const ini = h0.slice(0, 8) + '01'; const f0 = utc(ini); f0.setUTCMonth(f0.getUTCMonth() + 1); f0.setUTCDate(0); return { ini, fim: iso(f0) }; };
const periodoRep = { ...mesAtual(), cod: '', desc: '' };

async function carregarPedidos() {
  const todos = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await db.from('v_pedidos')
      .select('id,numero,ordem,lote,qtd,artigo,setor,faccao,dividido,operador,inicio_setor,data_entrega,previsao_setor')
      .not('setor', 'in', `(${FORA.map(s => `"${s}"`).join(',')})`)
      .order('qtd', { ascending: false }).range(de, de + 999);
    if (error) throw error;
    todos.push(...data);
    if (data.length < 1000) break;
  }
  pedidos = todos.filter(p => !oculto(p));
}
async function carregarReposicoes() {
  const todos = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await db.from('reposicoes')
      .select('id,codigo,descricao,perda_kg,realizado_em,pedidos(ordem)')
      .eq('status', 'REALIZADO').gte('realizado_em', periodoRep.ini + 'T00:00:00-03:00').lte('realizado_em', periodoRep.fim + 'T23:59:59-03:00')
      .order('realizado_em', { ascending: false }).range(de, de + 999);
    if (error) throw error;
    todos.push(...data);
    if (data.length < 1000) break;
  }
  reposicoes = todos;
}

function filtrar(lista, aba) {
  const o = filtro.ordem.trim().toUpperCase();
  return lista.filter(p => (aba !== 'design' || /^DESIGN/.test(p.setor)) && (aba !== 'prev2' || p.setor === 'LOGÍSTICA')
    && (!filtro.setor || p.setor === filtro.setor)
    && (!filtro.artigo || p.artigo === filtro.artigo)
    && (!filtro.operador || p.operador === filtro.operador || p.faccao === filtro.operador)
    && (!o || String(p.ordem || '').toUpperCase().includes(o)));
}
const qtdDe = (l) => l.reduce((s, p) => s + (Number(p.qtd) || 0), 0);

// ---------- desenho das abas ----------
function desenharSemana(el, aba) {
  const ref = hojeRef();
  const ps = filtrar(pedidos, aba).map(p => ({ ...p, _d: naSemana(p, aba, ref) }))
    .filter(p => p._d.data && p._d.data >= periodo.ini && p._d.data <= periodo.fim);
  const col = DIAS.map(() => []);
  ps.forEach(p => { const w = dow(p._d.data); if (w <= 5) col[w - 1].push(p); });
  col.forEach(c => c.sort((a, b) => (a._d.atrasado - b._d.atrasado) || ((Number(b.qtd) || 0) - (Number(a.qtd) || 0))));
  const comOperador = aba === 'design';
  const umaSemana = (Date.parse(periodo.fim) - Date.parse(periodo.ini)) / 864e5 <= 6;
  const dataCol = (i) => { const d = soma(periodo.ini, i + 1 - dow(periodo.ini)); return umaSemana && d >= periodo.ini && d <= periodo.fim ? dm(d) : ''; };
  const rotuloData = { prev1: 'entrega', prev2: 'limite logística', design: 'previsão do setor' }[aba];
  el.querySelector('#tv-area').innerHTML = `<div class="tv-colunas ${comOperador ? 'com-op' : ''}">${col.map((c, i) => {
    const atr = c.filter(p => p._d.atrasado).length;
    return `<section class="tv-col">
      <header><h2>${DIAS[i]}${dataCol(i) ? ` <small>${dataCol(i)}</small>` : ''}</h2>
        <div class="tv-tot"><b>${num(qtdDe(c))}</b><small>${c.length} pedido${c.length === 1 ? '' : 's'}${atr ? ` · <em>${atr} atrasado${atr === 1 ? '' : 's'}</em>` : ''}</small></div></header>
      <div class="tv-cab"><span>ORDEM</span><span>SETOR PERSONALIZADO</span><span>L</span>${comOperador ? '<span>OPERADOR</span>' : ''}<span>QTD</span></div>
      <div class="tv-linhas">${c.map(p => `<div class="tv-lin ${p._d.atrasado ? 'atr' : ''}" title="OP ${h(p.numero)} · ${rotuloData} ${h(dmy(p._d.original))}">
        <span>${h(p.ordem)}${p._d.atrasado ? `<i class="tv-atr">ATRASADO · ${h(dm(p._d.original))}</i>` : ''}</span>
        <span>${h(comOperador ? p.setor : setorPersonalizado(p))}</span><span>${h(p.lote || '-')}</span>
        ${comOperador ? `<span>${h(p.inicio_setor && p.operador ? p.operador : '-')}</span>` : ''}<span>${num(p.qtd)}</span></div>`).join('')
        || '<div class="tv-vazio">Nada para este dia</div>'}</div></section>`;
  }).join('')}</div>`;
  return qtdDe(col.flat());
}

function agrupar(lista, chaveFn) {
  const m = new Map();
  lista.forEach(p => { const k = chaveFn(p) || '—'; const g = m.get(k) || { chave: k, n: 0, qtd: 0 }; g.n++; g.qtd += Number(p.qtd) || 0; m.set(k, g); });
  return [...m.values()].sort((a, b) => b.qtd - a.qtd);
}

function desenharAtrasados(el) {
  const ref = hojeRef();
  const ps = filtrar(pedidos, 'atrasados').filter(p => p.data_entrega && p.data_entrega < ref.hoje)
    .map(p => ({ ...p, _dias: Math.round((Date.parse(ref.hoje) - Date.parse(p.data_entrega)) / 864e5) }))
    .sort((a, b) => a._dias - b._dias || (Number(b.qtd) || 0) - (Number(a.qtd) || 0));
  const porSetor = agrupar(ps, p => p.setor);
  el.querySelector('#tv-area').innerHTML = `<div class="tv-duas">
    <div class="tv-tabela tv-rolar"><table><thead><tr><th>ENTREGA</th><th>DIAS DE ATRASO</th><th>ORDEM</th><th>L</th><th>SETOR PERSONALIZADO</th><th>QTD</th></tr></thead>
      <tbody>${ps.map(p => `<tr><td>${dmy(p.data_entrega)}</td><td class="tv-vermelho">${p._dias}</td><td>${h(p.ordem)}</td><td>${h(p.lote || '-')}</td><td>${h(setorPersonalizado(p))}</td><td class="tv-forte">${num(p.qtd)}</td></tr>`).join('')
        || '<tr><td colspan="6" class="tv-vazio">Nenhum pedido atrasado 🎉</td></tr>'}</tbody></table></div>
    <div class="tv-tabela"><table><thead><tr><th>SETOR</th><th>PEDIDOS</th><th>QTD</th></tr></thead>
      <tbody>${porSetor.map(g => `<tr><td>${h(g.chave)}</td><td>${g.n}</td><td class="tv-forte">${num(g.qtd)}</td></tr>`).join('')}</tbody></table></div></div>`;
  return qtdDe(ps);
}

function rosca(grupos, total) {
  if (!total) return '<div class="tv-vazio">Sem dados</div>';
  const r = 80, c = 2 * Math.PI * r; let acc = 0;
  const top = grupos.slice(0, 9), outros = grupos.slice(9).reduce((s, g) => s + g.qtd, 0);
  const fatias = outros ? [...top, { chave: 'Outros', qtd: outros }] : top;
  const arcos = fatias.map((g, i) => {
    const frac = g.qtd / total, len = frac * c;
    const a = `<circle r="${r}" cx="100" cy="100" fill="none" stroke="${CORES[i % CORES.length]}" stroke-width="38" stroke-dasharray="${len} ${c - len}" stroke-dashoffset="${-acc}" transform="rotate(-90 100 100)"><title>${h(g.chave)}: ${num(g.qtd)} (${(frac * 100).toFixed(1)}%)</title></circle>`;
    const meio = (acc + len / 2) / c * 2 * Math.PI - Math.PI / 2; acc += len;
    const rot = frac >= 0.05 ? `<text x="${100 + 122 * Math.cos(meio)}" y="${100 + 122 * Math.sin(meio)}" text-anchor="middle" dominant-baseline="middle">${(frac * 100).toFixed(1).replace('.', ',')}%</text>` : '';
    return a + rot;
  }).join('');
  return `<div class="tv-rosca"><svg viewBox="-45 -45 290 290">${arcos}</svg>
    <ul>${fatias.map((g, i) => `<li><i style="background:${CORES[i % CORES.length]}"></i>${h(g.chave)}</li>`).join('')}</ul></div>`;
}

function desenharProcesso(el) {
  const ps = filtrar(pedidos, 'processo').filter(p => (!periodoProc.ini || (p.data_entrega && p.data_entrega >= periodoProc.ini))
    && (!periodoProc.fim || (p.data_entrega && p.data_entrega <= periodoProc.fim)));
  const grupos = agrupar(ps, p => p.setor); const total = qtdDe(ps);
  const max = grupos[0]?.qtd || 1;
  el.querySelector('#tv-area').innerHTML = `<div class="tv-tres">
    <div class="tv-tabela tv-rolar"><table><thead><tr><th>SETOR</th><th>QTD</th></tr></thead>
      <tbody>${grupos.map(g => `<tr><td>${h(g.chave)}</td><td class="tv-calor" style="--t:${(g.qtd / max).toFixed(2)}">${num(g.qtd)}</td></tr>`).join('')}</tbody></table></div>
    <div class="tv-tabela tv-rolar"><table><thead><tr><th>DATA DE ENTREGA</th><th>ORDEM</th><th>LOTE</th><th>OPERADOR</th><th>QTD</th></tr></thead>
      <tbody>${[...ps].sort((a, b) => (Number(b.qtd) || 0) - (Number(a.qtd) || 0)).map(p => `<tr><td>${dmy(p.data_entrega)}</td><td>${h(p.ordem)}</td><td>${h(p.lote || '-')}</td><td>${h(p.inicio_setor && p.operador ? p.operador : (p.setor === 'FACÇÃO' ? p.faccao || '-' : '-'))}</td><td class="tv-forte">${num(p.qtd)}</td></tr>`).join('')
        || '<tr><td colspan="5" class="tv-vazio">Nada no período</td></tr>'}</tbody></table></div>
    ${rosca(grupos, total)}</div>`;
  return total;
}

function desenharReposicao(el) {
  const d = periodoRep.desc.trim().toUpperCase();
  const rs = reposicoes.filter(r => (!periodoRep.cod || String(r.codigo ?? '') === periodoRep.cod) && (!d || String(r.descricao || '').toUpperCase().includes(d)));
  const kg = rs.reduce((s, r) => s + (Number(r.perda_kg) || 0), 0);
  const porCod = new Map(); rs.forEach(r => { const k = r.codigo ?? '—'; porCod.set(k, (porCod.get(k) || 0) + (Number(r.perda_kg) || 0)); });
  const cods = [...porCod.entries()].sort((a, b) => (Number(a[0]) || 0) - (Number(b[0]) || 0));
  const max = Math.max(...cods.map(c => c[1]), 0.001);
  const kgFmt = (v) => num(v, 2);
  el.querySelector('#tv-kpi').innerHTML = `<div class="tv-qtd"><span>PERDA (KG)</span><b>${kgFmt(kg)}</b></div><div class="tv-qtd"><span>PERDA EM PEÇA</span><b>${kgFmt(kg / KG_POR_PECA)}</b></div>`;
  el.querySelector('#tv-area').innerHTML = `<div class="tv-duas rep">
    <div class="tv-tabela tv-rolar"><table><thead><tr><th>FIM</th><th>ORDEM</th><th>COD.</th><th>PERDA (KG)</th><th>DESCRIÇÃO</th></tr></thead>
      <tbody>${rs.map(r => `<tr><td>${dmy(isoLocal(new Date(r.realizado_em)))}</td><td>${h(r.pedidos?.ordem || '')}</td><td>${h(r.codigo ?? '')}</td><td class="tv-forte">${kgFmt(r.perda_kg)}</td><td class="tv-desc">${h(String(r.descricao || '').replace(/\s+/g, ' ').slice(0, 90))}</td></tr>`).join('')
        || '<tr><td colspan="5" class="tv-vazio">Nenhuma reposição no período</td></tr>'}</tbody></table></div>
    <div class="tv-barras"><div class="tv-barras-tit">PERDA (KG) POR CÓDIGO</div>${cods.map(([k, v]) => `<div class="tv-barra"><span>${h(k)}</span><div><i style="width:${(v / max * 100).toFixed(1)}%"></i><b>${kgFmt(v)}</b></div></div>`).join('') || '<div class="tv-vazio">—</div>'}</div></div>`;
}

// ---------- filtros do lado ----------
const opcoesDe = (vals, atual) => vals.map(v => `<option ${atual === v ? 'selected' : ''}>${h(v)}</option>`).join('');
const lista = (campo, base = pedidos) => [...new Set(base.map(p => p[campo]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));

function montarLado(el) {
  const aba = abaAtual; const lado = el.querySelector('#tv-filtros');
  if (aba === 'reposicao') {
    const cods = [...new Set(reposicoes.map(r => String(r.codigo ?? '')).filter(Boolean))].sort((a, b) => Number(a) - Number(b));
    lado.innerHTML = `
      <div class="tv-filtro"><span>PERÍODO (FIM)</span><div class="tv-datas"><input type="date" id="rp-ini" value="${periodoRep.ini}"><b>até</b><input type="date" id="rp-fim" value="${periodoRep.fim}"></div></div>
      <label class="tv-filtro"><span>COD.</span><select id="rp-cod"><option value="">Todos</option>${opcoesDe(cods, periodoRep.cod)}</select></label>
      <label class="tv-filtro"><span>DESCRIÇÃO</span><input id="rp-desc" value="${h(periodoRep.desc)}" placeholder="Digite…"></label>`;
    const rec = async () => { await carregarReposicoes(); montarLado(el); desenhar(el); };
    lado.querySelector('#rp-ini').onchange = (e) => { periodoRep.ini = e.target.value; rec(); };
    lado.querySelector('#rp-fim').onchange = (e) => { periodoRep.fim = e.target.value; rec(); };
    lado.querySelector('#rp-cod').onchange = (e) => { periodoRep.cod = e.target.value; desenhar(el); };
    lado.querySelector('#rp-desc').oninput = (e) => { periodoRep.desc = e.target.value; desenhar(el); };
    return;
  }
  const base = aba === 'design' ? pedidos.filter(p => /^DESIGN/.test(p.setor)) : aba === 'prev2' ? pedidos.filter(p => p.setor === 'LOGÍSTICA') : pedidos;
  const semanaUI = ['prev1', 'prev2', 'design'].includes(aba);
  lado.innerHTML = `
    ${semanaUI ? `<div class="tv-filtro"><span>${aba === 'prev2' ? 'LIMITE DA LOGÍSTICA' : aba === 'design' ? 'PREVISÃO DO SETOR' : 'PERÍODO DE ENTREGA'}</span>
      <div class="tv-datas"><input type="date" id="tv-ini" value="${periodo.ini}"><b>até</b><input type="date" id="tv-fim" value="${periodo.fim}"></div>
      <div class="tv-semanas"><button class="tv-bt" data-sem="-1" title="Semana anterior">◀</button><button class="tv-bt" data-sem="0">Esta semana</button><button class="tv-bt" data-sem="1" title="Próxima semana">▶</button></div></div>` : ''}
    ${aba === 'processo' ? `<div class="tv-filtro"><span>PERÍODO DE ENTREGA</span>
      <div class="tv-datas"><input type="date" id="pp-ini" value="${periodoProc.ini}"><b>até</b><input type="date" id="pp-fim" value="${periodoProc.fim}"></div>
      <div class="tv-semanas"><button class="tv-bt" id="pp-limpar">Todo o período</button></div></div>` : ''}
    <label class="tv-filtro"><span>SETOR</span><select data-f="setor"><option value="">Todos</option>${opcoesDe(lista('setor', base), filtro.setor)}</select></label>
    <label class="tv-filtro"><span>ARTIGO</span><select data-f="artigo"><option value="">Todos</option>${opcoesDe(lista('artigo', base), filtro.artigo)}</select></label>
    <label class="tv-filtro"><span>ORDEM</span><input data-f="ordem" value="${h(filtro.ordem)}" placeholder="Digite…"></label>
    <label class="tv-filtro"><span>OPERADOR / FACÇÃO</span><select data-f="operador"><option value="">Todos</option>${opcoesDe([...new Set([...lista('operador', base), ...lista('faccao', base)])].sort(), filtro.operador)}</select></label>`;
  lado.querySelectorAll('[data-f]').forEach(c => c.addEventListener(c.tagName === 'INPUT' ? 'input' : 'change', () => {
    filtro[c.dataset.f] = c.value; if (c.dataset.f !== 'ordem') pref.set(c.dataset.f, c.value); desenhar(el);
  }));
  if (semanaUI) {
    lado.querySelectorAll('[data-sem]').forEach(b => b.onclick = () => {
      periodo.desloc = b.dataset.sem === '0' ? 0 : periodo.desloc + Number(b.dataset.sem);
      Object.assign(periodo, semana(periodo.desloc), { auto: periodo.desloc === 0 }); montarLado(el); desenhar(el);
    });
    ['ini', 'fim'].forEach(k => lado.querySelector('#tv-' + k).addEventListener('change', (e) => { periodo[k] = e.target.value; periodo.auto = false; desenhar(el); }));
  }
  if (aba === 'processo') {
    lado.querySelector('#pp-ini').onchange = (e) => { periodoProc.ini = e.target.value; desenhar(el); };
    lado.querySelector('#pp-fim').onchange = (e) => { periodoProc.fim = e.target.value; desenhar(el); };
    lado.querySelector('#pp-limpar').onclick = () => { periodoProc.ini = ''; periodoProc.fim = ''; montarLado(el); desenhar(el); };
  }
}

function desenhar(el) {
  const aba = abaAtual;
  el.querySelectorAll('.tv-abas a').forEach(a => a.classList.toggle('ativa', a.dataset.aba === aba));
  if (aba === 'reposicao') desenharReposicao(el);
  else {
    const total = aba === 'atrasados' ? desenharAtrasados(el) : aba === 'processo' ? desenharProcesso(el) : desenharSemana(el, aba);
    el.querySelector('#tv-kpi').innerHTML = `<div class="tv-qtd"><span>QTD</span><b>${num(total)}</b></div>`;
  }
  el.querySelector('#tv-hora').textContent = ultima ? `Atualizado ${ultima.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : '';
}

// rola sozinho o que não cabe na tela (colunas e tabelas)
function iniciarRolagem(el) {
  clearInterval(rolagem);
  const pausa = new WeakMap();
  rolagem = setInterval(() => {
    if (!document.body.contains(el)) return clearInterval(rolagem);
    if (pref.get('rolar', 'sim') !== 'sim') return;
    el.querySelectorAll('.tv-linhas, .tv-rolar').forEach(c => {
      if (c.scrollHeight <= c.clientHeight + 2) return;
      const p = pausa.get(c) || 0; if (p > 0) return pausa.set(c, p - 1);
      if (c.scrollTop + c.clientHeight >= c.scrollHeight - 1) { pausa.set(c, 60); setTimeout(() => { c.scrollTop = 0; pausa.set(c, 60); }, 3000); return; }
      c.scrollTop += 1;
    });
  }, 50);
}

export async function render(el) {
  document.documentElement.classList.add('modo-tv');
  const pedida = (location.hash.split('/')[2] || '').toLowerCase();
  abaAtual = ABAS.some(a => a[0] === pedida) ? pedida : pref.get('aba', 'prev1');
  if (!ABAS.some(a => a[0] === abaAtual)) abaAtual = 'prev1';
  el.innerHTML = `<div class="tv">
    <div class="tv-topo">
      <nav class="tv-abas">${ABAS.map(([k, n]) => `<a href="#/tv/${k}" data-aba="${k}">${n}</a>`).join('')}</nav>
      <div class="tv-acoes">
        <span id="tv-hora" class="tv-hora"></span>
        <button class="tv-bt" id="tv-rolar" title="Rolar sozinho o que não cabe na tela">${pref.get('rolar', 'sim') === 'sim' ? '⏸ Pausar rolagem' : '▶ Rolar sozinho'}</button>
        <button class="tv-bt" id="tv-cheia" title="Tela cheia">⛶ Tela cheia</button>
        <a class="tv-bt" href="#/painel" id="tv-voltar">← Voltar ao app</a>
      </div>
    </div>
    <div class="tv-corpo">
      <div id="tv-area" class="tv-area"><div class="tv-vazio">Carregando…</div></div>
      <aside class="tv-lado">
        <img src="img/logo.png" alt="Stopball" class="tv-logo">
        <div id="tv-kpi"></div>
        <div id="tv-filtros" class="tv-filtros"></div>
      </aside>
    </div></div>`;
  el.querySelectorAll('.tv-abas a').forEach(a => a.onclick = async (e) => {
    e.preventDefault(); abaAtual = a.dataset.aba; pref.set('aba', abaAtual);
    history.replaceState(null, '', '#/tv/' + abaAtual);
    if (abaAtual === 'reposicao' && !reposicoes.length) { try { await carregarReposicoes(); } catch (er) { console.error(er); } }
    montarLado(el); desenhar(el);
  });
  el.querySelector('#tv-cheia').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());
  el.querySelector('#tv-rolar').onclick = (e) => {
    const novo = pref.get('rolar', 'sim') === 'sim' ? 'nao' : 'sim'; pref.set('rolar', novo);
    e.currentTarget.textContent = novo === 'sim' ? '⏸ Pausar rolagem' : '▶ Rolar sozinho';
  };
  el.querySelector('#tv-voltar').onclick = (e) => { e.preventDefault(); sair(); location.hash = '#/painel'; location.reload(); };
  let primeira = true;
  const atualizar = async () => {
    if (periodo.auto) Object.assign(periodo, semana(0));
    try {
      await Promise.all([carregarPedidos(), abaAtual === 'reposicao' || reposicoes.length ? carregarReposicoes() : null]);
      ultima = new Date();
      const foco = document.activeElement && el.contains(document.activeElement) && document.activeElement.closest('#tv-filtros');
      if (primeira || !foco) montarLado(el);
      primeira = false;
      desenhar(el);
    } catch (e) { el.querySelector('#tv-hora').textContent = '⚠ Sem conexão — tentando de novo'; console.error(e); }
  };
  await atualizar();
  clearInterval(timer);
  timer = setInterval(() => { if (!document.body.contains(el)) return clearInterval(timer); atualizar(); }, ATUALIZA_SEG * 1000);
  iniciarRolagem(el);
}

export function sair() { clearInterval(timer); clearInterval(rolagem); document.documentElement.classList.remove('modo-tv'); }
