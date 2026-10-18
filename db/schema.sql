-- Checagem ao vivo de debates — schema Postgres
-- Toda linha que o site exibe carrega `rev`, um contador global que sobe a cada
-- insert/update. O feed público pede "tudo com rev > X" para atualizar incremental.

CREATE SEQUENCE IF NOT EXISTS rev_seq;

CREATE OR REPLACE FUNCTION bump_rev() RETURNS trigger AS $$
BEGIN
  NEW.rev := nextval('rev_seq');
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS debates (
  id              serial PRIMARY KEY,
  slug            text UNIQUE NOT NULL,
  title           text NOT NULL,
  youtube_id      text,                       -- vídeo exibido no player
  source_url      text,                       -- de onde o worker puxa o áudio (URL do YouTube ou caminho de arquivo)
  source_start_s  integer NOT NULL DEFAULT 0, -- para vídeos gravados: começa a captura nesse segundo
  -- Posição no vídeo = audio_ms/1000 + offset_s. Ajustado no painel do editor.
  offset_s        real NOT NULL DEFAULT 0,
  starts_at       timestamptz,                -- horário previsto de início (contagem regressiva na página pública)
  -- candidates: [{ "id": "lula", "name": "Lula", "color": "#c0392b" }, ...]
  candidates      jsonb NOT NULL DEFAULT '[]',
  -- idle | live | stopping | ended. O editor muda; o worker obedece.
  status          text NOT NULL DEFAULT 'idle',
  live_text       text NOT NULL DEFAULT '',   -- transcrição parcial ainda não fechada
  live_speaker    text,                       -- rótulo do diarizador de quem fala agora
  live_audio_ms   bigint NOT NULL DEFAULT 0,  -- posição atual do áudio capturado
  worker_heartbeat timestamptz,
  rev             bigint NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE debates ADD COLUMN IF NOT EXISTS starts_at timestamptz;
-- Espectadores simultâneos da live no YouTube (lido pelo worker); null = desconhecido.
ALTER TABLE debates ADD COLUMN IF NOT EXISTS live_viewers integer;

-- Presença no nosso site, independente do contador do YouTube e das revisões do feed.
CREATE TABLE IF NOT EXISTS debate_visitors (
  debate_id integer NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
  visitor_id uuid NOT NULL,
  last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (debate_id, visitor_id)
);
CREATE INDEX IF NOT EXISTS debate_visitors_active ON debate_visitors (debate_id, last_seen);
CREATE INDEX IF NOT EXISTS debate_visitors_cleanup ON debate_visitors (last_seen);

-- Rótulo do diarizador ("A", "B", ...) → pessoa (id do candidato, "mediador" ou "outro").
CREATE TABLE IF NOT EXISTS speaker_map (
  debate_id  integer NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
  label      text NOT NULL,
  person     text NOT NULL,
  source     text NOT NULL DEFAULT 'ai',      -- ai | editor (editor sempre vence)
  rev        bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (debate_id, label)
);

-- Uma fala contínua de um falante.
CREATE TABLE IF NOT EXISTS segments (
  id               serial PRIMARY KEY,
  debate_id        integer NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
  speaker_label    text,                      -- rótulo do diarizador
  speaker_override text,                      -- pessoa definida pelo editor (vence o mapa)
  start_ms         bigint NOT NULL,           -- relativo ao início do áudio capturado
  end_ms           bigint NOT NULL,
  text             text NOT NULL,
  -- sentences: [{ "i": 0, "start_ms": 1234, "end_ms": 5678, "text": "..." }]
  sentences        jsonb NOT NULL DEFAULT '[]',
  -- quality: { score 0-10, answered_question, clarity 0-10, evasion 0-10,
  --            personal_attack, summary, question } ou null
  quality          jsonb,
  analysis_status  text NOT NULL DEFAULT 'pending', -- pending | done | skipped | error
  rev              bigint NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS segments_debate_rev ON segments (debate_id, rev);
-- Atribuição por fala feita pela IA (o diarizador às vezes junta vozes no mesmo rótulo).
-- Precedência: speaker_override > mapa do editor > speaker_ai > mapa da IA.
ALTER TABLE segments ADD COLUMN IF NOT EXISTS speaker_ai text;        -- id do candidato | mediador | outro (null = incerto)
ALTER TABLE segments ADD COLUMN IF NOT EXISTS speaker_ai_reason text; -- motivo curto da IA

CREATE TABLE IF NOT EXISTS claims (
  id            serial PRIMARY KEY,
  debate_id     integer NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
  segment_id    integer NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
  start_ms      bigint NOT NULL,              -- início da frase onde a afirmação aparece
  quote         text NOT NULL,                -- trecho literal
  claim         text NOT NULL,                -- afirmação normalizada, verificável
  duplicate_of  integer REFERENCES claims(id),
  -- pending | checking | done | error | hidden
  status        text NOT NULL DEFAULT 'pending',
  -- verdadeiro | falso | impreciso | enganoso | sem_dados
  verdict       text,
  explanation   text,
  sources       jsonb NOT NULL DEFAULT '[]',  -- [{ "title": "...", "url": "..." }]
  confidence    real,                         -- 0..1
  edited_by_editor boolean NOT NULL DEFAULT false,
  rev           bigint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS claims_debate_rev ON claims (debate_id, rev);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['debates','speaker_map','segments','claims'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I_rev ON %I', t, t);
    EXECUTE format('CREATE TRIGGER %I_rev BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION bump_rev()', t, t);
  END LOOP;
END $$;
