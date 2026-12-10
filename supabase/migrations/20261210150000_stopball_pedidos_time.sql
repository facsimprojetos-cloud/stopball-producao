-- Pedidos do time (10/12): escudo especial + "escudo enviado" antes da CALANDRA, nota por ordem, TRIAGEM sem prazo.
create or replace function stopball.escudo_especial(e text[]) returns boolean
language sql immutable set search_path = '' as $$
  select exists (select 1 from unnest(coalesce(e, '{}')) x where upper(trim(x)) <> 'SUBLIMADO' and trim(x) <> '');
$$;
alter table stopball.pedidos
  add column if not exists escudo_enviado_em timestamptz,
  add column if not exists escudo_enviado_por text;
comment on column stopball.pedidos.escudo_enviado_em is 'Quando o escudo especial (DTF, patch, bordado, 4D…) foi marcado como enviado. Exigido para ir à CALANDRA.';

create or replace function stopball.marcar_escudo_enviado(p_pedido uuid, p_enviado boolean default true)
returns stopball.pedidos language plpgsql security definer set search_path = '' as $$
declare r stopball.pedidos; v_nome text;
begin
  if not stopball.eh_usuario() then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  select coalesce(nullif(u.nome, ''), u.email) into v_nome from stopball.usuarios u
   where u.id = auth.uid() or lower(u.email) = lower(auth.jwt()->>'email') limit 1;
  update stopball.pedidos set escudo_enviado_em = case when p_enviado then now() end,
                              escudo_enviado_por = case when p_enviado then v_nome end
   where id = p_pedido returning * into r;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  return r;
end $$;

create table if not exists stopball.notas_ordem (
  chave text primary key,
  ordem text not null,
  texto text not null,
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
comment on table stopball.notas_ordem is 'Descrição secundária persistente por ORDEM (nome do pedido). Vale para todos os lotes daquela ordem.';
alter table stopball.notas_ordem enable row level security;
drop policy if exists leitura_usuarios on stopball.notas_ordem;
create policy leitura_usuarios on stopball.notas_ordem for select to authenticated using ((select stopball.eh_usuario()));
grant select on stopball.notas_ordem to authenticated;

create or replace function stopball.salvar_nota_ordem(p_ordem text, p_texto text)
returns stopball.notas_ordem language plpgsql security definer set search_path = '' as $$
declare r stopball.notas_ordem; v_nome text; v_chave text := stopball.chave(p_ordem);
begin
  if not stopball.eh_usuario() then raise exception 'Acesso negado.' using errcode = '42501'; end if;
  if coalesce(trim(p_texto), '') = '' then
    delete from stopball.notas_ordem where chave = v_chave returning * into r; return r;
  end if;
  select coalesce(nullif(u.nome, ''), u.email) into v_nome from stopball.usuarios u
   where u.id = auth.uid() or lower(u.email) = lower(auth.jwt()->>'email') limit 1;
  insert into stopball.notas_ordem (chave, ordem, texto, atualizado_em, atualizado_por)
  values (v_chave, trim(p_ordem), trim(p_texto), now(), v_nome)
  on conflict (chave) do update set texto = excluded.texto, ordem = excluded.ordem, atualizado_em = now(), atualizado_por = v_nome
  returning * into r;
  return r;
end $$;

create or replace function stopball.calc_previsao(p_mov timestamptz, p_pedido date, p_entrega date, p_setor bigint)
returns date language sql stable set search_path = '' as $$
  select case
    when s.nome = 'TRIAGEM' then null
    when s.prazo is null or p_entrega is null or p_pedido is null then (p_mov at time zone 'America/Sao_Paulo')::date
    else (p_mov at time zone 'America/Sao_Paulo')::date
         + round(least(p_entrega - p_pedido, case when s.nome = 'DESIGN-GRID' then 20 else 100000 end) * s.prazo)::int
  end
  from stopball.setores s where s.id = p_setor;
$$;
update stopball.setores set prazo = null where nome = 'TRIAGEM';
update stopball.pedidos p set previsao_setor = null from stopball.setores s where s.id = p.setor_id and s.nome = 'TRIAGEM';

create or replace function stopball._checar_calandra(r stopball.pedidos, p_proximo bigint) returns void
language plpgsql stable set search_path = '' as $$
begin
  if (select nome from stopball.setores where id = p_proximo) = 'CALANDRA'
     and stopball.escudo_especial(r.escudos) and r.escudo_enviado_em is null then
    raise exception 'Este pedido tem escudo % — marque o escudo como enviado antes de mandar para a CALANDRA.',
      array_to_string(r.escudos, ' + ');
  end if;
end $$;

create or replace function stopball.finalizar_setor(p_pedido uuid, p_proximo_setor bigint, p_qtd numeric default null)
returns stopball.pedidos language plpgsql security definer set search_path = '' as $$
declare r stopball.pedidos; v_setor text;
begin
  select * into r from stopball.pedidos where id = p_pedido for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if not stopball.pode_mover(r.setor_id) then raise exception 'Seu perfil não movimenta este setor.' using errcode = '42501'; end if;
  if r.inicio_setor is null then raise exception 'Inicie o setor antes de finalizar.'; end if;
  select nome into v_setor from stopball.setores where id = r.setor_id;
  if v_setor = 'DESIGN-GRID' and r.checklist_concluido_em is null then
    raise exception 'Conclua o checklist do grid antes de finalizar o DESIGN-GRID.';
  end if;
  if not exists (select 1 from stopball.setores where id = p_proximo_setor and ativo) then raise exception 'Próximo setor inválido.'; end if;
  perform stopball._checar_calandra(r, p_proximo_setor);
  insert into stopball.apontamentos (pedido_id, setor_id, operador_id, inicio, fim, qtd)
  values (r.id, r.setor_id, r.operador_id, r.inicio_setor, now(), coalesce(p_qtd, r.qtd));
  update stopball.pedidos set
    setor_id = p_proximo_setor, operador_id = null, inicio_setor = null, movimentado_em = now(),
    previsao_setor = stopball.calc_previsao(now(), r.data_pedido, r.data_entrega, p_proximo_setor)
  where id = p_pedido returning * into r;
  return r;
end $$;

create or replace function stopball.mover_sem_apontamento(p_pedido uuid, p_proximo_setor bigint)
returns stopball.pedidos language plpgsql security definer set search_path = '' as $$
declare r stopball.pedidos; v_setor text;
begin
  perform stopball.exigir_perfil('pedidos');
  select * into r from stopball.pedidos where id = p_pedido;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  select nome into v_setor from stopball.setores where id = r.setor_id;
  if not stopball.tem_perfil('admin') then
    if v_setor = 'DESIGN-GRID' and r.checklist_concluido_em is null then
      raise exception 'Conclua o checklist do grid antes de tirar o pedido do DESIGN-GRID.';
    end if;
    perform stopball._checar_calandra(r, p_proximo_setor);
  end if;
  update stopball.pedidos set setor_id = p_proximo_setor, operador_id = null, inicio_setor = null, movimentado_em = now(),
    previsao_setor = stopball.calc_previsao(now(), data_pedido, data_entrega, p_proximo_setor)
  where id = p_pedido returning * into r;
  return r;
end $$;

drop view if exists stopball.v_pedidos;
create view stopball.v_pedidos with (security_invoker = true) as
select p.*, s.nome as setor, s.areas, v.nome as vendedor, f.nome as faccao, o.nome as operador,
  case when p.inicio_setor is not null then 'EM ANDAMENTO' else 'NA FILA' end as situacao,
  case when p.previsao_setor is null then null
       when p.previsao_setor < (now() at time zone 'America/Sao_Paulo')::date then 'ATRASADO'
       when p.previsao_setor = (now() at time zone 'America/Sao_Paulo')::date then 'VENCE HOJE'
       else 'NO PRAZO' end as prazo_status,
  (select count(*) from stopball.pedidos x where x.ordem = p.ordem and x.id <> p.id
     and x.setor_id not in (select id from stopball.setores where nome in ('ENTREGUE'))) as outros_da_ordem,
  (select count(*) from stopball.reposicoes r where r.pedido_id = p.id and r.status = 'AGUARDANDO') as reposicoes_pendentes,
  stopball.escudo_especial(p.escudos) as escudo_especial,
  n.texto as nota_ordem
from stopball.pedidos p
join stopball.setores s on s.id = p.setor_id
left join stopball.vendedores v on v.id = p.vendedor_id
left join stopball.faccoes f on f.id = p.faccao_id
left join stopball.operadores o on o.id = p.operador_id
left join stopball.notas_ordem n on n.chave = stopball.chave(p.ordem);
grant select on stopball.v_pedidos to authenticated;
revoke all on stopball.v_pedidos from anon;

revoke all on function stopball.marcar_escudo_enviado(uuid, boolean), stopball.salvar_nota_ordem(text, text),
  stopball.escudo_especial(text[]), stopball._checar_calandra(stopball.pedidos, bigint) from public, anon;
grant execute on function stopball.marcar_escudo_enviado(uuid, boolean), stopball.salvar_nota_ordem(text, text),
  stopball.escudo_especial(text[]) to authenticated;
