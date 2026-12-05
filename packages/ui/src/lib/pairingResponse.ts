import { z } from 'zod';
import { readHostProblem } from '@/lib/hostProblem';

const pairingTokenSchema = z.object({ clientToken: z.string().trim().min(1) });

const REJECTED_PAIRING_DETAIL = 'Invalid or expired pairing session';

type PairingResponse =
  | { kind: 'success'; token: string }
  | { kind: 'rejected' }
  | { kind: 'http-error'; status: number }
  | { kind: 'invalid-response' };

export const readPairingResponse = async (response: Response): Promise<PairingResponse> => {
  if (!response.ok) {
    const problem = await readHostProblem(response);
    if (response.status === 400 && problem?.detail === REJECTED_PAIRING_DETAIL) {
      return { kind: 'rejected' };
    }
    return { kind: 'http-error', status: response.status };
  }
  const body = await response.json().catch(() => null);
  const parsed = pairingTokenSchema.safeParse(body);
  return parsed.success
    ? { kind: 'success', token: parsed.data.clientToken }
    : { kind: 'invalid-response' };
};
