// Pedido: detalhes, ações (iniciar, finalizar, facção, dividir…), formulário, reposições e OP.
import { db, ctx, tem } from './estado.js';
import { BUCKET, PASTA_APPSHEET, AREAS } from './config.js';
import { h, chip, modal, toast, msgErro, ler, data, dataHora, num, cadastros, limparCache, ativos, opcoes,
  confirmar, imprimirHtml, nomeArquivo, hojeISO, qrSvg } from './util.js';
import { abrirChecklist, seloChecklist, checklistOk, ehGrid } from './checklist.js';
export { abrirChecklist, seloChecklist };

export const CAMPOS_LISTA = [
  ['linha', 'Linha'], ['costura', 'Costura'], ['manga', 'Manga'], ['escudos', 'Escudos'], ['tecidos', 'Tecidos'],
  ['gola', 'Gola'], ['codigo_gola', 'Código da gola'], ['cor', 'Cor'], ['cor_meiao', 'Cor do meião'],
];

// ---------- regras de tela ----------
export const podeMover = (p) => tem('admin') || (p.areas || []).some(a => ctx.perfis.includes(a));
export const podeEditar = () => tem('pedidos');

// escudo especial = qualquer escudo que não seja só SUBLIMADO (precisa ser enviado antes da CALANDRA)
export const escudosEspeciais = (p) => (p.escudos || []).filter(e => e.trim() && e.trim().toUpperCase() !== 'SUBLIMADO');
export const ehEscudoEspecial = (p) => p.escudo_especial ?? escudosEspeciais(p).length > 0;
// reposição: quem mandou e se já voltou para o setor de origem (para essa pessoa casar as peças)
export const voltouDaReposicao = (p) => !!p.rep_voltou_em && p.setor_id === p.rep_origem_setor_id;
export function seloReposicao(p) {
  if (!p.rep_origem_setor_id) return '';
  const quem = h(p.rep_operador || 'sem operador');
  if (voltouDaReposicao(p)) return `<span class="chip repos volta" title="Voltou da reposição em ${h(dataHora(p.rep_voltou_em))}. Quem mandou: ${quem}">🔁 Veio da reposição · ${quem}</span>`;
  return `<span class="chip repos" title="Mandado para a reposição em ${h(dataHora(p.rep_desde))}, saindo de ${h(p.rep_origem || '')}">🔁 Reposição · ${quem} (${h(p.rep_origem || '')})</span>`;
}
export const seloLimpeza = (p) => p.limpeza_virada_em && ['EXPEDIÇÃO'].includes(p.setor)
  ? `<span class="chip limpeza" title="Entrega até 18/12 que ainda estava em aberto na virada do sistema. Confira e passe para ENTREGUE.">🧹 Limpeza da virada</span>` : '';
export function seloEscudo(p) {
  if (!ehEscudoEspecial(p)) return '';
  const tipos = h(escudosEspeciais(p).join(' + '));
  return p.escudo_enviado_em
    ? `<span class="chip escudo ok" title="Escudo enviado por ${h(p.escudo_enviado_por || '')} em ${h(dataHora(p.escudo_enviado_em))}">🛡 ${tipos} · enviado</span>`
    : `<span class="chip escudo" title="Escudo especial: marque como enviado antes da CALANDRA">🛡 ${tipos}</span>`;
}
// mesma chave do banco (stopball.chave): maiúsculas, sem acento, espaços simples
export const chaveOrdem = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase().replace(/\s+/g, ' ');
export async function marcarEscudo(p, enviado, depois) {
  const { data, error } = await db.rpc('marcar_escudo_enviado', { p_pedido: p.id, p_enviado: enviado });
  if (error) return toast(msgErro(error), 'erro');
  Object.assign(p, { escudo_enviado_em: data.escudo_enviado_em, escudo_enviado_por: data.escudo_enviado_por });
  toast(enviado ? 'Escudo marcado como enviado.' : 'Marcação de escudo enviado removida.', 'ok');
  depois && depois(p);
}

export function chipPrazo(p) {
  if (!p.previsao_setor) return '';
  const t = { 'ATRASADO': 'erro', 'VENCE HOJE': 'alerta', 'NO PRAZO': 'ok' }[p.prazo_status] || '';
  return chip(`${p.prazo_status} · ${data(p.previsao_setor)}`, t);
}
export function chipSituacao(p) {
  return p.inicio_setor ? chip(`Em andamento · ${p.operador || ''}`, 'info') : chip('Na fila');
}
export const resumoEspec = (p) => CAMPOS_LISTA.filter(([k]) => (p[k] || []).length && ['linha', 'tecidos', 'gola', 'escudos'].includes(k))
  .map(([k, r]) => `${r}: ${p[k].join(', ')}`).join(' · ');

export async function buscarPedido(id) {
  const [p] = await ler(db.from('v_pedidos').select('*').eq('id', id));
  if (!p) throw new Error('Pedido não encontrado.');
  return p;
}

// ---------- arquivo ----------
export async function abrirArquivo(caminho) {
  if (!caminho) return;
  if (/^https?:/i.test(caminho)) return window.open(caminho, '_blank');
  if (caminho.startsWith('GESTÃO_Files_/') || caminho.includes('_Files_/')) {
    // arquivo antigo do AppSheet: fica na pasta do app no Google Drive
    return window.open(PASTA_APPSHEET + encodeURIComponent(caminho.split('/').pop()), '_blank');
  }
  const aba = window.open('', '_blank'); // abre já no clique, para o navegador não bloquear
  const { data: d, error } = await db.storage.from(BUCKET).createSignedUrl(caminho, 3600);
  if (error) { aba?.close(); return toast(msgErro(error), 'erro'); }
  if (aba) aba.location.href = d.signedUrl; else window.open(d.signedUrl, '_blank');
}
async function enviarArquivo(file, pasta) {
  const nome = file.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_');
  const caminho = `${pasta}/${Date.now()}_${nome}`;
  const { error } = await db.storage.from(BUCKET).upload(caminho, file, { upsert: false });
  if (error) throw error;
  return caminho;
}

// ---------- ações de setor ----------
export async function iniciar(pedidos, depois) {
  const lista = [].concat(pedidos);
  const c = await cadastros(db);
  modal({
    titulo: lista.length > 1 ? `Iniciar ${lista.length} pedidos` : `Iniciar · ${lista[0].ordem}`,
    corpo: `<form id="fi" class="grade">
      <div class="muted">Setor: <b>${h(lista[0].setor)}</b>${lista.length > 1 ? ` · ${lista.map(p => h(p.ordem)).join(', ')}` : ''}</div>
      ${lista.length === 1 && voltouDaReposicao(lista[0]) ? `<div class="aviso-lote">🔁 Este pedido <b>voltou da reposição</b> — quem mandou foi <b>${h(lista[0].rep_operador || '')}</b>, que casa as peças.</div>` : ''}
      <label class="campo">Operador<select name="op" required>${opcoes(ativos(c.operadores), lista.length === 1 && voltouDaReposicao(lista[0]) ? lista[0].rep_operador_id : '', 'nome')}</select></label>
    </form>`,
    botoes: [{ texto: 'Cancelar' }, { texto: 'Iniciar', classe: 'pri', acao: async (m) => {
      const f = m.querySelector('#fi'); if (!f.reportValidity()) return false;
      let ok = 0;
      for (const p of lista) {
        const { error } = await db.rpc('iniciar_setor', { p_pedido: p.id, p_operador: Number(f.op.value) });
        if (error) toast(`${p.ordem}: ${msgErro(error)}`, 'erro'); else ok++;
      }
      if (ok) toast(ok > 1 ? `${ok} pedidos iniciados.` : 'Setor iniciado.', 'ok');
      depois && depois();
    } }]
  });
}

// atalho: finaliza o setor atual e manda direto para um setor fixo (ex.: COSTURA → REVISÃO)
export async function finalizarPara(p, nomeSetor, depois) {
  const c = await cadastros(db);
  const dest = (c.setores || []).find(x => x.nome === nomeSetor);
  if (!dest) return toast(`Setor ${nomeSetor} não encontrado.`, 'erro');
  if (!p.inicio_setor) {
    // ainda não iniciado: pergunta quem fez e registra início + fim de uma vez
    return modal({
      titulo: `Finalizar ${p.setor} → ${nomeSetor}`,
      corpo: `<form id="fp" class="grade"><p class="muted" style="margin:0">${h(p.ordem)}${p.lote ? ' · lote ' + h(p.lote) : ''} · ${num(p.qtd)} peças</p>
        <label class="campo">Quem fez?<select name="op" required>${opcoes(ativos(c.operadores), '', 'nome')}</select></label></form>`,
      botoes: [{ texto: 'Cancelar' }, { texto: `Finalizar → ${nomeSetor}`, classe: 'pri', acao: async (m) => {
        const f = m.querySelector('#fp'); if (!f.reportValidity()) return false;
        const r1 = await db.rpc('iniciar_setor', { p_pedido: p.id, p_operador: Number(f.op.value) });
        if (r1.error) { toast(msgErro(r1.error), 'erro'); return false; }
        const r2 = await db.rpc('finalizar_setor', { p_pedido: p.id, p_proximo_setor: dest.id });
        if (r2.error) { toast(msgErro(r2.error), 'erro'); depois?.(); return false; }
        toast(`${p.ordem}: ${p.setor} finalizado → ${nomeSetor}.`, 'ok'); depois?.();
      } }]
    });
  }
  const { error } = await db.rpc('finalizar_setor', { p_pedido: p.id, p_proximo_setor: dest.id });
  if (error) return toast(msgErro(error), 'erro');
  toast(`${p.ordem}: ${p.setor} finalizado → ${nomeSetor}.`, 'ok');
  depois?.();
}
export async function finalizar(pedidos, depois, sugerido = null) {
  const lista = [].concat(pedidos);
  const semCk = lista.filter(p => ehGrid(p) && !checklistOk(p));
  if (semCk.length) {
    toast(semCk.length > 1 ? `${semCk.length} pedidos estão sem o checklist do grid concluído.` : 'Conclua o checklist do grid antes de finalizar o DESIGN-GRID.', 'erro');
    if (semCk.length === 1) abrirChecklist(semCk[0], depois);
    return;
  }
  const c = await cadastros(db);
  const setores = ativos(c.setores).filter(s => s.id !== lista[0].setor_id);
  const grupos = AREAS.map(([k, r]) => [r, setores.filter(s => (s.areas || [])[0] === k)]).filter(([, l]) => l.length);
  const soltos = setores.filter(s => !(s.areas || []).length);
  const opts = '<option value="">Escolha o próximo setor…</option>' + grupos.map(([r, l]) =>
    `<optgroup label="${h(r)}">${l.map(s => `<option value="${s.id}" ${s.id === sugerido ? 'selected' : ''}>${h(s.nome)}</option>`).join('')}</optgroup>`).join('') +
    soltos.map(s => `<option value="${s.id}" ${s.id === sugerido ? 'selected' : ''}>${h(s.nome)}</option>`).join('');
  modal({
    titulo: lista.length > 1 ? `Finalizar ${lista.length} pedidos` : `Finalizar ${lista[0].setor} · ${lista[0].ordem}`,
    corpo: `<form id="ff" class="grade">
      <p class="muted" style="margin:0">Grava o apontamento do setor <b>${h(lista[0].setor)}</b> (início, fim agora, operador e quantidade), passa o pedido para o próximo setor e recalcula a previsão.</p>
      <label class="campo">Próximo setor<select name="prox" required>${opts}</select></label>
      ${lista.length === 1 ? `<label class="campo">Quantidade feita <input name="qtd" type="number" min="0" step="1" value="${h(lista[0].qtd ?? '')}"></label>` : ''}
    </form>`,
    botoes: [{ texto: 'Cancelar' }, { texto: 'Finalizar', classe: 'pri', acao: async (m) => {
      const f = m.querySelector('#ff'); if (!f.reportValidity()) return false;
      let ok = 0;
      for (const p of lista) {
        const qtd = f.qtd && f.qtd.value !== '' ? Number(f.qtd.value) : null;
        const { error } = await db.rpc('finalizar_setor', { p_pedido: p.id, p_proximo_setor: Number(f.prox.value), p_qtd: qtd });
        if (error) toast(`${p.ordem}: ${msgErro(error)}`, 'erro'); else ok++;
      }
      if (ok) toast(ok > 1 ? `${ok} pedidos finalizados.` : 'Setor finalizado.', 'ok');
      depois && depois();
    } }]
  });
}

async function escolherFaccao(p, dividir, depois) {
  const c = await cadastros(db);
  modal({
    titulo: dividir ? `Dividir pedido · ${p.ordem}` : `Facção · ${p.ordem}`,
    corpo: `<form id="fc" class="grade">
      ${dividir ? '<p class="muted" style="margin:0">Cria uma cópia do pedido (marcada como dividida) para outra facção. Ajuste depois a quantidade de cada parte em Editar.</p>' : ''}
      <label class="campo">Facção<select name="f" ${dividir ? 'required' : ''}>${opcoes(ativos(c.faccoes, p.faccao_id), dividir ? '' : p.faccao_id, 'nome', 'id', dividir ? 'Selecione…' : 'Aguardando facção')}</select></label>
    </form>`,
    botoes: [{ texto: 'Cancelar' }, { texto: dividir ? 'Dividir' : 'Salvar', classe: 'pri', acao: async (m) => {
      const f = m.querySelector('#fc'); if (!f.reportValidity()) return false;
      const fac = f.f.value ? Number(f.f.value) : null;
      const { error } = await db.rpc(dividir ? 'dividir_pedido' : 'definir_faccao', { p_pedido: p.id, p_faccao: fac });
      if (error) { toast(msgErro(error), 'erro'); return false; }
      toast(dividir ? 'Pedido dividido.' : 'Facção salva.', 'ok'); depois && depois();
    } }]
  });
}

async function moverManual(p, depois) {
  const c = await cadastros(db);
  modal({
    titulo: `Corrigir setor · ${p.ordem}`,
    corpo: `<form id="fm" class="grade"><p class="muted" style="margin:0">Muda o setor sem gravar apontamento. Use só para corrigir erros.</p>
      <label class="campo">Setor<select name="s" required>${opcoes(ativos(c.setores, p.setor_id), p.setor_id, 'nome')}</select></label></form>`,
    botoes: [{ texto: 'Cancelar' }, { texto: 'Salvar', classe: 'pri', acao: async (m) => {
      const { error } = await db.rpc('mover_sem_apontamento', { p_pedido: p.id, p_proximo_setor: Number(m.querySelector('[name=s]').value) });
      if (error) { toast(msgErro(error), 'erro'); return false; }
      toast('Setor corrigido.', 'ok'); depois && depois();
    } }]
  });
}

// ---------- detalhes ----------
export async function abrirPedido(id, depois) {
  let p;
  try { p = await buscarPedido(id); } catch (e) { return toast(e.message, 'erro'); }
  const [reps, aps] = await Promise.all([
    ler(db.from('reposicoes').select('*').eq('pedido_id', id).order('criado_em', { ascending: false })),
    ler(db.from('apontamentos').select('*, setores(nome), operadores(nome)').eq('pedido_id', id).order('fim', { ascending: false })),
  ]);
  const atualizar = () => { m.fechar(); abrirPedido(id, depois); depois && depois(); };
  const linha = (r, v) => v ? `<div><span class="muted peq">${h(r)}</span><div>${v}</div></div>` : '';
  const espec = CAMPOS_LISTA.map(([k, r]) => linha(r, (p[k] || []).map(x => chip(x)).join(' '))).join('');
  const design = (p.areas || []).includes('design');
  const chk = (v) => v === true ? '✅' : v === false ? '❌' : '—';
  const m = modal({
    titulo: `OP ${numOP(p)} · ${p.ordem}${p.lote ? ' · lote ' + p.lote : ''}`, largo: true,
    corpo: `
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">${chip(p.setor, 'acento')} ${chipSituacao(p)} ${chipPrazo(p)} ${seloReposicao(p)} ${seloLimpeza(p)} ${seloEscudo(p)}
        ${p.dividido ? chip('Dividido (DIV2)', 'info') : ''} ${p.outros_da_ordem ? chip(`+${p.outros_da_ordem} pedido(s) da mesma ordem em aberto`, 'alerta') : ''}</div>
      <div class="grade g3">
        ${linha('Artigo', h(p.artigo || ''))}${linha('Quantidade', num(p.qtd))}${linha('Vendedor', h(p.vendedor || ''))}
        ${linha('Cliente', h(p.cliente || ''))}${linha('Data do pedido', data(p.data_pedido))}${linha('Data de entrega', `<b>${data(p.data_entrega)}</b>`)}
        ${linha('Facção', h(p.faccao || 'Aguardando facção'))}${linha('Movimentado em', dataHora(p.movimentado_em))}
        ${linha('Início no setor', p.inicio_setor ? dataHora(p.inicio_setor) + ' · ' + h(p.operador || '') : '')}
      </div>
      ${p.descricao ? `<div class="card" style="margin-top:12px;white-space:pre-wrap">${h(p.descricao)}</div>` : ''}
      <div class="nota-ordem" style="margin-top:12px">
        <div class="nota-cab"><b>📝 Observação fixa da ordem</b> <span class="muted peq">— opcional, aparece em todos os lotes de <b>${h(p.ordem)}</b>${p.outros_da_ordem ? ` (${p.outros_da_ordem} outro(s) em aberto)` : ''}</span></div>
        <textarea id="nota-ordem" rows="3" placeholder="Ex.: cliente sempre pede escudo no lado esquerdo; conferir lista de nomes com o vendedor…">${h(p.nota_ordem || '')}</textarea>
        <div style="display:flex;justify-content:flex-end;margin-top:6px"><button class="btn peq" data-a="nota">Salvar descrição secundária</button></div>
      </div>
      ${ehEscudoEspecial(p) ? `<div class="escudo-box ${p.escudo_enviado_em ? 'ok' : ''}">
        <div><b>🛡 Escudo especial: ${h(escudosEspeciais(p).join(' + '))}</b><br><span class="peq">${p.escudo_enviado_em
          ? `Enviado por ${h(p.escudo_enviado_por || '')} em ${dataHora(p.escudo_enviado_em)}.`
          : 'Ainda não enviado. O pedido só vai para a CALANDRA depois de marcar o escudo como enviado.'}</span></div>
        <button class="btn peq ${p.escudo_enviado_em ? '' : 'pri'}" data-a="escudo">${p.escudo_enviado_em ? 'Desfazer' : '✔ Marcar escudo como enviado'}</button>
      </div>` : ''}
      <div class="grade g3" style="margin-top:10px">${espec}</div>
      <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
        ${p.arquivo ? '<button class="btn peq" data-a="arquivo">📄 Abrir PDF do pedido</button>' : '<span class="muted peq">Sem PDF anexado.</span>'}
        ${p.foto ? '<button class="btn peq" data-a="foto">🖼️ Abrir foto</button>' : ''}
      </div>
      ${design || p.checklist ? `<h3 style="margin-top:16px">Checklist do grid</h3>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${seloChecklist(p) || chip('Sem checklist')}
          <button class="btn peq" data-a="checklist">☑ Abrir checklist</button></div>` : ''}
      <h3 style="margin-top:16px">Reposições (${reps.length})</h3>
      ${reps.length ? `<div class="tabela-wrap"><table><thead><tr><th>Descrição</th><th>Perda (kg)</th><th>Cód.</th><th>Status</th><th></th></tr></thead><tbody>
        ${reps.map(r => `<tr><td style="white-space:pre-wrap;max-width:420px">${h(r.descricao || '')}</td><td>${r.perda_kg != null ? num(r.perda_kg, 3) : ''}</td><td>${h(r.codigo || '')}</td>
          <td>${r.status === 'REALIZADO' ? chip('Realizado', 'ok') : chip('Aguardando', 'alerta')}</td>
          <td style="white-space:nowrap">${r.status !== 'REALIZADO' ? `<button class="btn peq" data-real="${r.id}">Realizado</button> ` : ''}<button class="btn peq" data-edrep="${r.id}" title="Editar reposição">✏️</button> <button class="btn peq perigo" data-exrep="${r.id}" title="Excluir reposição">🗑</button></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="muted peq">Nenhuma.</div>'}
      <button class="btn peq" data-a="repos" style="margin-top:6px">+ Reposição</button>
      <h3 style="margin-top:16px">Histórico de setores (${aps.length})</h3>
      ${aps.length ? `<div class="tabela-wrap"><table><thead><tr><th>Setor</th><th>Início</th><th>Fim</th><th>Operador</th><th>Qtd</th></tr></thead><tbody>
        ${aps.map(a => `<tr><td>${h(a.setores?.nome || '')}</td><td>${a.so_data ? data(a.inicio) : dataHora(a.inicio)}</td><td>${a.so_data ? data(a.fim) : dataHora(a.fim)}</td>
          <td>${h(a.operadores?.nome || '')}</td><td>${num(a.qtd)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="muted peq">Ainda sem apontamentos.</div>'}`,
    botoes: [
      ...(podeMover(p) && !p.inicio_setor ? [{ texto: '▶ Iniciar', classe: 'pri', fecha: false, acao: () => { m.fechar(); iniciar(p, atualizarFora); } }] : []),
      ...(podeMover(p) && p.inicio_setor ? [{ texto: '✔ Finalizar', classe: 'pri', fecha: false, acao: () => { m.fechar(); finalizar(p, atualizarFora); } }] : []),
      { texto: 'Mais ações…', fecha: false, acao: () => maisAcoes(p, m, atualizar) },
      { texto: 'Fechar' },
    ]
  });
  function atualizarFora() { depois && depois(); }
  m.el.querySelector('[data-a=arquivo]')?.addEventListener('click', () => abrirArquivo(p.arquivo));
  m.el.querySelector('[data-a=foto]')?.addEventListener('click', () => abrirArquivo(p.foto));
  m.el.querySelector('[data-a=repos]').onclick = () => novaReposicao(p, atualizar);
  m.el.querySelector('[data-a=checklist]')?.addEventListener('click', () => abrirChecklist(p, atualizar));
  m.el.querySelector('[data-a=escudo]')?.addEventListener('click', () => marcarEscudo(p, !p.escudo_enviado_em, atualizar));
  m.el.querySelector('[data-a=nota]').onclick = async () => {
    const { error } = await db.rpc('salvar_nota_ordem', { p_ordem: p.ordem, p_texto: m.el.querySelector('#nota-ordem').value });
    if (error) return toast(msgErro(error), 'erro');
    toast('Descrição secundária salva para todos os lotes deste pedido.', 'ok'); depois && depois();
  };
  m.el.querySelectorAll('[data-edrep]').forEach(b => b.onclick = () => novaReposicao(p, atualizar, reps.find(r => r.id === b.dataset.edrep)));
  m.el.querySelectorAll('[data-exrep]').forEach(b => b.onclick = async () => {
    const r = reps.find(x => x.id === b.dataset.exrep);
    if (!await confirmar('Excluir reposição', `Excluir esta reposição?<br><br><i>${h(String(r?.descricao || '').slice(0, 200))}</i>`, 'Excluir', 'perigo')) return;
    const { data: apagadas, error } = await db.from('reposicoes').delete().eq('id', b.dataset.exrep).select('id');
    if (error) return toast(msgErro(error), 'erro');
    if (!apagadas?.length) return toast(r?.status === 'REALIZADO' ? 'Reposição já realizada: só o administrador pode excluir.' : 'Você não tem permissão para excluir esta reposição.', 'erro');
    toast('Reposição excluída.', 'ok'); atualizar();
  });
  m.el.querySelectorAll('[data-real]').forEach(b => b.onclick = async () => {
    const { error } = await db.rpc('realizar_reposicao', { p_id: b.dataset.real });
    if (error) return toast(msgErro(error), 'erro');
    toast('Reposição realizada.', 'ok'); atualizar();
  });
}

function maisAcoes(p, m, atualizar) {
  const acoes = [
    ['op', '🖨️ Imprimir OP', true],
    ['editar', '✏️ Editar pedido', podeEditar() || tem('design')],
    ['checklist', '☑️ Checklist do grid', true],
    ['faccao', '👥 Definir facção', true],
    ['dividir', '➗ Dividir para outra facção (DIV2)', true],
    ['previsao', '📅 Recalcular previsão', podeMover(p) || podeEditar()],
    ['mover', '↪ Corrigir setor (sem apontamento)', podeEditar()],
    ['excluir', '🗑️ Excluir pedido', tem('admin')],
  ].filter(a => a[2]);
  const mm = modal({
    titulo: 'Ações do pedido',
    corpo: `<div class="grade">${acoes.map(([k, t]) => `<button class="btn ${k === 'excluir' ? 'perigo' : ''}" data-k="${k}" style="justify-content:flex-start">${t}</button>`).join('')}</div>`,
  });
  mm.el.querySelectorAll('[data-k]').forEach(b => b.onclick = async () => {
    mm.fechar();
    const k = b.dataset.k;
    if (k === 'op') return imprimirOP(p);
    m.fechar();
    if (k === 'editar') return formPedido(p, atualizar);
    if (k === 'checklist') return abrirChecklist(p, atualizar);
    if (k === 'faccao') return escolherFaccao(p, false, atualizar);
    if (k === 'dividir') return escolherFaccao(p, true, atualizar);
    if (k === 'mover') return moverManual(p, atualizar);
    if (k === 'previsao') {
      const { error } = await db.rpc('recalcular_previsao', { p_pedido: p.id });
      if (error) return toast(msgErro(error), 'erro');
      toast('Previsão recalculada.', 'ok'); return atualizar();
    }
    if (k === 'excluir') {
      if (!await confirmar('Excluir pedido', `Excluir <b>${h(p.ordem)}</b>? Apaga também as reposições e o histórico de setores deste pedido.`, 'Excluir', 'perigo')) return abrirPedido(p.id);
      const { error } = await db.from('pedidos').delete().eq('id', p.id);
      if (error) return toast(msgErro(error), 'erro');
      toast('Pedido excluído.', 'ok'); location.reload();
    }
  });
}

function novaReposicao(p, depois, r = null) {
  modal({
    titulo: `${r ? 'Editar' : 'Nova'} reposição · ${p.ordem}`,
    corpo: `<form id="fr" class="grade">
      <label class="campo">Descrição (peças a refazer)<textarea name="d" required rows="6">${h(r?.descricao || '')}</textarea></label>
      <div class="grade g2"><label class="campo">Perda (kg)<input name="k" type="number" step="0.001" min="0" value="${r?.perda_kg ?? ''}"></label>
      <label class="campo">Código<input name="c" value="${h(r?.codigo ?? '')}"></label></div>
      ${r ? `<label class="campo">Status<select name="st"><option value="AGUARDANDO" ${r.status !== 'REALIZADO' ? 'selected' : ''}>Aguardando</option><option value="REALIZADO" ${r.status === 'REALIZADO' ? 'selected' : ''}>Realizado</option></select></label>` : ''}</form>`,
    botoes: [{ texto: 'Cancelar' }, { texto: 'Salvar', classe: 'pri', acao: async (m) => {
      const f = m.querySelector('#fr'); if (!f.reportValidity()) return false;
      const dados = { descricao: f.d.value.trim(), perda_kg: f.k.value ? Number(f.k.value) : null, codigo: f.c.value.trim() || null };
      if (r) {
        dados.status = f.st.value;
        if (dados.status !== r.status) dados.realizado_em = dados.status === 'REALIZADO' ? new Date().toISOString() : null;
      }
      const { error } = r ? await db.from('reposicoes').update(dados).eq('id', r.id) : await db.from('reposicoes').insert({ pedido_id: p.id, ...dados });
      if (error) { toast(msgErro(error), 'erro'); return false; }
      toast(r ? 'Reposição atualizada.' : 'Reposição registrada.', 'ok'); depois && depois();
    } }]
  });
}

// ---------- formulário (novo / editar) ----------
function campoTags(nome, rotulo, valores, sugestoes) {
  return `<div class="campo tags" data-tags="${nome}">${h(rotulo)}
    <div class="tags-box">${(valores || []).map(v => `<span class="tag">${h(v)}<button type="button" aria-label="Remover">×</button></span>`).join('')}
      <input list="dl-${nome}" placeholder="Escolha ou digite e tecle Enter"></div>
    <datalist id="dl-${nome}">${(sugestoes || []).map(s => `<option value="${h(s)}">`).join('')}</datalist></div>`;
}
function ligarTags(raiz) {
  raiz.querySelectorAll('[data-tags]').forEach(box => {
    const inp = box.querySelector('input');
    const add = () => {
      const v = inp.value.trim().toUpperCase(); inp.value = '';
      if (!v || [...box.querySelectorAll('.tag')].some(t => t.firstChild.textContent === v)) return;
      const s = document.createElement('span'); s.className = 'tag';
      s.innerHTML = `${h(v)}<button type="button" aria-label="Remover">×</button>`;
      inp.before(s);
    };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } });
    inp.addEventListener('change', () => { if (box.querySelector(`datalist option[value="${CSS.escape(inp.value)}"]`)) add(); });
    inp.addEventListener('blur', add);
    box.addEventListener('click', e => { if (e.target.matches('.tag button')) e.target.parentElement.remove(); });
  });
}
function definirTags(raiz, nome, valores) {
  const box = raiz.querySelector(`[data-tags="${nome}"] .tags-box`); if (!box) return;
  box.querySelectorAll('.tag').forEach(t => t.remove());
  const inp = box.querySelector('input');
  (valores || []).forEach(v => { const s = document.createElement('span'); s.className = 'tag'; s.innerHTML = `${h(v)}<button type="button" aria-label="Remover">×</button>`; inp.before(s); });
}
const lerTags = (raiz, nome) => [...raiz.querySelectorAll(`[data-tags="${nome}"] .tag`)].map(t => t.firstChild.textContent);

export async function formPedido(p, depois) {
  const c = await cadastros(db, true);
  const novo = !p;
  const triagem = c.setores.find(s => s.nome === 'TRIAGEM');
  const so_design = !podeEditar(); // perfil design só ajusta especificação/descrição
  modal({
    titulo: novo ? 'Novo pedido' : `Editar · ${p.ordem}`, largo: true,
    corpo: `<form id="fp" class="grade">
      ${novo ? '<div id="aviso-lote" class="aviso-lote" hidden></div>' : ''}
      <div class="grade g3">
        <label class="campo">Ordem (nome do pedido)<input name="ordem" required value="${h(p?.ordem || '')}" ${so_design ? 'disabled' : ''} ${novo ? 'list="dl-ordens" autocomplete="off" placeholder="Digite ou escolha uma ordem…"' : ''}>
          ${novo ? '<datalist id="dl-ordens"></datalist>' : ''}</label>
        <label class="campo">Lote do cliente<input name="lote" value="${h(p?.lote || '')}" ${so_design ? 'disabled' : ''}></label>
        <label class="campo">Artigo<input name="artigo" list="dl-artigo" value="${h(p?.artigo || '')}" ${so_design ? 'disabled' : ''}>
          <datalist id="dl-artigo">${(c.listas.artigo || []).map(s => `<option value="${h(s)}">`).join('')}</datalist></label>
        <label class="campo">Vendedor<select name="vendedor_id" ${so_design ? 'disabled' : ''}>${opcoes(ativos(c.vendedores, p?.vendedor_id), p?.vendedor_id, 'nome')}</select></label>
        <label class="campo">Cliente (contato)<input name="cliente" value="${h(p?.cliente || '')}" ${so_design ? 'disabled' : ''}></label>
        <label class="campo">Quantidade<input name="qtd" type="number" min="0" step="1" required value="${h(p?.qtd ?? '')}" ${so_design ? 'disabled' : ''}></label>
        <label class="campo">Data do pedido<input name="data_pedido" type="date" required value="${h(p?.data_pedido || hojeISO())}" ${so_design ? 'disabled' : ''}></label>
        <label class="campo">Data de entrega<input name="data_entrega" type="date" required value="${h(p?.data_entrega || '')}" ${so_design ? 'disabled' : ''}></label>

      </div>
      <div class="grade g3">${CAMPOS_LISTA.map(([k, r]) => campoTags(k, r, p?.[k], c.listas[k])).join('')}</div>
      <label class="campo">Descrição<textarea name="descricao" rows="4">${h(p?.descricao || '')}</textarea></label>
      ${novo ? '<p class="muted peq" style="margin:0">O pedido entra na <b>TRIAGEM</b>.</p>' : ''}
      <div class="grade g2">
        <label class="campo">PDF do pedido ${p?.arquivo ? `<span class="muted peq">(atual: ${h(p.arquivo.split('/').pop())})</span>` : ''}<input name="arquivo" type="file" accept="application/pdf,image/*"></label>
        <label class="campo">Foto ${p?.foto ? `<span class="muted peq">(atual: ${h(p.foto.split('/').pop())})</span>` : ''}<input name="foto" type="file" accept="image/*"></label>
      </div>
    </form>`,
    aoAbrir: (m) => {
      ligarTags(m);
      if (!novo) return;
      // ordem que já existe: próximo lote automático e tudo copiado do último lote (a pessoa só altera o que mudou)
      const f = m.querySelector('#fp'); const aviso = m.querySelector('#aviso-lote');
      db.rpc('ordens_cadastradas').then(({ data }) => {
        m.querySelector('#dl-ordens').innerHTML = (data || []).map(o => `<option value="${h(o.ordem)}">${o.pedidos} pedido(s)</option>`).join('');
      });
      let ultima = '', loteAuto = '';
      let auto = {}; // o que foi copiado automaticamente (se a pessoa não mexeu, some ao trocar de ordem)
      const limparCopiado = () => {
        ['artigo', 'vendedor_id', 'cliente', 'descricao'].forEach(c => { if (c in auto && f[c].value === auto[c]) f[c].value = ''; });
        CAMPOS_LISTA.forEach(([c]) => { if (c in auto && lerTags(m, c).join('|') === auto[c]) definirTags(m, c, []); });
        auto = {};
      };
      const preencher = async () => {
        const k = chaveOrdem(f.ordem.value); if (!k || k === ultima) return; ultima = k;
        const { data: d, error } = await db.rpc('ultimo_lote', { p_ordem: f.ordem.value });
        if (error || !d) return;
        limparCopiado();
        if (!f.lote.value.trim() || f.lote.value === loteAuto) { f.lote.value = d.proximo_lote; loteAuto = d.proximo_lote; }
        if (!d.existe) { aviso.hidden = false; aviso.innerHTML = `🆕 Ordem nova — começa no <b>lote ${h(d.proximo_lote)}</b>.`; return; }
        const u = d.ultimo;
        const copiar = (c, v) => { if (v && !f[c].value.trim()) { f[c].value = v; auto[c] = f[c].value; } };
        copiar('artigo', u.artigo); copiar('vendedor_id', u.vendedor_id ? String(u.vendedor_id) : ''); copiar('cliente', u.cliente); copiar('descricao', u.descricao);
        CAMPOS_LISTA.forEach(([c]) => { if ((u[c] || []).length && !lerTags(m, c).length) { definirTags(m, c, u[c]); auto[c] = lerTags(m, c).join('|'); } });
        aviso.hidden = false;
        aviso.innerHTML = `📋 <b>${h(u.ordem)}</b> já tem ${d.total} pedido(s). Lote sugerido: <b>${h(d.proximo_lote)}</b>.
          Artigo, vendedor, cliente, especificação e descrição foram <b>copiados do lote ${h(u.lote || '—')}</b> (OP ${String(u.numero).padStart(5, '0')}) — confira e altere só o que mudou.`;
      };
      f.ordem.addEventListener('change', preencher);
      f.ordem.addEventListener('blur', preencher);
    },
    botoes: [{ texto: 'Cancelar' }, { texto: novo ? 'Cadastrar pedido' : 'Salvar', classe: 'pri', acao: async (m) => {
      const f = m.querySelector('#fp'); if (!f.reportValidity()) return false;
      m.querySelectorAll('[data-tags] input').forEach(i => i.dispatchEvent(new Event('blur')));
      const v = {};
      CAMPOS_LISTA.forEach(([k]) => { v[k] = lerTags(m, k); });
      v.descricao = f.descricao.value.trim() || null;
      if (!so_design) Object.assign(v, {
        ordem: f.ordem.value.trim().toUpperCase(), lote: f.lote.value.trim() || null, artigo: f.artigo.value.trim().toUpperCase() || null,
        vendedor_id: f.vendedor_id.value ? Number(f.vendedor_id.value) : null, cliente: f.cliente.value.trim() || null,
        qtd: Number(f.qtd.value), data_pedido: f.data_pedido.value, data_entrega: f.data_entrega.value,
      });
      if (v.data_entrega && v.data_pedido && v.data_entrega < v.data_pedido) { toast('A entrega não pode ser antes do pedido.', 'erro'); return false; }
      try {
        const pasta = `pedidos/${p?.id || crypto.randomUUID()}`;
        if (f.arquivo.files[0]) v.arquivo = await enviarArquivo(f.arquivo.files[0], pasta);
        if (f.foto.files[0]) v.foto = await enviarArquivo(f.foto.files[0], pasta);
      } catch (e) { toast('Erro ao enviar arquivo: ' + msgErro(e), 'erro'); return false; }
      let res;
      if (novo) {
        v.setor_id = triagem.id;
        res = await db.from('pedidos').insert(v).select('id').single();
      } else {
        res = await db.from('pedidos').update(v).eq('id', p.id).select('id').single();
      }
      if (res.error) { toast(msgErro(res.error), 'erro'); return false; }
      limparCache();
      toast(novo ? 'Pedido cadastrado.' : 'Pedido salvo.', 'ok');
      depois && depois(res.data.id);
    } }]
  });
}

// ---------- OP para impressão (antiga aba SELEÇÃO OP) ----------
// imprimirOPs(lista): uma ou várias OPs; o usuário escolhe 1 ou 2 por folha A4.
const FLUXO_OP = ['DESIGN', 'CALANDRA', 'CORTE', 'COSTURA', 'REVISÃO', 'EXPEDIÇÃO'];
export const numOP = (p) => String(p.numero ?? '').padStart(5, '0');
const linkOP = (p) => `${location.origin}/#/p/${p.numero}`;

// OP pequena: 1/4 de folha A4 (105 × 148 mm), com QR Code que abre o pedido no app
export function htmlOPMini(p) {
  const espec = [['Linha', p.linha], ['Gola', p.gola], ['Tecido', p.tecidos], ['Escudo', p.escudos], ['Manga', p.manga], ['Costura', p.costura], ['Meião', p.cor_meiao]]
    .filter(([, v]) => (v || []).length).slice(0, 6)
    .map(([r, v]) => `<div><small>${r}</small><b>${h(v.join(' · '))}</b></div>`).join('');
  return `<section class="opm">
    <header class="opm-cab"><img src="img/logo.png" alt="Stopball"><div class="opm-num"><small>OP</small><b>${numOP(p)}</b></div></header>
    <div class="opm-titulo"><h1>${h(p.ordem)}</h1><div>${h(p.artigo || '')}${p.lote ? ` · LOTE ${h(p.lote)}` : ''}${p.dividido ? ' · DIV2' : ''}</div></div>
    <div class="opm-meio">
      <div class="opm-qr">${qrSvg(linkOP(p), 3)}<span>${numOP(p)}</span></div>
      <div class="opm-dados">
        <div class="opm-qtd"><small>QTD</small><b>${num(p.qtd)}</b></div>
        <div class="opm-ent"><small>ENTREGA</small><b>${data(p.data_entrega)}</b></div>
        <div class="opm-l"><small>Vendedor</small><b>${h(p.vendedor || '—')}</b></div>
        <div class="opm-l"><small>Facção</small><b>${h(p.faccao || 'A definir')}</b></div>
      </div>
    </div>
    ${espec ? `<div class="opm-espec">${espec}</div>` : ''}
    ${p.descricao || p.nota_ordem ? `<div class="opm-desc">${h([p.descricao, p.nota_ordem && '📝 ' + p.nota_ordem].filter(Boolean).join('\n\n'))}</div>` : ''}
    ${escudosEspeciais(p).length ? `<div class="opm-escudo">🛡 ESCUDO ${h(escudosEspeciais(p).join(' + '))}</div>` : ''}
    <footer class="opm-rod"><span>${h(p.cliente || '')}</span><span>${dataHora(new Date())}</span></footer>
  </section>`;
}

export function htmlOP(p, compacta) {
  const espec = CAMPOS_LISTA.filter(([k]) => (p[k] || []).length)
    .map(([k, r]) => `<div class="op-esp"><small>${h(r)}</small><b>${h(p[k].join(' · '))}</b></div>`).join('');
  const codigo = `OP ${numOP(p)}`;
  return `<section class="op ${compacta ? 'compacta' : ''}">
    <header class="op-cab">
      <img src="img/logo.png" alt="Stopball" class="op-logo">
      <div class="op-cab-dir"><span class="op-tag">ORDEM DE PRODUÇÃO</span><span class="op-cod">${codigo}</span></div>
    </header>
    <div class="op-titulo-linha"><div class="op-titulo">
      <h1>${h(p.ordem)}</h1>
      <div class="op-sub">${h(p.artigo || '')}${p.lote ? ` · LOTE ${h(p.lote)}` : ''}${p.dividido ? ' · <b>PEDIDO DIVIDIDO (DIV2)</b>' : ''}</div>
    </div><div class="op-qr">${qrSvg(linkOP(p), 3)}</div></div>
    <div class="op-tiles">
      <div class="op-tile destaque"><small>Quantidade</small><b>${num(p.qtd)}</b><span>peças</span></div>
      <div class="op-tile entrega"><small>Entrega</small><b>${data(p.data_entrega)}</b><span>pedido em ${data(p.data_pedido)}</span></div>
      <div class="op-tile"><small>Vendedor</small><b class="m">${h(p.vendedor || '—')}</b></div>
      <div class="op-tile"><small>Cliente</small><b class="m">${h(p.cliente || '—')}</b></div>
      <div class="op-tile"><small>Facção</small><b class="m">${h(p.faccao || 'A definir')}</b></div>
    </div>
    ${espec ? `<div class="op-secao">Especificação</div><div class="op-espec">${espec}</div>` : ''}
    ${p.descricao ? `<div class="op-secao">Descrição</div><div class="op-desc">${h(p.descricao)}</div>` : ''}
    ${p.nota_ordem ? `<div class="op-secao">Observação do pedido</div><div class="op-desc">${h(p.nota_ordem)}</div>` : ''}
    ${compacta ? '' : `<div class="op-secao">Acompanhamento</div>
    <div class="op-fluxo">${FLUXO_OP.map(f => `<div class="op-etapa"><small>${f}</small><span>Data ____/____</span><span>Visto ________</span></div>`).join('')}</div>
    <div class="op-secao">Observações da produção</div><div class="op-obs"></div>`}
    <footer class="op-rod"><span>Setor atual: <b>${h(p.setor || '')}</b></span><span>Impresso em ${dataHora(new Date())} · stopball.gutgestao.com.br</span></footer>
  </section>`;
}

export async function imprimirOPs(itens) {
  let lista = [].concat(itens);
  if (!lista.length) return toast('Selecione ao menos um pedido.', 'erro');
  // garante os dados completos (a lista de pedidos traz só algumas colunas)
  if (lista.some(p => !('linha' in p))) {
    const ids = lista.map(p => p.id);
    const completos = await ler(db.from('v_pedidos').select('*').in('id', ids));
    lista = ids.map(id => completos.find(p => p.id === id)).filter(Boolean);
  }
  modal({
    titulo: lista.length > 1 ? `Imprimir ${lista.length} OPs` : `Imprimir OP · ${lista[0].ordem}`,
    corpo: `<form id="fop" class="grade">
      <label class="op-opcao"><input type="radio" name="lay" value="4" checked> <span><b>OP pequena com QR Code</b> (4 por folha A4)<br><span class="muted peq">1/4 de folha, com o número da OP e o QR Code que abre o pedido no app. Linha tracejada para recortar.</span></span></label>
      <label class="op-opcao"><input type="radio" name="lay" value="2"> <span><b>Meia folha</b> (2 por folha A4)<br><span class="muted peq">Mais completa, sem a régua de acompanhamento.</span></span></label>
      <label class="op-opcao"><input type="radio" name="lay" value="1"> <span><b>Folha inteira</b><br><span class="muted peq">Completa, com a régua de acompanhamento por setor e campo de observações.</span></span></label>
      <p class="muted peq" style="margin:0">Dica: na janela de impressão, escolha "Salvar como PDF" para gerar o arquivo.</p>
    </form>`,
    botoes: [{ texto: 'Cancelar' }, { texto: '🖨 Imprimir', classe: 'pri', acao: (m) => {
      const lay = Number(m.querySelector('[name=lay]:checked').value);
      const ops = lista.map(p => lay === 4 ? htmlOPMini(p) : htmlOP(p, lay === 2));
      const classe = { 1: '', 2: 'duas', 4: 'quatro' }[lay];
      const paginas = [];
      for (let i = 0; i < ops.length; i += lay) paginas.push(`<div class="op-pagina ${classe}">${ops.slice(i, i + lay).join('')}</div>`);
      const nome = lista.length > 1 ? nomeArquivo(['OPs Stopball', `${lista.length} pedidos`, hojeISO()]) : nomeArquivo(['OP', numOP(lista[0]), lista[0].ordem]);
      imprimirHtml(paginas.join(''), nome);
    } }]
  });
}
export const imprimirOP = (p) => imprimirOPs([p]);
