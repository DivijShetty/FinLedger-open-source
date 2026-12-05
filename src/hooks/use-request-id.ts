import { useCallback, useState } from "react";

/**
 * A stable idempotency key for one ledger mutation. Keep it across retries of the same
 * submission (network failures); call `renew()` after success or a definitive rejection.
 */
export function useRequestId(): [string, () => void] {
  const [id, setId] = useState(() => crypto.randomUUID());
  const renew = useCallback(() => setId(crypto.randomUUID()), []);
  return [id, renew];
}
