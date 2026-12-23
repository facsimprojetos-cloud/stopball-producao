// Painel de TV "Previsões": pedidos em aberto em colunas de segunda a sexta, pelo dia da semana da data de entrega
// (mesma regra do BI "STOPBALL PREVISÕES"). Ao ir para EXPEDIÇÃO/ENTREGUE o pedido some da tela.
import { db } from '../estado.js';
import { h, num } from '../util.js';

const DIAS = ['SEGUNDA', 'TERÇA', 'QUARTA', 'QUINTA', 'SEXTA'];
const FORA = ['EXPEDIÇÃO', 'ENTREGUE'];
const ATUALIZA_SEG = 60;
const pref = {
  get(k, p) { try { return localStorage.getItem('stopball.tv.' + k) ?? p; } catch (_) { return p; } },
  set(k, v) { try { localStorage.setItem('stopball.tv.' + k, v); } catch (_) { /* sem armazenamento */ } },
};

let pedidos = [], timer = null, rolagem = null, ultima = null;
const filtro = { setor: pref.get('setor', ''), artigo: pref.get('artigo', ''), ordem: '', operador: pref.get('operador', '') };

// dia da semana (1 = segunda … 7 = domingo) da data AAAA-MM-DD, sem fuso
function diaSemana(iso) {
  if (!iso) return null;
  const [a, m, d] = iso.split('-').map(Number);
  const w = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
}

// "setor personalizado" do BI: na facção mostra o nome da facção; quem está fazendo aparece ao lado
export function setorPersonalizado(p) {
  if (p.setor === 'FACÇÃO') return `${p.faccao || 'AGUARDANDO FACÇÃO'}${p.dividido ? ' (DIV2)' : ''}`;
  return p.operador && p.inicio_setor ? `${p.setor} / ${p.operador}` : p.setor;
}

async function carregar() {
  const todos = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await db.from('v_pedidos')
      .select('id,numero,ordem,lote,qtd,artigo,setor,faccao,dividido,operador,inicio_setor,data_entrega,prazo_status')
      .not('setor', 'in', `(${FORA.map(s => `"${s}"`).join(',')})`)
      .order('qtd', { ascending: false }).range(de, de + 999);
    if (error) throw error;
    todos.push(...data);
    if (data.length < 1000) break;
  }
  pedidos = todos;
  ultima = new Date();
}

function filtrados() {
  const o = filtro.ordem.trim().toUpperCase();
  return pedidos.filter(p => (!filtro.setor || p.setor === filtro.setor)
    && (!filtro.artigo || (filtro.artigo === '!TERC' ? !/TERCEIRIZ/i.test(p.artigo || '') : p.artigo === filtro.artigo))
    && (!filtro.operador || p.operador === filtro.operador || p.faccao === filtro.operador)
    && (!o || String(p.ordem || '').toUpperCase().includes(o)));
}

const lista = (campo) => [...new Set(pedidos.map(p => p[campo]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
const sel = (nome, rotulo, itens, extra = '') => `<label class="tv-filtro"><span>${rotulo}</span><select data-f="${nome}">
  <option value="">Todos</option>${extra}${itens.map(v => `<option ${filtro[nome] === v ? 'selected' : ''}>${h(v)}</option>`).join('')}</select></label>`;

function desenhar(el) {
  const ps = filtrados();
  const col = DIAS.map(() => []);
  for (const p of ps) { const d = diaSemana(p.data_entrega); if (d >= 1 && d <= 5) col[d - 1].push(p); }
  const total = col.flat().reduce((s, p) => s + (Number(p.qtd) || 0), 0);
  const corpoCol = el.querySelectorAll('.tv-col .tv-linhas');
  const topos = [...corpoCol].map(c => c.scrollTop);
  el.querySelector('#tv-colunas').innerHTML = col.map((c, i) => {
    const soma = c.reduce((s, p) => s + (Number(p.qtd) || 0), 0);
    return `<section class="tv-col">
      <header><h2>${DIAS[i]}</h2><div class="tv-tot"><b>${num(soma)}</b><small>${c.length} pedido${c.length === 1 ? '' : 's'}</small></div></header>
      <div class="tv-cab"><span>ORDEM</span><span>SETOR PERSONALIZADO</span><span>L</span><span>QTD</span></div>
      <div class="tv-linhas">${c.map(p => `<div class="tv-lin ${p.prazo_status === 'ATRASADO' ? 'atr' : ''}" title="OP ${h(p.numero)} · entrega ${h(p.data_entrega || '')}">
        <span>${h(p.ordem)}</span><span>${h(setorPersonalizado(p))}</span><span>${h(p.lote || '-')}</span><span>${num(p.qtd)}</span></div>`).join('')
        || '<div class="tv-vazio">Nada para entregar</div>'}</div></section>`;
  }).join('');
  el.querySelectorAll('.tv-col .tv-linhas').forEach((c, i) => { c.scrollTop = topos[i] || 0; });
  el.querySelector('#tv-total').textContent = num(total);
  el.querySelector('#tv-hora').textContent = ultima ? `Atualizado ${ultima.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : '';
}

function montarFiltros(el) {
  el.querySelector('#tv-filtros').innerHTML = `
    ${sel('setor', 'SETOR', lista('setor'))}
    ${sel('artigo', 'ARTIGO', lista('artigo'), `<option value="!TERC" ${filtro.artigo === '!TERC' ? 'selected' : ''}>Todos, menos terceirizados</option>`)}
    <label class="tv-filtro"><span>ORDEM</span><input data-f="ordem" value="${h(filtro.ordem)}" placeholder="Digite…"></label>
    ${sel('operador', 'OPERADOR / FACÇÃO', [...new Set([...lista('operador'), ...lista('faccao')])].sort())}`;
  el.querySelectorAll('[data-f]').forEach(c => c.addEventListener(c.tagName === 'INPUT' ? 'input' : 'change', () => {
    filtro[c.dataset.f] = c.value; if (c.dataset.f !== 'ordem') pref.set(c.dataset.f, c.value); desenhar(el);
  }));
}

// rola cada coluna devagar quando não cabe na tela (para a TV mostrar tudo sozinha)
function iniciarRolagem(el) {
  clearInterval(rolagem);
  const pausa = new WeakMap();
  rolagem = setInterval(() => {
    if (!document.body.contains(el)) return clearInterval(rolagem);
    if (pref.get('rolar', 'sim') !== 'sim') return;
    el.querySelectorAll('.tv-linhas').forEach(c => {
      if (c.scrollHeight <= c.clientHeight + 2) return;
      const p = pausa.get(c) || 0; if (p > 0) return pausa.set(c, p - 1);
      if (c.scrollTop + c.clientHeight >= c.scrollHeight - 1) { pausa.set(c, 60); setTimeout(() => { c.scrollTop = 0; pausa.set(c, 60); }, 3000); return; }
      c.scrollTop += 1;
    });
  }, 50);
}

export async function render(el) {
  document.documentElement.classList.add('modo-tv');
  el.innerHTML = `<div class="tv">
    <div class="tv-topo">
      <h1>PREVISÕES DE ENTREGA</h1>
      <div class="tv-acoes">
        <span id="tv-hora" class="tv-hora"></span>
        <button class="tv-bt" id="tv-rolar" title="Rolar as colunas sozinho">${pref.get('rolar', 'sim') === 'sim' ? '⏸ Pausar rolagem' : '▶ Rolar sozinho'}</button>
        <button class="tv-bt" id="tv-cheia" title="Tela cheia">⛶ Tela cheia</button>
        <a class="tv-bt" href="#/painel" id="tv-voltar">← Voltar ao app</a>
      </div>
    </div>
    <div class="tv-corpo">
      <div id="tv-colunas" class="tv-colunas"><div class="tv-vazio">Carregando…</div></div>
      <aside class="tv-lado">
        <img src="img/logo.png" alt="Stopball" class="tv-logo">
        <div class="tv-qtd"><span>QTD</span><b id="tv-total">…</b></div>
        <div id="tv-filtros" class="tv-filtros"></div>
      </aside>
    </div></div>`;
  el.querySelector('#tv-cheia').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());
  el.querySelector('#tv-rolar').onclick = (e) => {
    const novo = pref.get('rolar', 'sim') === 'sim' ? 'nao' : 'sim'; pref.set('rolar', novo);
    e.currentTarget.textContent = novo === 'sim' ? '⏸ Pausar rolagem' : '▶ Rolar sozinho';
  };
  el.querySelector('#tv-voltar').onclick = (e) => { e.preventDefault(); sair(); location.hash = '#/painel'; location.reload(); };
  const atualizar = async () => {
    try { await carregar(); if (!el.querySelector('#tv-filtros select')) montarFiltros(el); desenhar(el); }
    catch (e) { el.querySelector('#tv-hora').textContent = '⚠ Sem conexão — tentando de novo'; console.error(e); }
  };
  await atualizar();
  clearInterval(timer);
  timer = setInterval(() => { if (!document.body.contains(el)) return clearInterval(timer); atualizar(); }, ATUALIZA_SEG * 1000);
  iniciarRolagem(el);
}

export function sair() { clearInterval(timer); clearInterval(rolagem); document.documentElement.classList.remove('modo-tv'); }
