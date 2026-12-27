import { TmsValidationError } from "./tms.errors";
import type { TmsNdrPageResponse, TmsPaginationResult } from "./tms.types";

export interface PaginationOptions {
  startPage?: number;
  perPage?: number;
  maxPages?: number;
}

const DEFAULT_START_PAGE = 1;
const DEFAULT_PER_PAGE = 50;
const DEFAULT_MAX_PAGES = 100;

/**
 * Fetches paginated NDR pages using the documented TMS contract:
 *   GET /v1/ndr?status=open|closed&page=<n>&per_page=50
 *   Terminates when `next_page` is null.
 *
 * Safeguards:
 * - Detects empty pages.
 * - Rejects malformed `next_page` metadata.
 * - Prevents infinite loops via visited page tracking and maxPages cap.
 * - Preserves already-fetched items if a later page fails.
 */
export async function fetchAllPages<T>(
  fetchPage: (page: number, perPage: number) => Promise<{
    items: T[];
    nextPage: number | null;
  }>,
  options: PaginationOptions = {}
): Promise<TmsPaginationResult<T>> {
  const startPage = options.startPage ?? DEFAULT_START_PAGE;
  const perPage = options.perPage ?? DEFAULT_PER_PAGE;
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;

  const items: T[] = [];
  const visitedPages = new Set<number>();
  let currentPage: number | null = startPage;
  let pagesFetched = 0;

  while (currentPage !== null) {
    if (pagesFetched >= maxPages) {
      return {
        items,
        pagesFetched,
        nextPage: currentPage,
        completed: false,
        error: new TmsValidationError(
          `TMS pagination stopped after reaching maxPages limit (${maxPages}).`
        ),
      };
    }

    if (visitedPages.has(currentPage)) {
      return {
        items,
        pagesFetched,
        nextPage: currentPage,
        completed: false,
        error: new TmsValidationError(
          `TMS pagination loop detected: page ${currentPage} was already visited.`
        ),
      };
    }

    visitedPages.add(currentPage);

    let pageResult: { items: T[]; nextPage: number | null };
    try {
      pageResult = await fetchPage(currentPage, perPage);
    } catch (error) {
      return {
        items,
        pagesFetched,
        nextPage: currentPage,
        completed: false,
        error: error instanceof Error ? error : new Error(String(error)),
      };
    }

    pagesFetched += 1;

    if (!Array.isArray(pageResult.items)) {
      return {
        items,
        pagesFetched,
        nextPage: currentPage,
        completed: false,
        error: new TmsValidationError("Malformed TMS pagination payload: items must be an array."),
      };
    }

    items.push(...pageResult.items);

    const nextPage = pageResult.nextPage;
    if (nextPage === null) {
      return {
        items,
        pagesFetched,
        nextPage: null,
        completed: true,
      };
    }

    if (typeof nextPage !== "number" || !Number.isInteger(nextPage) || nextPage < 1) {
      return {
        items,
        pagesFetched,
        nextPage: null,
        completed: false,
        error: new TmsValidationError(
          "Malformed TMS pagination metadata: next_page must be a positive integer or null."
        ),
      };
    }

    // Stop cleanly if TMS returns an empty page with no meaningful continuation.
    if (pageResult.items.length === 0) {
      return {
        items,
        pagesFetched,
        nextPage: null,
        completed: true,
      };
    }

    currentPage = nextPage;
  }

  return {
    items,
    pagesFetched,
    nextPage: null,
    completed: true,
  };
}

export function parseNdrPagePayload(
  raw: unknown,
  fallbackPage: number,
  fallbackPerPage: number
): TmsNdrPageResponse {
  if (!raw || typeof raw !== "object") {
    throw new TmsValidationError("Malformed TMS NDR response: expected JSON object.");
  }

  const record = raw as Record<string, unknown>;
  const rawItems =
    Array.isArray(record.items)
      ? record.items
      : Array.isArray(record.data)
        ? record.data
        : Array.isArray(record.ndrs)
          ? record.ndrs
          : null;

  if (!rawItems) {
    throw new TmsValidationError(
      "Malformed TMS NDR response: expected items/data/ndrs array."
    );
  }

  let nextPage: number | null;
  if (record.next_page === undefined || record.next_page === null) {
    nextPage = null;
  } else if (
    typeof record.next_page === "number" &&
    Number.isInteger(record.next_page) &&
    record.next_page >= 1
  ) {
    nextPage = record.next_page;
  } else {
    throw new TmsValidationError(
      "Malformed TMS NDR pagination metadata: next_page must be a positive integer or null."
    );
  }

  const page =
    typeof record.page === "number" && Number.isInteger(record.page) && record.page >= 1
      ? record.page
      : fallbackPage;

  const perPage =
    typeof record.per_page === "number" && Number.isInteger(record.per_page) && record.per_page >= 1
      ? record.per_page
      : fallbackPerPage;

  return {
    items: rawItems as TmsNdrPageResponse["items"],
    page,
    perPage,
    nextPage,
    raw: record,
  };
}
