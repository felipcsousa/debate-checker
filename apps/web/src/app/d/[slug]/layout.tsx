import type { ReactNode } from "react";
import { PUBLIC_FONTS } from "../../fonts";
import "../../public.css";

export default function DebateLayout({ children }: { children: ReactNode }) {
  return <div className={PUBLIC_FONTS}>{children}</div>;
}
