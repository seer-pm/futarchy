import Link from "next/link";
import { MoreArrow, moreLinkClass } from "@seer-pm/ui-kit";

/** The row of plain links that closes a page */
export default function QuietLinks({ links }) {
  return (
    <p className="mt-12 flex flex-wrap gap-x-6">
      {links.map(l => l.external ? (
        <a key={l.href} className={moreLinkClass} href={l.href} target="_blank" rel="noopener noreferrer">{l.label} <span aria-hidden>↗</span></a>
      ) : (
        <Link key={l.href} className={moreLinkClass} href={l.href}>{l.label} <MoreArrow /></Link>
      ))}
    </p>
  );
}
