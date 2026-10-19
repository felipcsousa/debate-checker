import { jsonLdString } from "@/lib/factchecks-public";

/** <script type="application/ld+json"> com escape seguro (ver jsonLdString). */
export function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(data) }} />;
}
