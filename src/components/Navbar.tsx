"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, Crosshair, FileText, Inbox, Newspaper, Send, SlidersHorizontal, Telescope, UserRound } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/companies", label: "Matches", icon: Inbox },
  { href: "/leads", label: "Leads", icon: Telescope },
  { href: "/hn", label: "Hacker News", icon: Newspaper },
  { href: "/targets", label: "Targets", icon: Crosshair },
  { href: "/search-profiles", label: "Search profiles", icon: SlidersHorizontal },
  { href: "/resume", label: "Resume", icon: FileText },
  { href: "/profile", label: "Profile", icon: UserRound },
  { href: "/applications", label: "Applications", icon: Send },
  { href: "/health", label: "Sync health", icon: Activity },
];

export function Navbar() {
  const pathname = usePathname();
  return (
    <nav className="sticky top-0 z-50 border-b bg-background/85 backdrop-blur-md supports-[backdrop-filter]:bg-background/70">
      <div className="mx-auto flex h-14 max-w-[1680px] items-center justify-between gap-4 px-6">
        <Link href="/companies" className="shrink-0 whitespace-nowrap font-serif text-lg font-semibold tracking-tight">
          Job Search
        </Link>
        <div className="-mb-px flex h-full items-stretch gap-1 overflow-x-auto [scrollbar-width:none]">
          {LINKS.map(({ href, label, icon: Icon }) => {
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-sm md:px-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
                  active
                    ? "border-primary font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span className="hidden md:inline">{label}</span>
                <span className="sr-only md:hidden">{label}</span>
              </Link>
            );
          })}
          <div className="flex items-center pl-1">
            <ThemeToggle />
          </div>
        </div>
      </div>
    </nav>
  );
}
