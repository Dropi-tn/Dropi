/**
 * A user keeps at most 50 addresses (MAX_ADDRESSES_PER_USER in the API's
 * lib/addresses, #136), so one page holds them all. If that cap ever grows past
 * 50, page with `nextCursor` here (the API allows `limit` up to 100).
 */
export const LIST_PARAMS = { limit: 50 } as const;
