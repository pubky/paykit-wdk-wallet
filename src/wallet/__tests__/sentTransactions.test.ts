import type { ActivityItem } from '../activity';
import { markSentTransaction, recordSentTransaction, sentTransactions } from '../sentTransactions';

const sent = (id: string): ActivityItem => ({
  id,
  chain: 'ethereum',
  asset: 'usdt',
  direction: 'out',
  amount: 5n,
  fee: 200n,
  feeIsMaximum: true,
  hash: id,
  status: 'pending',
  accountIndex: 0,
});
const find = (id: string) => sentTransactions().find((r) => r.id === id);

describe('markSentTransaction', () => {
  it('replaces the maximum fee with the fee paid', () => {
    recordSentTransaction(sent('paid'));
    markSentTransaction('paid', 'confirmed', 120n);
    expect(find('paid')).toMatchObject({ status: 'confirmed', fee: 120n, feeIsMaximum: false });
  });

  it('keeps the maximum when the fee paid is not known', () => {
    recordSentTransaction(sent('dropped'));
    markSentTransaction('dropped', 'failed');
    expect(find('dropped')).toMatchObject({ status: 'failed', fee: 200n, feeIsMaximum: true });
  });
});
