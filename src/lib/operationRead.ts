import type { Operation } from '../components/OperationCard';
import { normalizeOperation } from './normalizeOperation';

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The operation as the broker holds it now; throws when it cannot be read. */
export async function fetchOperation(apiBase: string, operationId: string, fetchFn: Fetch = fetch): Promise<Operation> {
  const resp = await fetchFn(`${apiBase}/operations/${encodeURIComponent(operationId)}`,
    { credentials: 'include', cache: 'no-store' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const entity = await resp.json();
  if (entity?.id !== operationId) throw new Error('another operation was answered');
  return normalizeOperation(entity);
}
