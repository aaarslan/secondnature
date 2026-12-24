import type { ParsedTestReceipt } from '../src/types.js';

type ReceiptCounts = Partial<Pick<ParsedTestReceipt, 'passedTests' | 'failedTests' | 'skippedTests'>> & {
  passed?: number;
  failed?: number;
  skipped?: number;
};

export function formatReceiptTests(receipt: ReceiptCounts) {
  const passed = receipt.passedTests ?? receipt.passed ?? 0;
  const failed = receipt.failedTests ?? receipt.failed ?? 0;
  const skipped = receipt.skippedTests ?? receipt.skipped ?? 0;
  return {
    value: `${passed} pass / ${failed} fail`,
    detail: skipped > 0 ? `${skipped} skipped` : undefined
  };
}
