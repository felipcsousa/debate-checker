import Link from "next/link";
import { query } from "@/lib/db";
import { StatusBadge } from "@/components/Shared";
import { AI_NOTICE } from "@/components/Shared";
import type { DebateStatus } from "@debate/shared";

export const dynamic = "force-dynamic";

interface Row {
  slug: string;
  title: string;
  status: DebateStatus;
  created_at: Date;
}

export default async function Home() {
  let rows: Row[] = [];
  let failed = false;
  try {
    rows = await query<Row>(
      `SELECT slug, title, status, created_at FROM debates
       ORDER BY (status = 'live') DESC, created_at DESC`,
    );
  } catch (e) {
    console.error("[home] falha ao listar debates:", (e as Error).message);
    failed = true;
  }

  return (
    <div className="page narrow">
      <header className="masthead">
        <p className="kicker">Checagem ao vivo de debates</p>
        <h1 className="title">Debates presidenciais, com transcrição e checagem de fatos</h1>
        <p className="ai-notice" role="note">
          <span className="ai-mark" aria-hidden="true">
            IA
          </span>
          <span>{AI_NOTICE}</span>
        </p>
      </header>

      <main>
        {failed ? (
          <p className="empty">Não foi possível carregar a lista de debates agora. Tente novamente em instantes.</p>
        ) : rows.length === 0 ? (
          <p className="empty">Nenhum debate cadastrado ainda.</p>
        ) : (
          <ul className="debate-list">
            {rows.map((r) => (
              <li key={r.slug}>
                <Link href={`/d/${r.slug}`} className="debate-link">
                  <span className="debate-link-title">{r.title}</span>
                  <StatusBadge status={r.status} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
