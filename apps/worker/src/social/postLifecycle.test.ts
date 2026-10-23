// Teste de contrato do PostLifecycle: o mesmo conjunto roda no adapter em memória e no Postgres (este só com TEST_DATABASE_URL).
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import type { PostMetrics } from "@debate/shared";
import { backfillCutoff } from "./cutoff.ts";
import { ADAPTERS, type Harness } from "./postStore.harness.ts";
import { contentHash } from "./text.ts";
import type { AccountRow, RawPost } from "./types.ts";

const DAY = 86_400;
const cutoff = () => backfillCutoff(72);

const raw = (o: Partial<RawPost> = {}): RawPost => ({ external_id: "ext-1", url: "https://exemplo.org/p/1", posted_at: new Date().toISOString(), text: "texto original", media: [], metrics: {}, ...o });

for (const a of ADAPTERS) {
  describe(`PostLifecycle (${a.name})`, { skip: a.skip }, () => {
    let h: Harness;
    let acc: AccountRow;
    before(async () => a.setup?.());
    after(async () => a.teardown?.());
    beforeEach(async () => {
      h = await a.fresh();
      acc = await h.account(500);
    });

    const upsert = (r: RawPost) => h.lifecycle.upsert(acc, r, { backfillCutoff: cutoff() });

    test("upsert: post novo entra em `new`, da coleta, com o hash do texto, a conta e os seguidores", async () => {
      const media = [{ type: "image" as const, url: "https://exemplo.org/i.png" }];
      assert.equal(await upsert(raw({ text: "oi", media, metrics: { likes: 3 } })), "inserted");
      const row = await h.find("ext-1");
      assert.ok(row);
      assert.equal(row.status, "new");
      assert.equal(row.source, "collector");
      assert.equal(row.attempts, 0);
      assert.equal(row.account_id, acc.id);
      assert.equal(row.person_id, acc.person_id);
      assert.equal(Number(row.followers), 500);
      assert.equal(row.text, "oi");
      assert.equal(row.content_hash, contentHash("oi", null));
      assert.deepEqual(row.media, media);
      assert.deepEqual(row.metrics, { likes: 3 });
      assert.equal(row.edited_at, null);
    });

    test("upsert: o mesmo post sem mudança é `unchanged`", async () => {
      await upsert(raw({ metrics: { likes: 3 } }));
      assert.equal(await upsert(raw({ metrics: { likes: 3 } })), "unchanged");
      assert.equal(await upsert(raw({ metrics: {} })), "unchanged"); // métrica ausente na coleta nova não apaga a gravada
    });

    test("upsert: corte — post novo anterior ao corte é pulado; sem data entra; o já gravado segue atualizando", async () => {
      const old = new Date(Date.now() - 100 * 3_600_000).toISOString();
      assert.equal(await upsert(raw({ external_id: "velho", posted_at: old })), "skipped");
      assert.equal(await h.find("velho"), undefined);
      assert.equal(await upsert(raw({ external_id: "sem-data", posted_at: null })), "inserted");
      // o corte vale só para post novo: um post antigo já gravado ainda recebe métricas
      const id = await h.insert({ external_id: "gravado", status: "done", metrics: { likes: 1 } });
      assert.equal(await upsert(raw({ external_id: "gravado", posted_at: old, metrics: { likes: 9 } })), "updated");
      assert.deepEqual((await h.get(id)).metrics, { likes: 9 });
    });

    test("upsert: só métricas — junta às gravadas, e o status, as tentativas e o erro ficam", async () => {
      const id = await h.insert({ external_id: "ext-1", status: "error", attempts: 3, error: "falhou", text: "texto original", content_hash: contentHash("texto original", null), metrics: { likes: 1, views: 100 } });
      assert.equal(await upsert(raw({ metrics: { likes: 5, shares: 2 } })), "updated");
      const row = await h.get(id);
      assert.deepEqual(row.metrics, { likes: 5, views: 100, shares: 2 } satisfies PostMetrics);
      assert.equal(row.status, "error");
      assert.equal(row.attempts, 3);
      assert.equal(row.error, "falhou");
      assert.equal(row.edited_at, null);
    });

    test("upsert: sem hash gravado não há edição (só métricas)", async () => {
      const id = await h.insert({ external_id: "ext-1", status: "done", text: "antigo", content_hash: null });
      assert.equal(await upsert(raw({ text: "outro texto", metrics: { likes: 1 } })), "updated");
      const row = await h.get(id);
      assert.equal(row.text, "antigo");
      assert.equal(row.status, "done");
    });

    test("upsert: edição volta o post a `new` com 0 tentativas e sem erro, de qualquer status, e marca edited_at", async () => {
      for (const status of ["new", "fetching", "transcribing", "extracting", "done", "error", "ignored"] as const) {
        const ext = `ext-${status}`;
        const id = await h.insert({ external_id: ext, status, attempts: 2, error: "falhou", text: "antes", content_hash: contentHash("antes", null), metrics: { views: 100 } });
        assert.equal(await upsert(raw({ external_id: ext, text: "depois", metrics: { likes: 4 } })), "edited", status);
        const row = await h.get(id);
        assert.equal(row.text, "depois", status);
        assert.equal(row.content_hash, contentHash("depois", null), status);
        assert.deepEqual(row.metrics, { views: 100, likes: 4 }, status);
        assert.equal(row.status, "new", status);
        assert.equal(row.attempts, 0, status);
        assert.equal(row.error, null, status);
        assert.ok(row.edited_at instanceof Date, status);
      }
    });

    test("upsert: edição não mexe em arquivo, transcrição, apagado nem mídia; o hash cobre a transcrição", async () => {
      const media = [{ type: "video" as const, url: "https://exemplo.org/v.mp4" }];
      const id = await h.insert({
        external_id: "ext-1",
        status: "done",
        text: "antes",
        transcript: "fala do vídeo",
        content_hash: contentHash("antes", "fala do vídeo"),
        archive_url: "https://web.archive.org/web/1/x",
        media,
        deleted: true,
      });
      assert.equal(await upsert(raw({ text: "antes" })), "unchanged"); // mesmo texto: a transcrição entra no hash e não conta como edição
      assert.equal(await upsert(raw({ text: "depois", media: [] })), "edited");
      const row = await h.get(id);
      assert.equal(row.content_hash, contentHash("depois", "fala do vídeo"));
      assert.equal(row.transcript, "fala do vídeo");
      assert.equal(row.archive_url, "https://web.archive.org/web/1/x");
      assert.ok(row.deleted_at instanceof Date);
      assert.deepEqual(row.media, media);
    });

    test("upsert: editar um post no meio de um passo faz o patch antigo da fila devolver false", async () => {
      const id = await h.insert({ external_id: "ext-1", status: "extracting", text: "antes", content_hash: contentHash("antes", null) });
      assert.equal(await h.store.isCurrent(id, "extracting", contentHash("antes", null)), true);
      assert.equal(await upsert(raw({ text: "depois" })), "edited");
      assert.equal(await h.store.isCurrent(id, "extracting", contentHash("antes", null)), false);
      assert.equal(await h.store.patch(id, "extracting", { status: "done" }), false);
      const row = await h.get(id);
      assert.equal(row.status, "new");
      assert.equal(await h.store.isCurrent(id, "new", contentHash("depois", null)), true);
    });

    test("upsert: a edição junta as métricas à linha atual, sem perder um patch da fila", async () => {
      const id = await h.insert({ external_id: "ext-1", status: "fetching", text: "antes", content_hash: contentHash("antes", null), metrics: { likes: 1 } });
      assert.equal(await h.store.patch(id, "fetching", { metrics: { likes: 1, views: 777 } }), true); // a fila grava as visualizações do yt-dlp
      assert.equal(await upsert(raw({ text: "depois", metrics: { likes: 2 } })), "edited");
      assert.deepEqual((await h.get(id)).metrics, { likes: 2, views: 777 });
    });

    // só no Postgres: o adapter em memória não tem concorrência
    test("upsert: edição concorrente a um patch da fila espera o commit e junta as métricas", { skip: a.skip ?? (a.name === "Postgres" ? undefined : "só no Postgres") }, async () => {
      const id = await h.insert({ external_id: "ext-1", status: "fetching", text: "antes", content_hash: contentHash("antes", null), metrics: { likes: 1 } });
      const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await other.connect();
      try {
        await other.query("BEGIN");
        await other.query(`UPDATE social_posts SET metrics = '{"likes":1,"views":777}'::jsonb WHERE id = $1`, [id]); // patch da fila, ainda sem commit
        let done = false;
        const edit = upsert(raw({ text: "depois", metrics: { shares: 2 } })).finally(() => (done = true));
        await sleep(50);
        assert.equal(done, false, "o upsert devia esperar a linha travada");
        await other.query("COMMIT");
        assert.equal(await edit, "edited");
        assert.deepEqual((await h.get(id)).metrics, { likes: 1, views: 777, shares: 2 });
      } finally {
        await other.query("ROLLBACK").catch(() => undefined);
        await other.end();
      }
    });

    test("markDeleted: a primeira marca vence; id desconhecido não falha", async () => {
      const id = await h.insert();
      await h.lifecycle.markDeleted(id);
      const first = (await h.get(id)).deleted_at;
      assert.ok(first instanceof Date);
      await sleep(5);
      await h.lifecycle.markDeleted(id);
      assert.equal((await h.get(id)).deleted_at?.getTime(), first.getTime());
      await h.lifecycle.markDeleted(9999);
    });

    test("setArchiveUrl: a primeira cópia vence; id desconhecido não falha", async () => {
      const id = await h.insert();
      await h.lifecycle.setArchiveUrl(id, "https://web.archive.org/web/1/x");
      await h.lifecycle.setArchiveUrl(id, "https://archive.ph/outra");
      assert.equal((await h.get(id)).archive_url, "https://web.archive.org/web/1/x");
      await h.lifecycle.setArchiveUrl(9999, "https://archive.ph/x");
    });

    test("listPublished: só posts de checagem publicada e não apagados, cada um uma vez", async () => {
      const pub = await h.insert();
      const twice = await h.insert();
      const gone = await h.insert();
      await h.insert(); // sem checagem
      await h.markPublished(pub);
      await h.markPublished(twice);
      await h.markPublished(twice);
      await h.markPublished(gone);
      await h.lifecycle.markDeleted(gone);
      const list = await h.lifecycle.listPublished();
      assert.deepEqual(list.map((p) => p.id).sort((x, y) => x - y), [pub, twice]);
      assert.deepEqual(list.find((p) => p.id === pub), { id: pub, url: "https://exemplo.org/p", platform: "bluesky" });
    });

    test("listUnarchived: sem cópia, não apagados nem ignorados, dentro da janela", async () => {
      const ok = await h.insert();
      await h.insert({ archive_url: "https://web.archive.org/web/1/x" });
      await h.insert({ deleted: true });
      await h.insert({ status: "ignored" });
      const old = await h.insert();
      await h.ageCreated(old, 8 * DAY);
      const list = await h.lifecycle.listUnarchived(7, 10);
      assert.deepEqual(list.map((p) => p.id), [ok]);
      assert.equal(list[0]!.url, "https://exemplo.org/p");
      assert.equal(list[0]!.published, false);
      assert.ok(list[0]!.created_at instanceof Date);
      assert.deepEqual((await h.lifecycle.listUnarchived(30, 10)).map((p) => p.id).sort((x, y) => x - y), [ok, old]);
    });

    test("listUnarchived: os de checagem publicada primeiro, depois os mais recentes, e o limite", async () => {
      const p1 = await h.insert();
      const p2 = await h.insert();
      const p3 = await h.insert();
      const p4 = await h.insert();
      await h.ageCreated(p1, 4 * DAY);
      await h.ageCreated(p2, 1 * DAY);
      await h.ageCreated(p3, 3 * DAY);
      await h.ageCreated(p4, 2 * DAY);
      await h.markPublished(p3);
      await h.markPublished(p1);
      const list = await h.lifecycle.listUnarchived(7, 10);
      assert.deepEqual(list.map((p) => [p.id, p.published]), [[p3, true], [p1, true], [p2, false], [p4, false]]);
      assert.deepEqual((await h.lifecycle.listUnarchived(7, 3)).map((p) => p.id), [p3, p1, p2]);
    });
  });
}
