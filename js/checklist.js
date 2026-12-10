// Checklist de Montagem do Grid (etapa DESIGN-GRID).
// Abre numa janela por cima da tela, salva rascunho e conclui ("Concluir e liberar").
// Cada item aceita prints (anexar arquivo ou colar com Ctrl+V). O escudo aceita mais de um tipo.
// O pedido só sai do DESIGN-GRID com o checklist concluído (trava no banco: stopball.finalizar_setor).
import { db, ctx, tem } from './estado.js';
import { BUCKET } from './config.js';
import { h, modal, toast, msgErro, dataHora, num } from './util.js';

export const VERSAO_CHECKLIST = 3;

const S1 = [
  ['pedido_acabamento', 'Pedido e acabamento conferidos', 'Observações, modelagem, tipo de escudo, mangas, baby look/infantil, punho ou bainha e gola correta.'],
  ['gola', 'Tipo e cor da gola conferidos', 'Remover do grid se usar ribana pronta.'],
  ['arte_layout', 'Arte montada no grid conforme layout', 'Patrocínios vetorizados ou originais.'],
  ['variaveis', 'Variáveis do SISBolt configuradas', 'NO, NU, AP, TS — e mão livre, se necessário.'],
  ['fonte', 'Fonte correta definida', 'Confirmar se é fonte instalada ou vetorial.'],
];
export const ESCUDOS = {
  sub: ['🎨', 'Sublimado', 'Escudo sublimado', 'Marcação de "X" removida e tamanho padrão adicionado.'],
  dtf: ['🖨️', 'DTF', 'Escudo DTF', 'Escudo vazado na arte (contorno interno branco, sem contorno de linha) e enviado para impressão.'],
  p3e: ['🧩', 'Patch 3D emborrachado', 'Escudo Patch 3D emborrachado', 'Marcação "•" mantida na arte, DTF enviado para impressão e corte cego da lona enviado para o laser.'],
  p3s: ['✨', 'Patch 3D sublimado', 'Escudo Patch 3D sublimado', 'Escudo impresso com marcação de corte a laser, enviado para bordado e marcação "•" mantida na arte.'],
  e4d: ['💎', 'Escudo 4D', 'Escudo 4D', 'Conferência do escudo 4D.'],
  bor: ['🧵', 'Bordado', 'Escudo bordado', 'Sem marcação de posição, escudo enviado para bordado.'],
};
const S3 = [
  ['fonte_cores_pos', 'Fonte e cores ajustadas após SISBolt', 'Fonte correta definida (se vetorial) e cores revisadas.'],
  ['conferencia_pos', 'Conferência pós-SISBolt', 'Nomes, acentos/caracteres especiais e tamanho ≤ 30 cm no GG em diante.'],
];
const S4 = [
  ['teste_cor', 'Foi necessário fazer teste de cor / impressão?', ''],
  ['parar_saida', 'Foi necessário parar a saída para resolver inconsistência?', 'Pedido, lista, layout ou alinhamento com o vendedor.'],
  ['molde', 'Foi necessário aguardar novo molde ou ajustar o molde existente?', ''],
];

// tipos de escudo sugeridos a partir do pedido (pode haver mais de um)
function escudosDoPedido(p) {
  const tipos = new Set();
  for (const e of (p.escudos || []).map(x => x.toUpperCase())) {
    if (/PATCH 3D EMBORRACHADO/.test(e)) tipos.add('p3e');
    else if (/PATCH 3D SUBLIMADO/.test(e)) tipos.add('p3s');
    else if (/4D/.test(e)) tipos.add('e4d');
    else if (/BORDADO/.test(e)) tipos.add('bor');
    else if (/DTF/.test(e)) tipos.add('dtf');
    else if (/SUBLIMADO/.test(e)) tipos.add('sub');
  }
  return [...tipos];
}
// checklist salvo na versão anterior (um escudo só) → formato novo
function normalizar(itens) {
  const r = { ...itens };
  if (!Array.isArray(r.escudo_tipos)) {
    r.escudo_tipos = r.escudo_tipo ? [r.escudo_tipo] : [];
    if (r.escudo_tipo && r.escudo_ok === true) r['escudo_ok_' + r.escudo_tipo] = true;
  }
  delete r.escudo_tipo; delete r.escudo_ok;
  return r;
}

// itens de marcar exigem print (prova do processo); as validações Sim/Não não exigem
export const exigePrint = (k) => S1.some(([x]) => x === k) || S3.some(([x]) => x === k) || k.startsWith('escudo_ok_');
// quantos itens estão concluídos (o escudo conta um item por tipo marcado). Item de marcar só vale com print.
function contar(r, fotos = {}) {
  const feito = (k) => r[k] === true && (fotos[k] || []).length > 0;
  const tipos = r.escudo_tipos || [];
  const s1 = S1.filter(([k]) => feito(k)).length;
  const s2 = tipos.filter(t => feito('escudo_ok_' + t)).length;
  const s3 = S3.filter(([k]) => feito(k)).length;
  const s4 = S4.filter(([k]) => r[k] === 'SIM' || r[k] === 'NÃO').length;
  const tot = { s1: S1.length, s2: Math.max(1, tipos.length), s3: S3.length, s4: S4.length };
  return { s1, s2, s3, s4, total: s1 + s2 + s3 + s4, max: tot.s1 + tot.s2 + tot.s3 + tot.s4, tot };
}

export const checklistOk = (p) => !!p.checklist_concluido_em;
export const ehGrid = (p) => p.setor === 'DESIGN-GRID';

// selo para os cartões e a janela do pedido
export function seloChecklist(p) {
  if (!ehGrid(p) && !p.checklist_concluido_em) return '';
  if (checklistOk(p)) return `<span class="chip ok" title="Concluído por ${h(p.checklist_concluido_por || '')} em ${h(dataHora(p.checklist_concluido_em))}">☑ Checklist ok</span>`;
  const c = contar(normalizar(p.checklist?.itens || {}), p.checklist?.fotos || {});
  return `<span class="chip alerta">☐ Checklist ${c.total ? `${c.total}/${c.max}` : 'pendente'}</span>`;
}

export function abrirChecklist(p, depois) {
  const pode = tem('design') || tem('pedidos');
  const r = normalizar(p.checklist?.itens || {});
  if (!r.escudo_tipos.length) r.escudo_tipos = escudosDoPedido(p);
  const obs = { ...(p.checklist?.obs_itens || {}) };
  const fotos = JSON.parse(JSON.stringify(p.checklist?.fotos || {})); // { item: [caminhos no Storage] }
  const urls = {}; // caminho → link temporário para mostrar a miniatura
  const designer = p.checklist?.designer || p.operador || ctx.nome || '';
  let ativo = null; // item que recebe o Ctrl+V
  let alterado = false;

  const anexos = (k) => `<div class="ckg-fotos" data-fotos="${k}">${(fotos[k] || []).map((c, i) =>
      `<span class="ckg-thumb" data-i="${i}" title="Abrir">${urls[c] ? `<img src="${urls[c]}" alt="">` : '🖼️'}${pode ? '<button type="button" class="x" title="Remover">×</button>' : ''}</span>`).join('')}
    ${pode ? `<button type="button" class="ckg-anexar ${exigePrint(k) && !fotos[k]?.length ? 'obrig' : ''}" title="Anexar print (ou clique no item e cole com Ctrl+V)">📎 ${fotos[k]?.length ? '+' : exigePrint(k) ? 'Anexar print *' : 'Anexar print'}</button>` : ''}</div>`;
  const ck = (k, t, d) => `<div class="ckg-item ${r[k] === true && (fotos[k] || []).length ? 'done' : ''}" data-k="${k}" data-item="${k}">
      <button type="button" class="ckg-chk" ${pode ? '' : 'disabled'} aria-label="Marcar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></button>
      <div class="ckg-txt"><b>${h(t)}</b>${d ? `<span>${h(d)}</span>` : ''}</div>${anexos(k)}</div>`;
  const sn = (k, t, d) => `<div class="ckg-item ckg-yn-item" data-yn="${k}" data-item="${k}">
      <div class="ckg-txt"><b>${h(t)}</b>${d ? `<span>${h(d)}</span>` : ''}
        <textarea class="ckg-obs" data-obs="${k}" placeholder="Descreva o que precisou ser resolvido…" ${r[k] === 'SIM' ? '' : 'hidden'} ${pode ? '' : 'disabled'}>${h(obs[k] || '')}</textarea>
        ${r[k] === 'SIM' || fotos[k]?.length ? anexos(k) : ''}</div>
      <div class="ckg-yn"><button type="button" class="s ${r[k] === 'SIM' ? 'on' : ''}" ${pode ? '' : 'disabled'}>Sim</button><button type="button" class="n ${r[k] === 'NÃO' ? 'on' : ''}" ${pode ? '' : 'disabled'}>Não</button></div></div>`;
  const secao = (n, titulo, chave, corpo) => `<section class="ckg-sec"><h2><span class="ckg-num">${n}</span>${titulo}<span class="ckg-count" data-count="${chave}"></span></h2>${corpo}</section>`;

  const m = modal({
    titulo: 'Checklist de Montagem do Grid', largo: true,
    corpo: `<div class="ckg">
      <div class="ckg-cab"><div><small>Etapa: Design Grid</small><p>Confira todos os itens antes de liberar o pedido para a próxima etapa.</p></div>
        ${checklistOk(p) ? `<span class="chip ok">Concluído por ${h(p.checklist_concluido_por || '')} · ${h(dataHora(p.checklist_concluido_em))}</span>` : ''}</div>
      <div class="ckg-info">
        <div><small>Pedido</small><b>${h(p.ordem)}${p.lote ? ' · ' + h(p.lote) : ''}</b></div>
        <div><small>Cliente</small><b>${h(p.cliente || '—')}</b></div>
        <div><small>Modelo</small><b>${h(p.artigo || '—')} · ${num(p.qtd)} un.</b></div>
        <div><small>Designer</small><b>${h(designer || '—')}</b></div>
      </div>
      <div class="ckg-prog"><div class="ckg-bar"><i id="ckg-bar"></i></div><span id="ckg-ptxt"></span></div>
      ${pode ? '<div class="ckg-dica">📎 <b>Cada item de marcar precisa de um print</b> do processo feito — ao anexar, o item é marcado. Clique no item e cole com <b>Ctrl+V</b>, ou use o botão <b>Anexar print</b>. Nas validações Sim/Não o print é opcional.</div>' : ''}
      ${secao(1, 'Montagem do Grid', 's1', S1.map(([k, t, d]) => ck(k, t, d)).join(''))}
      ${secao(2, 'Tipo de Escudo', 's2', `
        <div class="ckg-escudos">${Object.entries(ESCUDOS).map(([k, [ic, nome]]) =>
          `<button type="button" class="ckg-esc ${r.escudo_tipos.includes(k) ? 'sel' : ''}" data-e="${k}" ${pode ? '' : 'disabled'}><span class="ic">${ic}</span>${h(nome)}</button>`).join('')}</div>
        <div class="ckg-hint">Marque o tipo de escudo do pedido — <b>pode marcar mais de um</b> quando a camisa tiver escudos diferentes${(p.escudos || []).length ? ` (no pedido: <b>${h(p.escudos.join(', '))}</b>)` : ''}. Aparecem só as conferências dos tipos marcados.</div>
        <div id="ckg-esc-item"></div>`)}
      ${secao(3, 'Ajustes Finais', 's3', S3.map(([k, t, d]) => ck(k, t, d)).join(''))}
      ${secao(4, 'Validações Finais', 's4', S4.map(([k, t, d]) => sn(k, t, d)).join(''))}
      <input type="file" id="ckg-arq" accept="image/*" multiple hidden>
      <div class="ckg-rod"><span class="ckg-note" id="ckg-note"></span>
        ${pode ? `<button type="button" class="btn" id="ckg-rasc">Salvar rascunho</button>
        <button type="button" class="btn ckg-concluir" id="ckg-ok">Concluir e liberar</button>` : '<span class="muted peq">Só o design preenche o checklist.</span>'}</div>
    </div>`,
  });
  const el = m.el;

  function desenharEscudo() {
    const box = el.querySelector('#ckg-esc-item');
    box.innerHTML = r.escudo_tipos.length
      ? r.escudo_tipos.map(t => ck('escudo_ok_' + t, ESCUDOS[t][2], ESCUDOS[t][3])).join('')
      : '<div class="ckg-hint" style="padding-bottom:14px">Nenhum tipo selecionado.</div>';
  }
  function redesenharFotos(k) {
    const box = el.querySelector(`[data-fotos="${k}"]`);
    if (box) box.outerHTML = anexos(k);
    else { // Sim/Não: o bloco de anexos só existe depois do "Sim"
      const it = el.querySelector(`[data-yn="${k}"] .ckg-txt`); if (it) it.insertAdjacentHTML('beforeend', anexos(k));
    }
  }
  async function carregarMiniaturas() {
    const faltam = Object.values(fotos).flat().filter(c => !urls[c]);
    if (!faltam.length) return;
    const { data } = await db.storage.from(BUCKET).createSignedUrls(faltam, 3600);
    (data || []).forEach(d => { if (d.signedUrl) urls[d.path] = d.signedUrl; });
    Object.keys(fotos).forEach(redesenharFotos);
  }
  function atualizar() {
    const c = contar(r, fotos);
    el.querySelector('#ckg-bar').style.width = `${c.total / c.max * 100}%`;
    el.querySelector('#ckg-ptxt').textContent = `${c.total} de ${c.max} itens concluídos`;
    el.querySelectorAll('[data-count]').forEach(x => { x.textContent = `${c[x.dataset.count]}/${c.tot[x.dataset.count]}`; });
    const falta = c.max - c.total;
    const ok = el.querySelector('#ckg-ok'); if (ok) ok.disabled = falta > 0 || !r.escudo_tipos.length;
    el.querySelector('#ckg-note').textContent = !r.escudo_tipos.length ? 'Marque o tipo de escudo.'
      : falta ? `Faltam ${falta} item(ns) para liberar o pedido.${alterado ? ' · Alterações não salvas.' : ''}`
      : `Tudo conferido. Pronto para liberar.${alterado ? ' · Alterações não salvas.' : ''}`;
  }
  function marcarAtivo(k) {
    ativo = k;
    el.querySelectorAll('.ckg-item.ativo').forEach(x => x.classList.remove('ativo'));
    el.querySelector(`[data-item="${CSS.escape(k)}"]`)?.classList.add('ativo');
  }
  desenharEscudo(); atualizar(); carregarMiniaturas();

  // envio dos prints para o Storage (privado) — guardados no checklist ao salvar
  async function enviar(k, arquivos) {
    const imgs = [...arquivos].filter(f => f.type.startsWith('image/'));
    if (!imgs.length) return toast('Escolha uma imagem (print).', 'erro');
    toast(`Enviando ${imgs.length} print(s)…`);
    for (const f of imgs) {
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      const caminho = `checklist/${p.id}/${k}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;
      const { error } = await db.storage.from(BUCKET).upload(caminho, f, { upsert: false, contentType: f.type });
      if (error) { toast('Erro ao enviar o print: ' + msgErro(error), 'erro'); continue; }
      (fotos[k] ||= []).push(caminho);
      urls[caminho] = URL.createObjectURL(f);
    }
    if (exigePrint(k) && fotos[k]?.length) { r[k] = true; el.querySelector(`[data-item="${CSS.escape(k)}"]`)?.classList.add('done'); }
    alterado = true; redesenharFotos(k); atualizar();
    toast('Print anexado. Lembre de salvar o checklist.', 'ok');
  }

  if (pode) {
    const arq = el.querySelector('#ckg-arq');
    arq.onchange = () => { if (ativo && arq.files.length) enviar(ativo, arq.files); arq.value = ''; };
    el.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      if (!ativo) return toast('Clique primeiro no item que vai receber o print.', 'erro');
      enviar(ativo, files);
    });
    // colar funciona com a janela aberta mesmo sem foco num campo
    const colarGlobal = (e) => { if (!document.body.contains(el)) return document.removeEventListener('paste', colarGlobal);
      if (!el.contains(e.target)) el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: e.clipboardData })); };
    document.addEventListener('paste', colarGlobal);
  }

  el.querySelector('.ckg').addEventListener('click', (e) => {
    const thumb = e.target.closest('.ckg-thumb');
    if (thumb) {
      const k = thumb.closest('[data-fotos]').dataset.fotos; const i = Number(thumb.dataset.i);
      if (e.target.closest('.x')) {
        fotos[k].splice(i, 1);
        if (!fotos[k].length) { delete fotos[k]; if (exigePrint(k)) { r[k] = false; thumb.closest('.ckg-item')?.classList.remove('done'); } }
        alterado = true; redesenharFotos(k); return atualizar();
      }
      const c = fotos[k][i]; if (urls[c]) window.open(urls[c], '_blank'); return;
    }
    const item = e.target.closest('[data-item]');
    if (item && pode) marcarAtivo(item.dataset.item);
    if (!pode) return;
    if (e.target.closest('.ckg-anexar')) { el.querySelector('#ckg-arq').click(); return; }
    const chk = e.target.closest('.ckg-chk');
    if (chk) {
      const it = chk.closest('.ckg-item'); const k = it.dataset.k;
      const marcado = r[k] === true && (fotos[k] || []).length > 0;
      if (!marcado && exigePrint(k) && !(fotos[k] || []).length) {
        marcarAtivo(k); toast('Anexe o print deste item — ao anexar, ele é marcado.', 'erro');
        el.querySelector('#ckg-arq').click(); return;
      }
      r[k] = !marcado; it.classList.toggle('done', r[k]); alterado = true; return atualizar();
    }
    const esc = e.target.closest('.ckg-esc');
    if (esc) {
      const t = esc.dataset.e;
      if (r.escudo_tipos.includes(t)) { r.escudo_tipos = r.escudo_tipos.filter(x => x !== t); delete r['escudo_ok_' + t]; }
      else r.escudo_tipos = [...r.escudo_tipos, t];
      esc.classList.toggle('sel', r.escudo_tipos.includes(t));
      alterado = true; desenharEscudo(); return atualizar();
    }
    const yn = e.target.closest('.ckg-yn button');
    if (yn) {
      const it = yn.closest('[data-yn]'); const k = it.dataset.yn;
      r[k] = yn.classList.contains('s') ? 'SIM' : 'NÃO';
      it.querySelectorAll('.ckg-yn button').forEach(b => b.classList.toggle('on', b === yn));
      const ta = it.querySelector('.ckg-obs'); ta.hidden = r[k] !== 'SIM'; if (!ta.hidden) ta.focus();
      if (r[k] === 'SIM' && !it.querySelector('[data-fotos]')) redesenharFotos(k);
      alterado = true; return atualizar();
    }
  });

  async function salvar(concluir) {
    el.querySelectorAll('[data-obs]').forEach(t => { const v = t.value.trim(); if (v) obs[t.dataset.obs] = v; else delete obs[t.dataset.obs]; });
    if (concluir) {
      const semDesc = S4.filter(([k]) => r[k] === 'SIM' && !obs[k]);
      if (semDesc.length) { toast('Descreva o que aconteceu nas validações marcadas como "Sim".', 'erro'); el.querySelector(`[data-obs="${semDesc[0][0]}"]`).focus(); return; }
    }
    const btns = el.querySelectorAll('#ckg-rasc,#ckg-ok'); btns.forEach(b => b.disabled = true);
    const { data, error } = await db.rpc('salvar_checklist', { p_pedido: p.id,
      p_checklist: { versao: VERSAO_CHECKLIST, itens: r, obs_itens: obs, fotos, designer: designer || null }, p_concluir: concluir });
    btns.forEach(b => b.disabled = false); atualizar();
    if (error) return toast(msgErro(error), 'erro');
    Object.assign(p, data);
    alterado = false;
    toast(concluir ? 'Checklist concluído. O pedido já pode sair do DESIGN-GRID.' : 'Rascunho salvo.', 'ok');
    m.fechar();
    depois && depois(p);
  }
  el.querySelector('#ckg-rasc')?.addEventListener('click', () => salvar(false));
  el.querySelector('#ckg-ok')?.addEventListener('click', () => salvar(true));
  return m;
}
