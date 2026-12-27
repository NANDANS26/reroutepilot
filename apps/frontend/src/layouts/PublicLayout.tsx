import { useState, type ReactNode } from "react";
import { Menu, Route, X } from "lucide-react";

export function PublicLayout({
  currentPath,
  onNavigate,
  children,
}: {
  currentPath: string;
  onNavigate: (path: string) => void;
  children: ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLink = (path: string) => {
    setMobileOpen(false);
    if (path.startsWith("/#")) {
      const hashId = path.slice(2);
      if (currentPath !== "/") {
        onNavigate("/");
        setTimeout(() => {
          document.getElementById(hashId)?.scrollIntoView({ behavior: "smooth" });
        }, 50);
      } else {
        document.getElementById(hashId)?.scrollIntoView({ behavior: "smooth" });
      }
      return;
    }
    onNavigate(path);
  };

  return (
    <div className="min-h-screen bg-[#060b16] text-slate-100 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#060b16]/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              handleLink("/");
            }}
            className="flex items-center gap-2.5 text-left"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white shadow-xs">
              <Route className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <span className="block text-sm font-semibold tracking-tight text-white">
                ReRoutePilot
              </span>
              <span className="block text-[10px] text-slate-400">
                Autonomous Delivery Recovery
              </span>
            </div>
          </a>

          <nav aria-label="Public navigation" className="hidden items-center gap-6 text-xs md:flex">
            <a
              href="/#product"
              onClick={(e) => {
                e.preventDefault();
                handleLink("/#product");
              }}
              className="font-medium text-slate-300 transition-colors hover:text-white"
            >
              Product
            </a>
            <a
              href="/#how-it-works"
              onClick={(e) => {
                e.preventDefault();
                handleLink("/#how-it-works");
              }}
              className="font-medium text-slate-300 transition-colors hover:text-white"
            >
              How it works
            </a>
            <a
              href="/#capabilities"
              onClick={(e) => {
                e.preventDefault();
                handleLink("/#capabilities");
              }}
              className="font-medium text-slate-300 transition-colors hover:text-white"
            >
              Capabilities
            </a>
            <a
              href="/demo"
              onClick={(e) => {
                e.preventDefault();
                handleLink("/demo");
              }}
              className={`font-medium transition-colors ${
                currentPath.startsWith("/demo")
                  ? "text-cyan-400"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              Start Demo
            </a>
            <a
              href="/ops"
              onClick={(e) => {
                e.preventDefault();
                handleLink("/ops");
              }}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-white transition-colors hover:border-slate-600 hover:bg-slate-800"
            >
              Operations Console
            </a>
          </nav>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileOpen}
            className="rounded-lg border border-slate-800 p-2 text-slate-300 hover:bg-slate-900 md:hidden"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>

        {mobileOpen && (
          <nav
            aria-label="Mobile navigation"
            className="border-t border-slate-800 bg-[#0a1122] px-4 py-3 space-y-2 text-xs md:hidden"
          >
            <button
              type="button"
              onClick={() => handleLink("/#product")}
              className="block w-full rounded-lg px-3 py-2 text-left font-medium text-slate-200 hover:bg-slate-800"
            >
              Product
            </button>
            <button
              type="button"
              onClick={() => handleLink("/#how-it-works")}
              className="block w-full rounded-lg px-3 py-2 text-left font-medium text-slate-200 hover:bg-slate-800"
            >
              How it works
            </button>
            <button
              type="button"
              onClick={() => handleLink("/#capabilities")}
              className="block w-full rounded-lg px-3 py-2 text-left font-medium text-slate-200 hover:bg-slate-800"
            >
              Capabilities
            </button>
            <button
              type="button"
              onClick={() => handleLink("/demo")}
              className="block w-full rounded-lg bg-blue-600 px-3 py-2 text-left font-medium text-white"
            >
              Start Demo
            </button>
            <button
              type="button"
              onClick={() => handleLink("/ops")}
              className="block w-full rounded-lg border border-slate-700 px-3 py-2 text-left font-medium text-slate-200"
            >
              Operations Console
            </button>
          </nav>
        )}
      </header>

      <main className="flex-1">{children}</main>

      <footer className="border-t border-slate-800/80 bg-[#060b16] py-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 text-xs text-slate-400 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-200">ReRoutePilot</span>
            <span>·</span>
            <span>Every delivery deserves a second route.</span>
          </div>
          <div className="flex items-center gap-5">
            <a
              href="/demo"
              onClick={(e) => {
                e.preventDefault();
                handleLink("/demo");
              }}
              className="hover:text-white"
            >
              Guided Demo
            </a>
            <a
              href="/playground"
              onClick={(e) => {
                e.preventDefault();
                handleLink("/playground");
              }}
              className="hover:text-white"
            >
              Customer Playground
            </a>
            <a
              href="/ops"
              onClick={(e) => {
                e.preventDefault();
                handleLink("/ops");
              }}
              className="hover:text-white"
            >
              Operations Console
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
