// Lista geral de pedidos (antiga view GESTÃO)
import { db, tem } from '../estado.js';
import { h, chip, ler, num, data, cadastros, opcoes, toast, msgErro, confirmar } from '../util.js';
import { abrirPedido, formPedido, podeEditar, chipPrazo, imprimirOPs, abrirArquivo } from '../pedido.js';

const POR_PAGINA = 100;
const f = { busca: '', setor: '', vendedor: '', prazo: '', encerrados: false, ent_de: '', ent_ate: '', limpeza: false, pagina: 0 };
const selecionados = new Map(); // id → pedido (mantém a seleção ao trocar de página/filtro)

export async function render(el) {
  const c = await cadastros(db);
  el.innerHTML = `
    <div class="cab"><div><h1>Pedidos</h1><p>Por padrão mostra os pedidos em produção. Para ver os que já estão em <b>EXPEDIÇÃO</b> ou <b>ENTREGUE</b>, marque “Mostrar expedição e entregues”, escolha o setor ou busque pelo número/ordem (a busca procura em todos).</p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="ops" disabled>🖨 Imprimir OPs</button>
      ${tem('pedidos') ? `<button class="btn" id="m-exp" disabled title="Envia os pedidos marcados para a EXPEDIÇÃO">📦 Enviar p/ expedição</button>
      <button class="btn" id="m-ent" disabled title="Marca os pedidos selecionados como ENTREGUE">✅ Marcar entregue</button>` : ''}
      ${tem('admin') ? '<button class="btn perigo" id="m-exc" disabled title="Apaga de vez os pedidos selecionados (ex.: lançados como teste)">🗑 Excluir</button>' : ''}
      ${podeEditar() ? '<button class="btn pri" id="novo">+ Novo pedido</button>' : ''}</div></div>
    <form class="filtros" id="ff">
      <label class="campo">Buscar<input name="busca" value="${h(f.busca)}" placeholder="nº da OP, ordem, cliente, lote…"></label>
      <label class="campo">Setor<select name="setor">${opcoes(c.setores, f.setor, 'nome', 'id', 'Todos')}</select></label>
      <label class="campo">Vendedor<select name="vendedor">${opcoes(c.vendedores, f.vendedor, 'nome', 'id', 'Todos')}</select></label>
      <label class="campo">Prazo no setor<select name="prazo"><option value="">Todos</option>
        ${['ATRASADO', 'VENCE HOJE', 'NO PRAZO'].map(x => `<option ${f.prazo === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label class="campo">Entrega de<input type="date" name="ent_de" value="${h(f.ent_de)}"></label>
      <label class="campo">Entrega até<input type="date" name="ent_ate" value="${h(f.ent_ate)}"></label>
      <label style="align-self:center"><input type="checkbox" name="encerrados" ${f.encerrados ? 'checked' : ''}> Mostrar expedição e entregues</label>
      <label style="align-self:center" title="Pedidos que foram para a expedição na limpeza da virada (entrega até 18/12)"><input type="checkbox" name="limpeza" ${f.limpeza ? 'checked' : ''}> Só da limpeza da virada</label>
      <button class="btn" type="submit">Filtrar</button>
    </form>
    <div id="res"><div class="vazio"><div class="spinner" style="margin:auto"></div></div></div>`;
  el.querySelector('#novo')?.addEventListener('click', () => formPedido(null, (id) => { render(el); abrirPedido(id); }));
  const btOps = el.querySelector('#ops');
  const atualizarOps = () => {
    btOps.disabled = !selecionados.size; btOps.textContent = selecionados.size ? `🖨 Imprimir ${selecionados.size} OP(s)` : '🖨 Imprimir OPs';
    ['#m-exp', '#m-ent', '#m-exc'].forEach(id => { const b = el.querySelector(id); if (b) b.disabled = !selecionados.size; });
  };
  const emMassa = async (destino) => {
    const ids = [...selecionados.keys()];
    if (!await confirmar(`Enviar para ${destino}`, `Mover <b>${num(ids.length)} pedido(s)</b> para <b>${destino}</b>? O setor atual de cada um é fechado no histórico.`, 'Mover')) return;
    const { data: n, error } = await db.rpc('mover_em_massa', { p_ids: ids, p_destino: destino });
    if (error) return toast(msgErro(error), 'erro');
    toast(`${num(n)} pedido(s) movidos para ${destino}.`, 'ok'); selecionados.clear(); atualizarOps(); carregar();
  };
  el.querySelector('#m-exp')?.addEventListener('click', () => emMassa('EXPEDIÇÃO'));
  el.querySelector('#m-ent')?.addEventListener('click', () => emMassa('ENTREGUE'));
  el.querySelector('#m-exc')?.addEventListener('click', async () => {
    const lista = [...selecionados.values()];
    if (lista.length > 500) return toast('Exclua no máximo 500 pedidos por vez.', 'erro');
    const nomes = lista.slice(0, 8).map(p => `OP ${String(p.numero).padStart(5, '0')} · ${h(p.ordem)}`).join('<br>') + (lista.length > 8 ? `<br>… e mais ${lista.length - 8}` : '');
    if (!await confirmar('Excluir pedidos', `Apagar <b>de vez</b> ${num(lista.length)} pedido(s), com o histórico e as reposições deles? Isso não pode ser desfeito pelo app.<br><br>${nomes}`, 'Excluir', 'perigo')) return;
    const { data: n, error } = await db.rpc('excluir_pedidos', { p_ids: lista.map(p => p.id) });
    if (error) return toast(msgErro(error), 'erro');
    toast(`${num(n)} pedido(s) excluído(s).`, 'ok'); selecionados.clear(); atualizarOps(); carregar();
  });
  btOps.onclick = () => imprimirOPs([...selecionados.values()]);
  atualizarOps();
  const form = el.querySelector('#ff');
  ['encerrados', 'limpeza'].forEach(n => form[n].addEventListener('change', () => form.requestSubmit()));
  form.onsubmit = (e) => {
    e.preventDefault();
    Object.assign(f, { busca: form.busca.value.trim(), setor: form.setor.value, vendedor: form.vendedor.value,
      prazo: form.prazo.value, encerrados: form.encerrados.checked, ent_de: form.ent_de.value, ent_ate: form.ent_ate.value,
      limpeza: form.limpeza.checked, pagina: 0 });
    carregar();
  };
  const encerradosIds = c.setores.filter(s => ['EXPEDIÇÃO', 'ENTREGUE'].includes(s.nome)).map(s => s.id);

  const CAMPOS = 'id,numero,ordem,lote,artigo,qtd,vendedor,cliente,setor,setor_id,data_pedido,data_entrega,previsao_setor,prazo_status,faccao,inicio_setor,operador,limpeza_virada_em,arquivo';
  function consulta(campos, opts) {
    let q = db.from('v_pedidos').select(campos, opts);
    if (f.busca) {
      const t = f.busca.replace(/[,()%]/g, ' '); const n = /^\s*(op\s*)?\d+\s*$/i.test(t) ? Number(t.replace(/\D/g, '')) : null;
      q = q.or(`ordem.ilike.%${t}%,cliente.ilike.%${t}%,lote.ilike.%${t}%,artigo.ilike.%${t}%${n ? `,numero.eq.${n}` : ''}`);
    }
    if (f.setor) q = q.eq('setor_id', f.setor);
    else if (!f.encerrados && !f.limpeza && !f.busca && encerradosIds.length) q = q.not('setor_id', 'in', `(${encerradosIds.join(',')})`);
    if (f.vendedor) q = q.eq('vendedor_id', f.vendedor);
    if (f.prazo) q = q.eq('prazo_status', f.prazo);
    if (f.ent_de) q = q.gte('data_entrega', f.ent_de);
    if (f.ent_ate) q = q.lte('data_entrega', f.ent_ate);
    if (f.limpeza) q = q.not('limpeza_virada_em', 'is', null);
    return q;
  }
  async function carregar() {
    const res = el.querySelector('#res');
    let q = consulta(CAMPOS, { count: 'exact' });
    q = q.order('data_entrega', { ascending: true, nullsFirst: false }).range(f.pagina * POR_PAGINA, f.pagina * POR_PAGINA + POR_PAGINA - 1);
    const { data: lista, count, error } = await q;
    if (error) { res.innerHTML = `<div class="erro-box">${h(msgErro(error))}</div>`; return; }
    const paginas = Math.max(1, Math.ceil((count || 0) / POR_PAGINA));
    res.innerHTML = `<div class="muted peq" style="margin-bottom:6px">${num(count)} pedido(s)</div>
      <div class="tabela-wrap"><table class="clicavel"><thead><tr><th style="width:34px"><input type="checkbox" id="sel-todos" title="Selecionar todos desta página"></th><th>OP</th><th style="width:44px" title="PDF do pedido">PDF</th><th>Ordem</th><th>Lote</th><th>Artigo</th><th>Qtd</th><th>Vendedor</th>
        <th>Setor</th><th>Prazo no setor</th><th>Entrega</th><th>Facção</th></tr></thead>
      <tbody>${lista.map(p => `<tr data-id="${p.id}"><td class="sel"><input type="checkbox" data-sel="${p.id}" ${selecionados.has(p.id) ? 'checked' : ''}></td><td class="muted">${String(p.numero).padStart(5, '0')}</td><td class="sel">${p.arquivo ? `<button class="btn peq" data-pdf="${p.id}" title="Abrir o PDF do pedido">📄</button>` : '<span class="muted">—</span>'}</td><td class="forte">${h(p.ordem)}</td><td>${h(p.lote || '')}</td><td>${h(p.artigo || '')}</td>
        <td>${num(p.qtd)}</td><td>${h(p.vendedor || '')}</td><td>${chip(p.setor, 'acento')}${p.inicio_setor ? ' ' + chip('em andamento', 'info') : ''}${p.limpeza_virada_em && p.setor === 'EXPEDIÇÃO' ? ' <span class="chip limpeza">🧹 limpeza</span>' : ''}</td>
        <td>${chipPrazo(p)}</td><td>${data(p.data_entrega)}</td><td>${h(p.faccao || '')}</td></tr>`).join('') || '<tr><td colspan="12" class="vazio">Nada encontrado.</td></tr>'}</tbody></table></div>
      <div style="display:flex;gap:8px;align-items:center;justify-content:flex-end;margin-top:8px">
        <button class="btn peq" id="ant" ${f.pagina === 0 ? 'disabled' : ''}>‹ Anterior</button>
        <span class="muted peq">Página ${f.pagina + 1} de ${paginas}</span>
        <button class="btn peq" id="prox" ${f.pagina + 1 >= paginas ? 'disabled' : ''}>Próxima ›</button></div>`;
    res.querySelectorAll('tr[data-id]').forEach(tr => tr.onclick = (e) => { if (!e.target.closest('td.sel')) abrirPedido(tr.dataset.id, carregar); });
    const marcar = (cb) => { const p = lista.find(x => x.id === cb.dataset.sel); cb.checked ? selecionados.set(p.id, p) : selecionados.delete(p.id); };
    res.querySelectorAll('[data-pdf]').forEach(b => b.onclick = (e) => { e.stopPropagation(); abrirArquivo(lista.find(x => x.id === b.dataset.pdf)?.arquivo); });
    res.querySelectorAll('[data-sel]').forEach(cb => cb.onchange = () => { marcar(cb); atualizarOps(); });
    res.querySelector('#sel-todos').onchange = (e) => { res.querySelectorAll('[data-sel]').forEach(cb => { cb.checked = e.target.checked; marcar(cb); }); atualizarOps(); };
    res.querySelector('.muted.peq').insertAdjacentHTML('beforeend', (count > lista.length && count <= 5000 && selecionados.size < count ? ` · <a href="#" id="sel-filtro">selecionar todos os ${num(count)} do filtro</a>` : '')
      + (selecionados.size ? ` · <b>${num(selecionados.size)} selecionado(s)</b> <a href="#" id="limpar-sel">limpar seleção</a>` : ''));
    res.querySelector('#sel-filtro')?.addEventListener('click', async (e) => {
      e.preventDefault(); e.target.textContent = 'selecionando…';
      for (let de = 0; de < count; de += 1000) {
        const { data: d, error: er } = await consulta(CAMPOS).order('numero').range(de, de + 999);
        if (er) return toast(msgErro(er), 'erro');
        d.forEach(p => selecionados.set(p.id, p));
      }
      atualizarOps(); carregar();
    });
    res.querySelector('#limpar-sel')?.addEventListener('click', (e) => { e.preventDefault(); selecionados.clear(); atualizarOps(); carregar(); });
    res.querySelector('#ant').onclick = () => { f.pagina--; carregar(); };
    res.querySelector('#prox').onclick = () => { f.pagina++; carregar(); };
  }
  carregar();
}
