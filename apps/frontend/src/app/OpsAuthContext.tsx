import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiClientError } from "../services/api";
import { fetchOpsBrands } from "../services/opsApi";
import type { OpsBrandOption, OpsOperatorSession } from "../types/ops";

export interface OpsAuthState {
  token: string;
  operator: OpsOperatorSession;
}

const OPS_AUTH_STORAGE_KEY = "reroutepilot_ops_auth_v1";

function readStoredOpsAuth(): OpsAuthState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(OPS_AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as OpsAuthState).token === "string" &&
      (parsed as OpsAuthState).token.length > 0 &&
      typeof (parsed as OpsAuthState).operator === "object" &&
      (parsed as OpsAuthState).operator !== null &&
      typeof (parsed as OpsAuthState).operator.operatorId === "string"
    ) {
      return parsed as OpsAuthState;
    }
    window.sessionStorage.removeItem(OPS_AUTH_STORAGE_KEY);
    return null;
  } catch {
    return null;
  }
}

function writeStoredOpsAuth(next: OpsAuthState | null): void {
  if (typeof window === "undefined") return;
  try {
    if (next) {
      window.sessionStorage.setItem(OPS_AUTH_STORAGE_KEY, JSON.stringify(next));
    } else {
      window.sessionStorage.removeItem(OPS_AUTH_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted browser environments.
  }
}

interface OpsAuthContextValue {
  auth: OpsAuthState | null;
  setAuth: (next: OpsAuthState | null) => void;
  expireSession: (message?: string) => void;
  sessionExpiredMessage: string | null;
  clearSessionExpiredMessage: () => void;
  brands: OpsBrandOption[];
  setBrands: (brands: OpsBrandOption[]) => void;
  selectedBrandId: string;
  setSelectedBrandId: (brandId: string) => void;
}

const OpsAuthContext = createContext<OpsAuthContextValue | null>(null);

export function OpsAuthProvider({ children }: { children: ReactNode }) {
  const [auth, setAuthState] = useState<OpsAuthState | null>(() => readStoredOpsAuth());
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);
  const [brands, setBrands] = useState<OpsBrandOption[]>([]);
  const [selectedBrandId, setSelectedBrandId] = useState<string>("");

  const setAuth = useCallback((next: OpsAuthState | null) => {
    setAuthState(next);
    writeStoredOpsAuth(next);
    if (next) {
      setSessionExpiredMessage(null);
    } else {
      setBrands([]);
      setSelectedBrandId("");
    }
  }, []);

  const expireSession = useCallback((message?: string) => {
    setAuthState(null);
    writeStoredOpsAuth(null);
    setBrands([]);
    setSelectedBrandId("");
    setSessionExpiredMessage(
      message ?? "Your operations session has expired or is no longer valid. Please sign in again."
    );
  }, []);

  const clearSessionExpiredMessage = useCallback(() => {
    setSessionExpiredMessage(null);
  }, []);

  // Re-hydrate authorized brands when a session is restored from sessionStorage after reload.
  useEffect(() => {
    if (!auth || brands.length > 0) return;
    let cancelled = false;
    void fetchOpsBrands(auth.token)
      .then((res) => {
        if (!cancelled) {
          setBrands(res.brands);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.statusCode === 401) {
          expireSession("Your operations session has expired. Please sign in again.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [auth, brands.length, expireSession]);

  return (
    <OpsAuthContext.Provider
      value={{
        auth,
        setAuth,
        expireSession,
        sessionExpiredMessage,
        clearSessionExpiredMessage,
        brands,
        setBrands,
        selectedBrandId,
        setSelectedBrandId,
      }}
    >
      {children}
    </OpsAuthContext.Provider>
  );
}

export function useOpsAuth(): OpsAuthContextValue {
  const ctx = useContext(OpsAuthContext);
  if (!ctx) {
    throw new Error("useOpsAuth must be used within OpsAuthProvider");
  }
  return ctx;
}
