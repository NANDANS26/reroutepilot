export interface RouteMatch {
  pathname: string;
  search: string;
  hash: string;
  params: Record<string, string>;
}

export function matchRoutePattern(pattern: string, pathname: string): Record<string, string> | null {
  const cleanPattern = pattern === "/" ? "/" : pattern.replace(/\/+$/, "");
  const cleanPath = pathname === "/" ? "/" : pathname.replace(/\/+$/, "");

  const patternParts = cleanPattern.split("/").filter(Boolean);
  const pathParts = cleanPath.split("/").filter(Boolean);

  if (patternParts.length !== pathParts.length) {
    return null;
  }

  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i += 1) {
    const pat = patternParts[i];
    const val = pathParts[i];
    if (pat.startsWith(":")) {
      params[pat.slice(1)] = decodeURIComponent(val);
    } else if (pat !== val) {
      return null;
    }
  }
  return params;
}

export function getQueryParam(search: string, key: string): string | null {
  const qs = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return qs.get(key);
}

export function buildUrlWithQuery(
  pathname: string,
  params: Record<string, string | number | undefined | null>
): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      qs.set(k, String(v));
    }
  }
  const str = qs.toString();
  return str ? `${pathname}?${str}` : pathname;
}
