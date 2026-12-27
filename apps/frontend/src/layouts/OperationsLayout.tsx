import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  AlertTriangle,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Route,
  Search,
  Settings,
  UserCheck,
  X,
} from "lucide-react";
import { useOpsAuth } from "../app/OpsAuthContext";
import { Breadcrumbs, type BreadcrumbItem } from "../components/ui/Breadcrumbs";
import { fetchOpsShipments } from "../services/opsApi";
import type { OpsShipmentListItem } from "../types/ops";
import { OpsLoginView } from "../pages/operations/OpsLoginView";

interface NavItem {
  label: string;
  path: string;
  icon: typeof LayoutDashboard;
  matchPrefix?: string;
}

interface NavGroup {
  heading: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    heading: "WORKSPACE",
    items: [
      { label: "Overview", path: "/ops", icon: LayoutDashboard },
      { label: "NDR Queue", path: "/ops/ndr", icon: AlertTriangle },
      { label: "Shipments", path: "/ops/shipments", icon: Package, matchPrefix: "/ops/shipments" },
      {
        label: "Conversations",
        path: "/ops/conversations",
        icon: MessageSquare,
        matchPrefix: "/ops/conversations",
      },
      {
        label: "Human Takeovers",
        path: "/ops/takeovers",
        icon: UserCheck,
        matchPrefix: "/ops/takeovers",
      },
    ],
  },
  {
    heading: "TOOLS",
    items: [
      { label: "Testing Lab", path: "/ops/testing", icon: FlaskConical },
      { label: "Settings", path: "/ops/settings", icon: Settings },
    ],
  },
];

export function OperationsLayout({
  currentPath,
  title,
  breadcrumbs,
  onNavigate,
  children,
}: {
  currentPath: string;
  title: string;
  breadcrumbs: BreadcrumbItem[];
  onNavigate: (path: string) => void;
  children: ReactNode;
}) {
  const { auth, setAuth, brands, selectedBrandId, setSelectedBrandId } = useOpsAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<OpsShipmentListItem[]>([]);

  useEffect(() => {
    setMobileOpen(false);
  }, [currentPath]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!auth || trimmed.length < 2) {
      setSearchResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetchOpsShipments(auth.token, {
          brandId: selectedBrandId || undefined,
          search: trimmed,
          page: 1,
          pageSize: 6,
        });
        if (!cancelled) {
          setSearchResults(res.items ?? []);
        }
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [auth, searchQuery, selectedBrandId]);

  if (!auth) {
    return <OpsLoginView onNavigate={onNavigate} />;
  }

  const isItemActive = (item: NavItem) => {
    if (item.path === "/ops") return currentPath === "/ops";
    if (item.matchPrefix) return currentPath.startsWith(item.matchPrefix);
    return currentPath === item.path;
  };

  const renderNav = (isMobile = false) => (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            onNavigate("/");
          }}
          className="flex items-center gap-2.5 min-w-0"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Route className="h-4 w-4" aria-hidden="true" />
          </span>
          {(!collapsed || isMobile) && (
            <div className="min-w-0">
              <span className="block truncate text-sm font-semibold text-slate-900">
                ReRoutePilot
              </span>
              <span className="block truncate text-[11px] text-slate-500">Operations</span>
            </div>
          )}
        </a>
        {isMobile ? (
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation menu"
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="hidden rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 lg:inline-flex"
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        )}
      </div>

      <nav aria-label="Operations navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {NAV_GROUPS.map((group) => (
          <div key={group.heading}>
            {(!collapsed || isMobile) && (
              <p className="mb-1.5 px-2.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                {group.heading}
              </p>
            )}
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = isItemActive(item);
                return (
                  <li key={item.path}>
                    <a
                      href={item.path}
                      onClick={(e) => {
                        e.preventDefault();
                        onNavigate(item.path);
                      }}
                      title={collapsed && !isMobile ? item.label : undefined}
                      aria-current={active ? "page" : undefined}
                      className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                        active
                          ? "bg-blue-50 text-blue-700"
                          : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          active ? "text-blue-600" : "text-slate-400"
                        }`}
                        aria-hidden="true"
                      />
                      {(!collapsed || isMobile) && <span className="truncate">{item.label}</span>}
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-slate-200 p-3">
        <a
          href="/demo"
          onClick={(e) => {
            e.preventDefault();
            onNavigate("/demo");
          }}
          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
        >
          <Activity className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
          {(!collapsed || isMobile) && <span>Guided Product Demo</span>}
        </a>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden shrink-0 border-r border-slate-200 bg-white lg:block transition-all ${
          collapsed ? "w-16" : "w-60"
        }`}
      >
        {renderNav(false)}
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-64 bg-white shadow-xl">{renderNav(true)}</aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                aria-label="Open navigation menu"
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>
              <div className="min-w-0">
                <Breadcrumbs items={breadcrumbs} onNavigate={onNavigate} />
                <h1 className="mt-0.5 truncate text-base font-semibold text-slate-900">{title}</h1>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              {/* Global AWB Search */}
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Global shipment AWB search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && searchResults[0]) {
                      const target = searchResults[0].awb;
                      setSearchQuery("");
                      setSearchResults([]);
                      onNavigate(`/ops/shipments/${encodeURIComponent(target)}`);
                    }
                  }}
                  placeholder="Search AWB..."
                  className="w-40 rounded-lg border border-slate-300 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none sm:w-52"
                />
                {(searching || searchResults.length > 0) && searchQuery.trim().length >= 2 && (
                  <div className="absolute right-0 z-30 mt-1 w-72 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg">
                    {searching ? (
                      <p className="px-2.5 py-2 text-xs text-slate-500">Searching shipments...</p>
                    ) : (
                      searchResults.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setSearchQuery("");
                            setSearchResults([]);
                            onNavigate(`/ops/shipments/${encodeURIComponent(item.awb)}`);
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs hover:bg-slate-100"
                        >
                          <span className="font-mono font-semibold text-slate-900">
                            {item.awb}
                          </span>
                          <span className="truncate text-slate-500">{item.brandName}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Brand Scope Filter */}
              <select
                aria-label="Filter by brand"
                value={selectedBrandId}
                onChange={(e) => setSelectedBrandId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
              >
                <option value="">All authorized brands</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>

              {/* Operator Session */}
              <div className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 sm:flex">
                <span className="font-medium text-slate-800">{auth.operator.displayName}</span>
                {auth.operator.isDevSession && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                    Dev
                  </span>
                )}
              </div>

              <button
                type="button"
                aria-label="Sign Out"
                onClick={() => setAuth(null)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
