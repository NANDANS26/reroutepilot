import { useCallback, useEffect, useRef, useState } from "react";
import { OpsAuthProvider } from "./app/OpsAuthContext";
import { matchRoutePattern } from "./app/router";
import { Button } from "./components/ui";
import { OperationsLayout } from "./layouts/OperationsLayout";
import { PublicLayout } from "./layouts/PublicLayout";
import { GuidedDemoPage } from "./pages/demo/GuidedDemoPage";
import { PlaygroundPage } from "./pages/demo/PlaygroundPage";
import { OpsAnalyticsPage } from "./pages/operations/OpsAnalyticsPage";
import { OpsConversationsPage } from "./pages/operations/OpsConversationsPage";
import { OpsNdrQueuePage } from "./pages/operations/OpsNdrQueuePage";
import { OpsOverviewPage } from "./pages/operations/OpsOverviewPage";
import { OpsSettingsPage } from "./pages/operations/OpsSettingsPage";
import { OpsShipmentDetailPage } from "./pages/operations/OpsShipmentDetailPage";
import { OpsShipmentsPage } from "./pages/operations/OpsShipmentsPage";
import { OpsTakeoverDetailPage } from "./pages/operations/OpsTakeoverDetailPage";
import { OpsTakeoversPage } from "./pages/operations/OpsTakeoversPage";
import { OpsTestingPage } from "./pages/operations/OpsTestingPage";
import { CustomerChatPage } from "./pages/public/CustomerChatPage";
import { LandingPage } from "./pages/public/LandingPage";

function hasCustomerChatFragment(): boolean {
  if (typeof window === "undefined") return false;
  return window.location.hash.includes("c=") && window.location.hash.includes("t=");
}

function resetDocumentScroll(): void {
  if (typeof window === "undefined") return;
  if (typeof window.scrollTo === "function") {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }
  if (typeof document !== "undefined") {
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }
}

export function App() {
  return (
    <OpsAuthProvider>
      <AppRoutes />
    </OpsAuthProvider>
  );
}

function AppRoutes() {
  const [locationPath, setLocationPath] = useState<string>(() =>
    typeof window !== "undefined"
      ? `${window.location.pathname}${window.location.search}`
      : "/"
  );

  useEffect(() => {
    const onPopState = () => {
      setLocationPath(`${window.location.pathname}${window.location.search}`);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = useCallback((nextPath: string) => {
    if (typeof window !== "undefined") {
      window.history.pushState(null, "", nextPath);
      const [pathPart] = nextPath.split("#");
      setLocationPath(pathPart || "/");
    }
  }, []);

  const pathname = locationPath.split("?")[0] || "/";
  const prevPathnameRef = useRef<string>(pathname);

  useEffect(() => {
    if (prevPathnameRef.current !== pathname) {
      prevPathnameRef.current = pathname;
      resetDocumentScroll();
    }
  }, [pathname]);

  // Customer Chat: /chat or /#c=...&t=... inside unified PublicLayout
  if (pathname === "/chat" || (pathname === "/" && hasCustomerChatFragment())) {
    return (
      <PublicLayout currentPath="/chat" onNavigate={navigate}>
        <CustomerChatPage onNavigate={navigate} />
      </PublicLayout>
    );
  }

  // Operations Workspace (/ops/*)
  if (pathname === "/ops" || pathname.startsWith("/ops/")) {
    const shipmentMatch = matchRoutePattern("/ops/shipments/:awb", pathname);
    const conversationMatch = matchRoutePattern("/ops/conversations/:id", pathname);
    const takeoverMatch = matchRoutePattern("/ops/takeovers/:id", pathname);

    let title = "Operations Overview";
    let breadcrumbs = [{ label: "Operations", href: "/ops" }, { label: "Overview" }];
    let content = <OpsOverviewPage onNavigate={navigate} />;

    if (pathname === "/ops") {
      // default above
    } else if (pathname === "/ops/ndr") {
      title = "NDR Queue";
      breadcrumbs = [{ label: "Operations", href: "/ops" }, { label: "NDR Queue" }];
      content = <OpsNdrQueuePage onNavigate={navigate} />;
    } else if (pathname === "/ops/shipments") {
      title = "Shipments";
      breadcrumbs = [{ label: "Operations", href: "/ops" }, { label: "Shipments" }];
      content = <OpsShipmentsPage onNavigate={navigate} />;
    } else if (shipmentMatch) {
      title = `Shipment ${shipmentMatch.awb}`;
      breadcrumbs = [
        { label: "Operations", href: "/ops" },
        { label: "Shipments", href: "/ops/shipments" },
        { label: shipmentMatch.awb },
      ];
      content = <OpsShipmentDetailPage awb={shipmentMatch.awb} onNavigate={navigate} />;
    } else if (pathname === "/ops/conversations") {
      title = "Conversations";
      breadcrumbs = [{ label: "Operations", href: "/ops" }, { label: "Conversations" }];
      content = <OpsConversationsPage onNavigate={navigate} />;
    } else if (conversationMatch) {
      title = "Conversation Detail";
      breadcrumbs = [
        { label: "Operations", href: "/ops" },
        { label: "Conversations", href: "/ops/conversations" },
        { label: conversationMatch.id.slice(0, 10) },
      ];
      content = (
        <OpsConversationsPage
          selectedConversationId={conversationMatch.id}
          onNavigate={navigate}
        />
      );
    } else if (pathname === "/ops/takeovers") {
      title = "Human Takeovers";
      breadcrumbs = [{ label: "Operations", href: "/ops" }, { label: "Human Takeovers" }];
      content = <OpsTakeoversPage onNavigate={navigate} />;
    } else if (takeoverMatch) {
      title = "Takeover Case";
      breadcrumbs = [
        { label: "Operations", href: "/ops" },
        { label: "Human Takeovers", href: "/ops/takeovers" },
        { label: takeoverMatch.id.slice(0, 10) },
      ];
      content = <OpsTakeoverDetailPage takeoverId={takeoverMatch.id} onNavigate={navigate} />;
    } else if (pathname === "/ops/analytics") {
      title = "Analytics";
      breadcrumbs = [{ label: "Operations", href: "/ops" }, { label: "Analytics" }];
      content = <OpsAnalyticsPage />;
    } else if (pathname === "/ops/testing") {
      title = "Testing Lab";
      breadcrumbs = [{ label: "Operations", href: "/ops" }, { label: "Testing Lab" }];
      content = <OpsTestingPage />;
    } else if (pathname === "/ops/settings") {
      title = "Settings & Brand Configuration";
      breadcrumbs = [{ label: "Operations", href: "/ops" }, { label: "Settings" }];
      content = <OpsSettingsPage />;
    } else {
      title = "Operations Route Not Found";
      breadcrumbs = [{ label: "Operations", href: "/ops" }, { label: "404" }];
      content = (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center">
          <h2 className="text-base font-semibold text-slate-900">404 — Route Not Found</h2>
          <p className="mt-1 text-xs text-slate-500">
            No operations workspace exists at <code>{pathname}</code>.
          </p>
          <div className="mt-4">
            <Button size="sm" onClick={() => navigate("/ops")}>
              Return to Operations Overview
            </Button>
          </div>
        </div>
      );
    }

    return (
      <OperationsLayout
        currentPath={pathname}
        title={title}
        breadcrumbs={breadcrumbs}
        onNavigate={navigate}
      >
        {content}
      </OperationsLayout>
    );
  }

  // Public & Demo Routes
  if (pathname === "/") {
    return (
      <PublicLayout currentPath={pathname} onNavigate={navigate}>
        <LandingPage onNavigate={navigate} />
      </PublicLayout>
    );
  }

  if (pathname === "/demo") {
    return (
      <PublicLayout currentPath={pathname} onNavigate={navigate}>
        <GuidedDemoPage onNavigate={navigate} />
      </PublicLayout>
    );
  }

  if (pathname === "/playground") {
    return (
      <PublicLayout currentPath={pathname} onNavigate={navigate}>
        <PlaygroundPage />
      </PublicLayout>
    );
  }

  return (
    <PublicLayout currentPath={pathname} onNavigate={navigate}>
      <div className="mx-auto max-w-2xl px-4 py-20 text-center">
        <h1 className="text-2xl font-semibold text-white">404 — Page Not Found</h1>
        <p className="mt-2 text-sm text-slate-400">
          The route <code className="text-slate-200">{pathname}</code> does not exist.
        </p>
        <div className="mt-6 flex justify-center gap-3">
          <Button variant="darkPrimary" onClick={() => navigate("/")}>
            Return to ReRoutePilot Overview
          </Button>
          <Button variant="darkSecondary" onClick={() => navigate("/ops")}>
            Open Operations Console
          </Button>
        </div>
      </div>
    </PublicLayout>
  );
}
