-- Supabase PostgREST fallback schema (zero plaintext)
create table if not exists public.reactions (
  chat_hash text not null check (chat_hash ~ '^[a-f0-9]{64}$'),
  message_id text not null check (char_length(message_id) between 1 and 64),
  emoji text not null check (char_length(emoji) between 1 and 16),
  user_hash text not null check (user_hash ~ '^[a-f0-9]{64}$'),
  created_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  primary key (chat_hash, message_id, emoji, user_hash)
);

create index if not exists idx_reactions_chat_msg
  on public.reactions (chat_hash, message_id);

alter table public.reactions enable row level security;

create policy "Allow anonymous read of hashed reactions"
  on public.reactions for select using (true);

create or replace function public.toggle_reaction(
  p_chat_hash text,
  p_message_id text,
  p_emoji text,
  p_user_hash text
)
returns jsonb
language plpgsql
security definer
as $$
declare
  removed int;
begin
  delete from public.reactions
   where chat_hash = p_chat_hash
     and message_id = p_message_id
     and emoji = p_emoji
     and user_hash = p_user_hash;
  get diagnostics removed = row_count;
  if removed > 0 then
    return jsonb_build_object('active', false);
  end if;
  insert into public.reactions (chat_hash, message_id, emoji, user_hash)
  values (p_chat_hash, p_message_id, p_emoji, p_user_hash)
  on conflict do nothing;
  return jsonb_build_object('active', true);
end;
$$;
