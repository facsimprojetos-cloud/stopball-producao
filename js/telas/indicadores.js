// Indicadores de gestão: pedidos e peças por mês, separando terceirizados (TR) dos demais
import { db } from '../estado.js';
import { h, num, ler, hojeISO } from '../util.js';

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const f = { ini: hojeISO().slice(0, 4) + '-01-01', fim: hojeISO(), base: 'pedido' };

export async function render(el) {
  el.innerHTML = `
    <div class="cab"><div><h1>Indicadores</h1><p>Pedidos e peças por mês, separando os <b>terceirizados (TR)</b> dos demais. As cópias DIV2 de pedidos divididos não contam, para não repetir a quantidade.</p></div></div>
    <form class="filtros" id="fi">
      <label class="campo">De<input type="date" name="ini" value="${f.ini}"></label>
      <label class="campo">Até<input type="date" name="fim" value="${f.fim}"></label>
      <label class="campo">Contar pelo mês da<select name="base">
        <option value="pedido" ${f.base === 'pedido' ? 'selected' : ''}>Data do pedido (entrada)</option>
        <option value="entrega" ${f.base === 'entrega' ? 'selected' : ''}>Data de entrega</option></select></label>
      <button class="btn" type="submit">Filtrar</button>
      <span style="align-self:end;display:flex;gap:6px"><button class="btn" type="button" data-ano="0">Este ano</button><button class="btn" type="button" data-ano="-1">Ano passado</button></span>
    </form>
    <div id="res"><div class="vazio"><div class="spinner" style="margin:auto"></div></div></div>`;
  const form = el.querySelector('#fi');
  form.onsubmit = (e) => { e.preventDefault(); Object.assign(f, { ini: form.ini.value, fim: form.fim.value, base: form.base.value }); carregar(); };
  el.querySelectorAll('[data-ano]').forEach(b => b.onclick = () => {
    const ano = Number(hojeISO().slice(0, 4)) + Number(b.dataset.ano);
    form.ini.value = `${ano}-01-01`; form.fim.value = b.dataset.ano === '0' ? hojeISO() : `${ano}-12-31`; form.requestSubmit();
  });

  async function carregar() {
    const res = el.querySelector('#res');
    const linhas = await ler(db.rpc('indicadores_mensais', { p_ini: f.ini, p_fim: f.fim, p_base: f.base }));
    const t = linhas.reduce((a, l) => ({ p: a.p + +l.pedidos, q: a.q + +l.pecas, pt: a.pt + +l.pedidos_tr, qt: a.qt + +l.pecas_tr }), { p: 0, q: 0, pt: 0, qt: 0 });
    const max = Math.max(1, ...linhas.map(l => +l.pecas + +l.pecas_tr));
    const nomeMes = (d) => `${MESES[Number(d.slice(5, 7)) - 1]}/${d.slice(2, 4)}`;
    res.innerHTML = `
      <div class="ind-cards">
        <div class="ind-card"><span>Pedidos (sem TR)</span><b>${num(t.p)}</b><small>${num(t.q)} peças</small></div>
        <div class="ind-card tr"><span>Pedidos TR</span><b>${num(t.pt)}</b><small>${num(t.qt)} peças</small></div>
        <div class="ind-card tot"><span>Total</span><b>${num(t.p + t.pt)}</b><small>${num(t.q + t.qt)} peças</small></div>
      </div>
      <div class="ind-grafico">${linhas.map(l => `<div class="ind-barra" title="${nomeMes(l.mes)}: ${num(l.pecas)} peças sem TR + ${num(l.pecas_tr)} TR">
          <div class="ind-pilha"><i class="tr" style="height:${(+l.pecas_tr / max * 100).toFixed(1)}%"></i><i style="height:${(+l.pecas / max * 100).toFixed(1)}%"></i></div>
          <b>${num(+l.pecas + +l.pecas_tr)}</b><span>${nomeMes(l.mes)}</span></div>`).join('') || '<div class="vazio">Sem pedidos no período.</div>'}</div>
      <div class="muted peq" style="margin:4px 0 12px"><i class="ind-leg"></i> sem TR &nbsp; <i class="ind-leg tr"></i> TR (terceirizados) — peças por mês</div>
      <div class="tabela-wrap"><table><thead><tr><th>Mês</th><th>Pedidos</th><th>Peças</th><th>Pedidos TR</th><th>Peças TR</th><th>Total pedidos</th><th>Total peças</th></tr></thead>
        <tbody>${linhas.map(l => `<tr><td class="forte">${nomeMes(l.mes)}</td><td>${num(l.pedidos)}</td><td>${num(l.pecas)}</td><td>${num(l.pedidos_tr)}</td><td>${num(l.pecas_tr)}</td>
          <td class="forte">${num(+l.pedidos + +l.pedidos_tr)}</td><td class="forte">${num(+l.pecas + +l.pecas_tr)}</td></tr>`).join('')}
          <tr class="total"><td class="forte">Total</td><td>${num(t.p)}</td><td>${num(t.q)}</td><td>${num(t.pt)}</td><td>${num(t.qt)}</td><td class="forte">${num(t.p + t.pt)}</td><td class="forte">${num(t.q + t.qt)}</td></tr></tbody></table></div>`;
  }
  carregar();
}
