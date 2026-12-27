import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Bot,
  CheckCircle2,
  GitBranch,
  MessageSquare,
  PackageCheck,
  ShieldCheck,
  Truck,
  UserCheck,
} from "lucide-react";
import { Button } from "../../components/ui";

const PROBLEMS = [
  {
    title: "Failed delivery attempts",
    detail: "First-attempt COD and doorstep failures stall in carrier hubs without timely resolution.",
  },
  {
    title: "Customer unavailability",
    detail: "Generic missed-delivery alerts fail to capture when the buyer is actually home.",
  },
  {
    title: "Incorrect addresses",
    detail: "Incomplete landmarks and wrong pincodes trigger repeat failures until corrected.",
  },
  {
    title: "COD readiness issues",
    detail: "Cash unavailability at the doorstep turns deliverable orders into costly returns.",
  },
  {
    title: "Delivery preference changes",
    detail: "Customers reply in English, Hindi, Hinglish, or Tamil with shifting dates and slots.",
  },
  {
    title: "Avoidable RTO",
    detail: "Unresolved non-delivery events escalate into expensive Return-to-Origin shipments.",
  },
];

const HOW_IT_WORKS = [
  {
    step: "01",
    title: "Detect failed delivery",
    detail: "Ingest NDR events from your TMS with full attempt, reason, and brand context.",
  },
  {
    step: "02",
    title: "Understand customer intent",
    detail: "Multilingual AI interprets dates, slots, address corrections, prepaid switches, and refusals.",
  },
  {
    step: "03",
    title: "Execute permitted recovery action",
    detail: "Deterministic policies validate every rule before dispatching idempotent TMS updates.",
  },
  {
    step: "04",
    title: "Monitor verified outcome",
    detail: "Track shipment timelines, human takeovers, and verified delivery outcomes in one console.",
  },
];

const CAPABILITIES = [
  {
    icon: AlertTriangle,
    title: "NDR intelligence",
    detail: "Classify failure reasons and prioritize open exceptions across brands and attempts.",
  },
  {
    icon: MessageSquare,
    title: "Customer communication",
    detail: "Web-based conversational recovery supporting English, Hindi, Hinglish, and Tamil.",
  },
  {
    icon: Bot,
    title: "AI-assisted intent understanding",
    detail: "Structured extraction of dates, slots, landmarks, pincodes, and payment preferences.",
  },
  {
    icon: ShieldCheck,
    title: "Deterministic policy enforcement",
    detail: "Strict validation for Sunday rules, date windows, pincodes, brand permissions, and STOP.",
  },
  {
    icon: Truck,
    title: "TMS integration",
    detail: "Idempotent write-backs with retries, timeout reconciliation, and safe unknown-state handling.",
  },
  {
    icon: UserCheck,
    title: "Human takeover",
    detail: "Seamless escalation queue with full conversation context and explicit AI resumption.",
  },
  {
    icon: PackageCheck,
    title: "Shipment monitoring",
    detail: "End-to-end event timelines linking NDRs, messages, policies, and TMS operations.",
  },
  {
    icon: BarChart3,
    title: "Operational analytics",
    detail: "Honest reporting that separates scheduled reattempts from verified physical deliveries.",
  },
];

export function LandingPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  return (
    <div className="bg-[#060b16] text-slate-100">
      {/* Hero Section */}
      <section className="border-b border-slate-800/80 py-16 sm:py-24">
        <div className="mx-auto grid max-w-7xl items-center gap-12 px-4 sm:px-6 lg:grid-cols-12">
          <div className="lg:col-span-6">
            <p className="inline-flex items-center gap-2 rounded-full border border-blue-500/30 bg-blue-950/50 px-3 py-1 text-xs font-medium text-cyan-300">
              <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
              Autonomous Delivery Recovery Platform
            </p>
            <h1 className="mt-5 text-3xl font-semibold tracking-tight text-white sm:text-5xl sm:leading-tight">
              Every failed delivery deserves a second chance.
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-300">
              ReRoutePilot helps logistics teams recover failed deliveries through intelligent
              customer conversations, policy-driven automation, and connected shipment operations.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Button
                variant="darkPrimary"
                size="lg"
                onClick={() => onNavigate("/demo")}
              >
                Experience the Product
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                variant="darkSecondary"
                size="lg"
                onClick={() => onNavigate("/ops")}
              >
                Explore Operations
              </Button>
              <a
                href="/playground"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate("/playground");
                }}
                className="px-2 py-2 text-xs font-medium text-slate-400 hover:text-cyan-300"
              >
                Open Testing Playground →
              </a>
            </div>
          </div>

          {/* Real Workflow Preview Panel */}
          <div className="lg:col-span-6">
            <div className="rounded-xl border border-slate-800 bg-[#0a1122] p-5 shadow-2xl">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3.5">
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wider text-cyan-400">
                    Live Recovery Flow
                  </p>
                  <p className="mt-0.5 text-sm font-semibold text-white">
                    AWB-948201 · Customer Not Reachable
                  </p>
                </div>
                <span className="rounded-md border border-blue-500/30 bg-blue-950/60 px-2.5 py-1 text-[11px] font-medium text-blue-300">
                  Attempt #1 · COD
                </span>
              </div>

              <div className="mt-4 space-y-3 text-xs">
                <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                  <p className="font-medium text-slate-400">1. Customer message (Hinglish)</p>
                  <p className="mt-1 text-slate-100">
                    &ldquo;Kal shaam 5 baje ke baad bhejo, aaj office me hoon.&rdquo;
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                    <p className="font-medium text-slate-400">2. What the customer requested</p>
                    <p className="mt-1 font-medium text-cyan-300">
                      Reattempt · Tomorrow · Evening slot
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                    <p className="font-medium text-slate-400">3. Backend policy check</p>
                    <p className="mt-1 flex items-center gap-1.5 font-medium text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Valid slot &amp; customer confirmed
                    </p>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-900/90 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-300">4. Idempotent TMS Update</span>
                    <span className="rounded bg-emerald-950 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                      Reattempt Scheduled
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Awaiting carrier delivery confirmation before counting as verified delivery.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Problem Section */}
      <section id="product" className="border-b border-slate-800/80 py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-cyan-400">
              The Operational Problem
            </p>
            <h2 className="mt-2 text-2xl font-semibold text-white sm:text-3xl">
              Why first-attempt failures become expensive returns
            </h2>
          </div>

          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {PROBLEMS.map((item) => (
              <div
                key={item.title}
                className="rounded-lg border border-slate-800 bg-[#0a1122] p-5"
              >
                <h3 className="text-sm font-semibold text-white">{item.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{item.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section id="how-it-works" className="border-b border-slate-800/80 py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-cyan-400">
              How It Works
            </p>
            <h2 className="mt-2 text-2xl font-semibold text-white sm:text-3xl">
              Four controlled stages from failed attempt to verified outcome
            </h2>
          </div>

          <div className="mt-10 grid gap-4 md:grid-cols-4">
            {HOW_IT_WORKS.map((stage) => (
              <div
                key={stage.step}
                className="rounded-lg border border-slate-800 bg-[#0a1122] p-5"
              >
                <span className="text-xs font-semibold tabular-nums text-blue-400">
                  {stage.step}
                </span>
                <h3 className="mt-2 text-sm font-semibold text-white">{stage.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{stage.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Capabilities */}
      <section id="capabilities" className="border-b border-slate-800/80 py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-cyan-400">
              Capabilities
            </p>
            <h2 className="mt-2 text-2xl font-semibold text-white sm:text-3xl">
              Built for production logistics workflows
            </h2>
          </div>

          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {CAPABILITIES.map((cap) => {
              const Icon = cap.icon;
              return (
                <div
                  key={cap.title}
                  className="rounded-lg border border-slate-800 bg-[#0a1122] p-5"
                >
                  <Icon className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                  <h3 className="mt-3 text-sm font-semibold text-white">{cap.title}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{cap.detail}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-6 rounded-xl border border-slate-800 bg-[#0a1122] px-6 py-10 sm:px-10">
            <div>
              <h2 className="text-2xl font-semibold text-white">See ReRoutePilot in action.</h2>
              <p className="mt-2 max-w-xl text-sm text-slate-300">
                Walk through the 7-stage delivery recovery journey with real backend policies,
                multilingual customer chat, and transparent execution logs.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="darkPrimary" size="lg" onClick={() => onNavigate("/demo")}>
                Start Guided Demo
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button variant="darkSecondary" size="lg" onClick={() => onNavigate("/ops")}>
                Open Operations Console
              </Button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
