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
-- Tempo (ms) entre a fala estar disponível (segments.created_at) e o veredito ser gravado pelo worker.
-- Preenchido só pelo worker; edições do editor não mexem. Alimenta o "Checagens saindo em ~X" do site, sem consulta extra.
ALTER TABLE claims ADD COLUMN IF NOT EXISTS check_ms integer;

-- Análise v2 (método revisado): calculada por cima das falas já gravadas, sem mexer na v1.
-- A v1 continua em segments.quality e claims; a v2 mora só nestas tabelas.
-- Publicada no site só quando debates.v2_published = true (até lá, só o editor vê).
ALTER TABLE debates ADD COLUMN IF NOT EXISTS v2_published boolean NOT NULL DEFAULT false;
-- v2 ao vivo: o worker fecha e avalia os turnos e revisa as checagens durante a transmissão.
ALTER TABLE debates ADD COLUMN IF NOT EXISTS v2_live boolean NOT NULL DEFAULT false;
-- Formato do debate em texto livre (blocos, regras), escrito pelo editor; vai como dica para a rubrica.
ALTER TABLE debates ADD COLUMN IF NOT EXISTS format_hint text;

-- A v2 é o padrão: debate novo já nasce com a v2 calculada ao vivo e publicada (o editor ainda pode desligar).
-- Roda a cada migração; só afeta linhas inseridas depois.
ALTER TABLE debates ALTER COLUMN v2_live SET DEFAULT true;
ALTER TABLE debates ALTER COLUMN v2_published SET DEFAULT true;
-- v1_history: o debate rodou com o método v1; o histórico v1 (seletor v1/v2, "O que mudou") continua público só nele.
-- Bloco de uma vez só (roda quando a coluna ainda não existe): os debates já encerrados ficam com o histórico v1
-- e os que ainda não terminaram (idle, live, stopping) passam a rodar e publicar a v2 desde já.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'debates' AND column_name = 'v1_history'
  ) THEN
    ALTER TABLE debates ADD COLUMN v1_history boolean NOT NULL DEFAULT false;
    UPDATE debates SET v1_history = true WHERE status = 'ended';
    UPDATE debates SET v2_live = true, v2_published = true WHERE status <> 'ended';
  END IF;
END $$;

-- Player da Globo (g1/Globoplay): ID numérico do vídeo ou da live. Quando a transmissão não está no YouTube.
ALTER TABLE debates ADD COLUMN IF NOT EXISTS globo_id text;
-- Qual player a página usa: auto (Globo → YouTube → segunda tela), globo, youtube ou none (segunda tela, sem vídeo).
ALTER TABLE debates ADD COLUMN IF NOT EXISTS player_mode text NOT NULL DEFAULT 'auto';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'debates_player_mode_check') THEN
    ALTER TABLE debates ADD CONSTRAINT debates_player_mode_check CHECK (player_mode IN ('auto', 'globo', 'youtube', 'none'));
  END IF;
END $$;
-- Link "Assistir em…" mostrado no modo segunda tela (https).
ALTER TABLE debates ADD COLUMN IF NOT EXISTS watch_url text;

-- "Pergunta atual" marcada pelo editor: vale para os turnos que terminam a partir de at_ms (tempo da mídia),
-- até a próxima marca. question null = volta ao automático (o modelo identifica a pergunta).
CREATE TABLE IF NOT EXISTS question_marks (
  id           serial PRIMARY KEY,
  debate_id    integer NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
  at_ms        bigint NOT NULL,
  question     text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS question_marks_debate_at ON question_marks (debate_id, at_ms);

-- Turno: tudo o que um candidato disse em resposta a uma pergunta, até a vez passar.
CREATE TABLE IF NOT EXISTS turns (
  id           serial PRIMARY KEY,
  debate_id    integer NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
  person       text NOT NULL,                 -- id do candidato
  segment_ids  integer[] NOT NULL,            -- falas do turno, em ordem
  start_ms     bigint NOT NULL,
  end_ms       bigint NOT NULL,
  question     text,                          -- pergunta a que o turno responde (null = sem pergunta)
  -- quality: TurnQuality (packages/shared) ou null enquanto não avaliado
  quality      jsonb,
  -- proposals: Proposal[] (packages/shared)
  proposals    jsonb NOT NULL DEFAULT '[]',
  status       text NOT NULL DEFAULT 'pending', -- pending | done | error | obsolete (nunca DELETE: o feed é por rev)
  rev          bigint NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (debate_id, start_ms)
);
CREATE INDEX IF NOT EXISTS turns_debate_rev ON turns (debate_id, rev);

-- Revisão v2 de uma checagem: veredito por fato atômico, coerência e regra de fonte.
CREATE TABLE IF NOT EXISTS claim_reviews (
  claim_id     integer PRIMARY KEY REFERENCES claims(id) ON DELETE CASCADE,
  debate_id    integer NOT NULL REFERENCES debates(id) ON DELETE CASCADE,
  verdict      text NOT NULL,                 -- mesmo domínio de claims.verdict
  explanation  text NOT NULL,
  sources      jsonb NOT NULL DEFAULT '[]',
  confidence   real,
  -- parts: [{ "fact": "...", "verdict": "verdadeiro|..." }] (afirmação dividida em fatos)
  parts        jsonb NOT NULL DEFAULT '[]',
  changed      boolean NOT NULL DEFAULT false, -- veredito diferente da v1
  reason       text,                          -- por que mudou (1 frase), null se não mudou
  rev          bigint NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS claim_reviews_debate ON claim_reviews (debate_id);

-- ============================================================================
-- Checagem de redes sociais e redação (docs/redes.md)
-- Independente do pipeline ao vivo dos debates: o debate continua em claims/turns; aqui moram as checagens editoriais.
-- ============================================================================

-- Pessoas públicas monitoradas, fora de um debate específico. id é um slug estável ('lula', 'flavio-bolsonaro').
CREATE TABLE IF NOT EXISTS people (
  id           text PRIMARY KEY,
  name         text NOT NULL,
  party        text,
  role         text,                          -- ex.: "Candidato a presidente"
  color        text,
  photo_url    text,
  active       boolean NOT NULL DEFAULT true,
  rev          bigint NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Contas oficiais de cada pessoa. mode 'auto' = coletor automático; 'manual' = só por envio de link pela redação.
CREATE TABLE IF NOT EXISTS social_accounts (
  id             serial PRIMARY KEY,
  person_id      text NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  platform       text NOT NULL,               -- bluesky | youtube | telegram | x | instagram | facebook | tiktok | threads | site
  handle         text NOT NULL,               -- @ ou id do canal, como a plataforma identifica
  url            text,
  external_id    text,                        -- ex.: channel_id do YouTube, did do Bluesky
  mode           text NOT NULL DEFAULT 'auto',
  active         boolean NOT NULL DEFAULT true,
  followers      bigint,
  cursor         text,                        -- último item visto (por coletor)
  last_polled_at timestamptz,
  last_error     text,
  rev            bigint NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, handle)
);

-- Post capturado. Guarda prova (texto, mídia, cópia arquivada, hash) porque posts são editados e apagados.
CREATE TABLE IF NOT EXISTS social_posts (
  id            serial PRIMARY KEY,
  account_id    integer REFERENCES social_accounts(id) ON DELETE SET NULL,
  person_id     text NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  platform      text NOT NULL,
  external_id   text NOT NULL,
  url           text NOT NULL,
  posted_at     timestamptz,
  text          text NOT NULL DEFAULT '',     -- texto/legenda
  transcript    text,                         -- fala do vídeo/áudio, transcrita
  media         jsonb NOT NULL DEFAULT '[]',  -- [{ "type": "video|image|audio", "url": "...", "thumb": "..." }]
  metrics       jsonb NOT NULL DEFAULT '{}',  -- { "likes", "shares", "views", "comments" } na última leitura
  archive_url   text,                         -- cópia no web.archive.org
  content_hash  text,                         -- sha256 de text+transcript: detecta edição
  edited_at     timestamptz,
  deleted_at    timestamptz,                  -- some da plataforma: a prova fica
  source        text NOT NULL DEFAULT 'collector', -- collector | editor (enviado pela redação)
  submitted_by  text,
  -- new | fetching | transcribing | extracting | done | error | ignored
  status        text NOT NULL DEFAULT 'new',
  error         text,
  attempts      integer NOT NULL DEFAULT 0,
  rev           bigint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, external_id)
);
CREATE INDEX IF NOT EXISTS social_posts_status ON social_posts (status, created_at);
CREATE INDEX IF NOT EXISTS social_posts_person ON social_posts (person_id, posted_at DESC);

-- Checagem editorial: uma afirmação canônica, que pode aparecer em vários posts e falas (claim_occurrences).
-- A IA preenche ai_*; a redação escreve a versão publicada (verdict, headline, explanation, sources).
CREATE TABLE IF NOT EXISTS fact_checks (
  id               serial PRIMARY KEY,
  slug             text UNIQUE,                -- URL pública; gerado na publicação
  claim            text NOT NULL,              -- afirmação canônica e verificável
  person_id        text REFERENCES people(id) ON DELETE SET NULL,
  topic            text,
  -- triage | checking | review | published | discarded
  status           text NOT NULL DEFAULT 'triage',
  priority         real NOT NULL DEFAULT 0,    -- 0..100: checabilidade × alcance × dano
  checkworthiness  real,                       -- 0..10 (IA)
  harm             text,                       -- baixo | medio | alto (IA)
  ai_status        text NOT NULL DEFAULT 'pending', -- pending | checking | done | error
  ai_verdict       text,
  ai_explanation   text,
  ai_sources       jsonb NOT NULL DEFAULT '[]',
  ai_confidence    real,
  ai_error         text,
  ai_parts         jsonb NOT NULL DEFAULT '[]', -- fatos atômicos (revisão v2)
  ai_headline      text,                       -- título sugerido pela IA (depois da revisão, a partir do veredito final)
  verdict          text,
  headline         text,                       -- frase curta da conclusão, para o público
  explanation      text,
  sources          jsonb NOT NULL DEFAULT '[]',
  assignee         text,                       -- editor que checa
  reviewer         text,                       -- editor que revisa (precisa ser outro)
  discard_reason   text,
  published_at     timestamptz,
  rev              bigint NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fact_checks_status ON fact_checks (status, priority DESC);
CREATE INDEX IF NOT EXISTS fact_checks_rev ON fact_checks (rev);
ALTER TABLE fact_checks ADD COLUMN IF NOT EXISTS ai_error text;
ALTER TABLE fact_checks ADD COLUMN IF NOT EXISTS ai_headline text;
CREATE INDEX IF NOT EXISTS fact_checks_published ON fact_checks (published_at DESC, id DESC) WHERE status = 'published';

-- Onde a afirmação apareceu: num post ou numa afirmação de debate (claims).
CREATE TABLE IF NOT EXISTS claim_occurrences (
  id               serial PRIMARY KEY,
  fact_check_id    integer NOT NULL REFERENCES fact_checks(id) ON DELETE CASCADE,
  person_id        text REFERENCES people(id) ON DELETE SET NULL,
  post_id          integer REFERENCES social_posts(id) ON DELETE CASCADE,
  debate_claim_id  integer REFERENCES claims(id) ON DELETE CASCADE,
  quote            text NOT NULL,              -- trecho literal
  said_at          timestamptz,
  match_score      real,                       -- 1 = criou a checagem; <1 = casou com uma existente
  rev              bigint NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (post_id, quote),
  UNIQUE (debate_claim_id)
);
CREATE INDEX IF NOT EXISTS claim_occurrences_fc ON claim_occurrences (fact_check_id);
CREATE INDEX IF NOT EXISTS claim_occurrences_post ON claim_occurrences (post_id);

-- Trilha de auditoria. Correções depois de publicar são públicas (public = true).
CREATE TABLE IF NOT EXISTS fact_check_events (
  id             serial PRIMARY KEY,
  fact_check_id  integer NOT NULL REFERENCES fact_checks(id) ON DELETE CASCADE,
  actor          text NOT NULL,                -- 'ia', 'coletor' ou o nome do editor
  -- created | ai_checked | matched | assigned | edited | submitted | returned | published | corrected | discarded | merged | note
  kind           text NOT NULL,
  note           text,
  diff           jsonb,
  public         boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fact_check_events_fc ON fact_check_events (fact_check_id, id);

-- Editores com identidade (regra das duas pessoas: quem checa não aprova). O EDITOR_TOKEN do ambiente continua valendo como "admin".
CREATE TABLE IF NOT EXISTS editors (
  id           serial PRIMARY KEY,
  name         text NOT NULL UNIQUE,
  token_hash   text NOT NULL UNIQUE,           -- sha256 hex do token
  role         text NOT NULL DEFAULT 'editor', -- editor | chefe
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['debates','speaker_map','segments','claims','turns','claim_reviews','people','social_accounts','social_posts','fact_checks','claim_occurrences'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I_rev ON %I', t, t);
    EXECUTE format('CREATE TRIGGER %I_rev BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION bump_rev()', t, t);
  END LOOP;
END $$;
