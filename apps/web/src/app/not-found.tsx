import Link from "next/link";
import "@/styles/editor.css";

export default function NotFound() {
  return (
    <div className="page narrow">
      <header className="masthead">
        <p className="kicker">Checagem ao vivo de debates</p>
        <h1 className="title">Debate não encontrado</h1>
      </header>
      <p className="empty">
        O endereço pode estar incorreto. <Link href="/">Ver todos os debates</Link>
      </p>
    </div>
  );
}
