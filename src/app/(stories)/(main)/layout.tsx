import Link from "next/link";
import React from "react";
import CourseDropdown from "./course-dropdown";
import EditorCommandPaletteClient from "./EditorCommandPaletteClient";
import FooterLinks from "./footer_links";
import Legal from "@/components/layout/legal";
import Image from "next/image";
import { LoggedInButtonWrappedClient } from "@/components/login/LoggedInButtonWrappedClient";
import { OfflineIndicator } from "@/lib/offline/OfflineIndicator";

export const metadata = {
  title:
    "Duostories: improve your Duolingo learning with community translated Duolingo stories.",
  description:
    "Free interactive stories with audio in 78 languages — including many Duolingo doesn't offer, like Albanian, Quechua, and Toki Pona. Translated by the community, free to read and listen online.",
  alternates: {
    canonical: "https://duostories.org",
  },
  keywords: [
    "language",
    "learning",
    "stories",
    "Duolingo",
    "community",
    "volunteers",
  ],
  openGraph: {
    title: "Duostories",
    description:
      "Free interactive stories with audio in 78 languages — including many Duolingo doesn't offer, like Albanian, Quechua, and Toki Pona. Translated by the community, free to read and listen online.",
    type: "website",
    url: `https://duostories.org`,
  },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative isolate mx-auto flex min-h-full w-full flex-col">
      <div className="sticky top-0 z-[1] w-full bg-[var(--body-background)] after:absolute after:left-1/2 after:w-full after:-translate-x-1/2 after:border-b-2 after:border-[var(--header-border)] after:content-['']">
        <nav className="mx-auto flex max-w-[1000px] items-center px-5 py-1.5">
          <Link
            href="/"
            className="block text-[29px] font-bold text-[var(--duostories-title)] no-underline"
            data-cy="logo"
          >
            <Image
              src="/Duostories.svg"
              alt="Duostories"
              height={25}
              width={150}
            />
          </Link>
          <div className="ml-auto flex items-center gap-2">
            <OfflineIndicator />
            <Link
              href="/downloads"
              className="flex items-center gap-1 rounded-full border border-[var(--overview-hr)] px-2.5 py-1 text-[calc(12/16*1rem)] font-semibold text-[var(--text-color-dim)] transition-colors hover:bg-[var(--body-background-dim)]"
              aria-label="Downloads page"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            </Link>
            <CourseDropdown />
            <EditorCommandPaletteClient />
            <LoggedInButtonWrappedClient
              page={"stories"}
              course_id={"segment"}
            />
          </div>
        </nav>
      </div>
      <main className="isolate flex flex-col max-w-[1000px] w-full mx-auto px-4">
        {children}
      </main>
      <FooterLinks />
      <Legal language_name={undefined} />
    </div>
  );
}
