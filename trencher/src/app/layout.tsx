import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'Trencher — social-first meme coin discovery',
  description:
    'Finds cultural memes before Crypto Twitter tokenizes them, and shows exactly which data is measured and which is missing.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: '#08090c',
  colorScheme: 'dark',
};

const NAV = [
  { href: '/', label: 'Board' },
  { href: '/arbitrage', label: 'Spreads' },
  { href: '/providers', label: 'Providers' },
];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh">
        <header className="sticky top-0 z-10 border-b border-line bg-bg/95 backdrop-blur">
          <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
            <Link href="/" className="flex items-baseline gap-2">
              <span className="text-[15px] font-bold tracking-tight text-accent">trencher</span>
              <span className="hidden text-dim sm:inline">
                culture before the ticker
              </span>
            </Link>
            <nav aria-label="Main" className="flex items-center gap-4">
              {NAV.map((entry) => (
                <Link key={entry.href} href={entry.href} className="text-muted hover:text-accent">
                  {entry.label}
                </Link>
              ))}
            </nav>
            <a
              href="/api/dashboard"
              className="ml-auto text-dim hover:text-accent"
              title="Raw JSON for everything on screen"
            >
              /api
            </a>
          </div>
        </header>
        <main className="mx-auto max-w-[1400px] px-4 py-5">{children}</main>
        <footer className="mx-auto max-w-[1400px] px-4 pb-10 pt-4 text-dim">
          Read-only research console. Model-estimated numbers are labelled
          <span className="mx-1 rounded border border-early px-1 text-early">est</span>
          and nothing here places a trade.
        </footer>
      </body>
    </html>
  );
}
