// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { ColimaError } from '../services/colimaService';
import { errorDetail } from '../../errors';
import type { ColimaResult } from '../../types';

/**
 * Turns a service exception into the result the renderer is allowed to see.
 * Expected failures carry a translation key. Anything else is logged and
 * returned as errorUnexpected so a stack or secret does not cross IPC by accident.
 */
export async function respond<T>(operation: () => Promise<T>): Promise<ColimaResult<T>> {
  try {
    return { value: await operation() };
  } catch (error) {
    if (error instanceof ColimaError) {
      return { error: { key: error.key, parameters: error.parameters } };
    }
    console.error('Unexpected Colima error:', error);
    return { error: { key: 'errorUnexpected', parameters: { detail: errorDetail(error) } } };
  }
}
