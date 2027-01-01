// The payer with a fake rail and a real SQLite file, which each test can close
// and open again, as after a crash.
import { MethodError, MethodOutcome, MethodOutcome_Tags } from '@synonymdev/react-native-paykit';

import { sentTransactions } from '../../../wallet/sentTransactions';
import { inSpendingTurn } from '../../../wallet/spendingQueue';
import { makeTemporaryFolder, openNodeDatabase, type NodeDatabase } from '../../store/__tests__/nodeDatabase';
import { AttemptJournal } from '../attemptJournal';
import { LONGEST_COMPLETION_MS, Payer } from '../payer';
import type { Progress } from '../rail';
import { FakeRail, paymentFor } from './fakeRail';

const PAID: Progress = { state: 'paid', proof: { type: 'test' }, paidAtMs: 1_800_000_000_000 };
const WAITING: Progress = { state: 'waiting', sendAgain: true };
const never = () => new Promise<never>(() => {});

let folder: ReturnType<typeof makeTemporaryFolder>;
let database: NodeDatabase;
let journal: AttemptJournal;
let rail: FakeRail;
let payer: Payer;
let wasRestored: boolean;

function openApp() {
  database = openNodeDatabase(`${folder.path}/test.db`);
  journal = new AttemptJournal(database);
  rail = new FakeRail();
  payer = new Payer(journal, [rail], () => wasRestored);
}

/** Opens the app again. Calls of the old payer go on, but without a database. */
function restartApp() {
  database.close();
  openApp();
}

beforeEach(() => {
  jest.useFakeTimers();
  folder = makeTemporaryFolder();
  wasRestored = false;
  openApp();
});

afterEach(() => {
  database.close();
  folder.remove();
  jest.useRealTimers();
});

const settle = () => jest.advanceTimersByTimeAsync(0);

const pay = (attemptId: string, endpoint?: string) => payer.pay(attemptId, () => paymentFor(attemptId, endpoint));

/** The outcome's or the error's case. */
async function resultOf(call: Promise<MethodOutcome | undefined>): Promise<string | undefined> {
  try {
    return (await call)?.tag;
  } catch (error) {
    return MethodError.instanceOf(error) ? error.tag : 'not a MethodError';
  }
}

/** Leaves a payment behind that was signed and saved, but is not settled. */
async function leaveSigned(attemptId: string) {
  const result = resultOf(pay(attemptId));
  await jest.advanceTimersByTimeAsync(20_000);
  expect(await result).toBe('Pending');
  rail.calls.length = 0;
}

describe('pay', () => {
  it('signs, saves, sends, and gives the proof', async () => {
    rail.network = async () => PAID;
    rail.broadcasting = async () => {
      expect(journal.find('1')).toMatchObject({ state: 'signed', signed: { id: 'tx-1', raw: 'raw-1' } });
    };
    const outcome = await pay('1');
    if (outcome.tag !== MethodOutcome_Tags.Paid) throw new Error('not paid');
    expect(JSON.parse(new TextDecoder().decode(outcome.inner.proofJson))).toEqual({ type: 'test' });
    expect(outcome.inner.paidAtMs).toBe(1_800_000_000_000n);
    expect(rail.calls).toEqual(['sign 1', 'broadcast raw-1', 'progress tx-1']);
  });

  it('asks again until the network has the payment', async () => {
    rail.network = jest.fn(async () => PAID).mockResolvedValueOnce({ state: 'waiting', sendAgain: true } as never).mockRejectedValueOnce(new Error('offline'));
    const result = resultOf(pay('1'));
    await jest.advanceTimersByTimeAsync(6_000);
    expect(await result).toBe('Paid');
    expect(rail.countOf('broadcast raw-1')).toBe(1);
  });

  it('answers a repeat from the journal', async () => {
    rail.network = async () => PAID;
    await pay('1');
    expect(await resultOf(pay('1'))).toBe('Paid');
    restartApp();
    expect(await resultOf(pay('1'))).toBe('Paid');
    expect(rail.calls).toEqual([]);
  });

  it('does not read a payment that it knows', async () => {
    await leaveSigned('1');
    const readPayment = jest.fn(() => paymentFor('1'));
    expect(await resultOf(payer.pay('1', readPayment))).toBe('Pending');
    expect(readPayment).not.toHaveBeenCalled();
  });

  it('pays once when the same attempt comes twice at a time', async () => {
    rail.network = async () => PAID;
    const results = await Promise.all([resultOf(pay('1')), resultOf(pay('1'))]);
    expect(results).toEqual(['Paid', 'Pending']);
    expect(rail.countOf('sign 1')).toBe(1);
  });

  it('makes one payment after the other', async () => {
    rail.network = async () => PAID;
    const results = await Promise.all([resultOf(pay('1')), resultOf(pay('2'))]);
    expect(results).toEqual(['Paid', 'Paid']);
    expect(rail.calls.filter((call) => !call.startsWith('progress'))).toEqual(['sign 1', 'broadcast raw-1', 'sign 2', 'broadcast raw-2']);
  });

  it('does not wait for the result of an earlier payment', async () => {
    rail = new FakeRail('usdt-test');
    payer = new Payer(journal, [rail], () => wasRestored);
    rail.network = async ({ id }) => (id === 'tx-2' ? PAID : WAITING);
    const first = resultOf(pay('1', 'usdt-test'));
    const second = resultOf(pay('2', 'usdt-test'));
    await settle();
    expect(rail.calls).toContain('broadcast raw-2');
    expect(await second).toBe('Paid');
    // The first is still asked about by its own `pay` only.
    rail.calls.length = 0;
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
    expect(rail.calls).toEqual([]);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await first).toBe('Pending');
  });

  it('does not hold up another rail', async () => {
    const other = new FakeRail('usdt-test');
    other.network = async () => PAID;
    payer = new Payer(journal, [rail, other], () => wasRestored);
    rail.signing = never;
    const stuck = resultOf(pay('1'));
    expect(await resultOf(pay('2', 'usdt-test'))).toBe('Paid');
    await jest.advanceTimersByTimeAsync(20_000);
    await stuck;
  });

  it('shows the payment in Activity, also when the broadcast failed, but not one that was never sent', async () => {
    rail.network = async () => PAID;
    rail.broadcasting = async () => {
      throw new Error('connection lost');
    };
    await pay('shown');
    rail.signing = async () => {
      throw new Error('no money');
    };
    await resultOf(pay('not-shown'));
    expect(sentTransactions()[0]).toMatchObject({
      chain: 'bitcoin',
      asset: 'btc',
      direction: 'out',
      hash: 'tx-shown',
      counterpartyAddress: 'address-shown',
      amount: 2n ** 70n,
      status: 'pending',
    });
  });

  it('refuses while an earlier payment is open, and goes on when that is settled', async () => {
    await leaveSigned('1');
    expect(await resultOf(pay('2'))).toBe('NotSubmitted');
    expect(rail.countOf('sign 2')).toBe(0);
    expect(await resultOf(payer.lookUp('2'))).toBe('Failed');

    rail.network = async () => PAID;
    expect(await resultOf(pay('3'))).toBe('Paid');
    expect(journal.find('1')?.state).toBe('paid');
  });

  it.each(['paid', 'not-paid'] as const)(
    'goes on after the user called an earlier payment %s, once that is not sent again',
    async (answer) => {
      await leaveSigned('1');
      payer = new Payer(new AttemptJournal(database, (attemptId) => (attemptId === '1' ? answer : undefined)), [rail], () => wasRestored);
      rail.network = async ({ id }) => (id === 'tx-1' ? WAITING : PAID);
      const startedAtMs = journal.find('1')!.startedAtMs;
      jest.setSystemTime(startedAtMs + LONGEST_COMPLETION_MS - 1);
      expect(await resultOf(pay('2'))).toBe('NotSubmitted');
      jest.setSystemTime(startedAtMs + LONGEST_COMPLETION_MS);
      expect(await resultOf(pay('3'))).toBe('Paid');
    },
  );

  describe('after the user called an earlier payment not paid', () => {
    beforeEach(async () => {
      await leaveSigned('1');
      payer = new Payer(new AttemptJournal(database, (attemptId) => (attemptId === '1' ? 'not-paid' : undefined)), [rail], () => wasRestored);
      jest.setSystemTime(journal.find('1')!.startedAtMs + LONGEST_COMPLETION_MS);
    });
    /** To the address of the first one, as for the same request. */
    const payAgain = () => resultOf(payer.pay('2', () => ({ ...paymentFor('2'), address: 'address-1' })));

    it('pays again', async () => {
      rail.network = async ({ id }) => (id === 'tx-2' ? PAID : WAITING);
      expect(await payAgain()).toBe('Paid');
      expect(journal.stateOf('1')).toBe('signed');
    });

    it('does not pay again when the network shows that it was paid', async () => {
      rail.network = async () => PAID;
      expect(await payAgain()).toBe('NotSubmitted');
      expect(rail.countOf('sign 2')).toBe(0);
      expect(journal.stateOf('1')).toBe('paid');
    });
  });

  it('pays while an earlier payment is open when the rail allows it', async () => {
    rail = new FakeRail('usdt-test');
    payer = new Payer(journal, [rail], () => wasRestored);
    const open = resultOf(pay('1', 'usdt-test'));
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await open).toBe('Pending');

    rail.network = async ({ id }) => (id === 'tx-2' ? PAID : WAITING);
    expect(await resultOf(pay('2', 'usdt-test'))).toBe('Paid');
    expect(journal.find('1')?.state).toBe('signed');
  });

  it('tells the rail which transactions are paid or may be sent again, but not older open ones', async () => {
    rail = new FakeRail('usdt-test');
    payer = new Payer(journal, [rail], () => wasRestored);
    const payOpen = async (attemptId: string) => {
      const result = resultOf(pay(attemptId, 'usdt-test'));
      await jest.advanceTimersByTimeAsync(20_000);
      expect(await result).toBe('Pending');
    };
    rail.network = async () => PAID;
    await pay('paid', 'usdt-test');
    rail.network = async () => WAITING;
    await payOpen('open');
    jest.setSystemTime(journal.find('open')!.startedAtMs + LONGEST_COMPLETION_MS - 1);
    await payOpen('next');
    expect(rail.earlier.map(({ raw }) => raw)).toEqual(['raw-open', 'raw-paid']);

    jest.setSystemTime(journal.find('open')!.startedAtMs + LONGEST_COMPLETION_MS);
    await payOpen('last');
    expect(rail.earlier.map(({ raw }) => raw)).toEqual(['raw-next', 'raw-paid']);
  });

  it('answers NotSubmitted with the reason when it cannot sign', async () => {
    rail.signing = async () => {
      throw new MethodError.NotSubmitted({ reason: 'not enough money' });
    };
    await expect(pay('1')).rejects.toMatchObject({ inner: { reason: 'not enough money' } });
    rail.signing = async () => {
      throw new Error('address-2 is wrong');
    };
    await expect(pay('2')).rejects.toMatchObject({
      tag: 'NotSubmitted',
      inner: { reason: 'the payment could not be prepared' },
    });
    expect(await resultOf(payer.lookUp('1'))).toBe('Failed');
    expect(rail.countOf('broadcast raw-1')).toBe(0);
  });

  it('refuses an endpoint without a rail', async () => {
    expect(await resultOf(pay('1', 'other'))).toBe('NotSubmitted');
    expect(await payer.lookUp('1')).toBeUndefined();
  });

  it('never says so once the phone was restored: the attempt may have been made after the backup', async () => {
    expect(await payer.lookUp('1')).toBeUndefined();
    wasRestored = true;
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
    restartApp();
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
    expect(rail.calls).toEqual([]);
  });

  it('does not say so either when it cannot know whether the phone was restored', async () => {
    payer = new Payer(journal, [rail], () => {
      throw new Error('disk I/O error');
    });
    expect(await resultOf(payer.lookUp('1'))).toBe('Unknown');
  });

  it('does not take a broadcast error for a failure', async () => {
    rail.broadcasting = async () => {
      throw new Error('connection lost');
    };
    await leaveSigned('1');
    expect(journal.find('1')?.state).toBe('signed');
    rail.network = async () => PAID;
    expect(await resultOf(payer.lookUp('1'))).toBe('Paid');
  });

  it('reports a payment that the network has ruled out', async () => {
    rail.network = async () => ({ state: 'failed' });
    expect(await resultOf(pay('1'))).toBe('Failed');
  });
});

describe('when the journal fails', () => {
  it('sends nothing if the database closes before the save', async () => {
    let finishSigning = () => {};
    rail.signing = () => new Promise((resolve) => (finishSigning = resolve));
    const result = resultOf(pay('1'));
    await settle();
    const oldRail = rail;
    restartApp();
    finishSigning();
    // It could not save that it gave up, so the next lookup says so.
    expect(await result).toBe('Pending');
    expect(oldRail.calls).toEqual(['sign 1']);
    expect(await resultOf(payer.lookUp('1'))).toBe('Failed');
  });

  it('answers NotSubmitted and never sends if only the save fails', async () => {
    database.beforeStatement = (sql) => {
      if (sql.includes(`state = 'signed', tx_id`)) throw new Error('database or disk is full');
    };
    expect(await resultOf(pay('1'))).toBe('NotSubmitted');
    expect(rail.calls).toEqual(['sign 1']);
    expect(await resultOf(payer.lookUp('1'))).toBe('Failed');
  });

  it('never sends a transaction whose save failed after it was written', async () => {
    let broken = false;
    database.beforeStatement = (sql) => {
      if (sql.includes('tx_id = ?')) broken = true;
      else if (broken && sql.startsWith('SELECT')) {
        broken = false;
        throw new Error('disk I/O error');
      }
    };
    expect(await resultOf(pay('1'))).toBe('NotSubmitted');
    expect(await resultOf(payer.lookUp('1'))).toBe('Failed');
    expect(rail.calls).toEqual(['sign 1']);
  });

  it('does not say "unknown payment" when it cannot read', async () => {
    database.beforeStatement = () => {
      throw new Error('disk I/O error');
    };
    expect(await resultOf(payer.lookUp('1'))).toBe('Unknown');
    expect(await resultOf(pay('1'))).toBe('Unknown');
    expect(rail.calls).toEqual([]);
  });

  it('stays pending when it cannot save that the payment was made', async () => {
    rail.network = async () => PAID;
    database.beforeStatement = (sql) => {
      if (sql.includes(`SET state = 'paid'`)) throw new Error('database or disk is full');
    };
    const result = resultOf(pay('1'));
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await result).toBe('Pending');
    database.beforeStatement = () => {};
    expect(await resultOf(payer.lookUp('1'))).toBe('Paid');
  });
});

describe('lookUp', () => {
  it('knows nothing about an attempt that was never made', async () => {
    expect(await payer.lookUp('1')).toBeUndefined();
  });

  it('answers Pending while pay runs, without asking the network', async () => {
    let finishSigning = () => {};
    rail.signing = () => new Promise((resolve) => (finishSigning = resolve));
    rail.network = async () => PAID;
    const result = resultOf(pay('1'));
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
    await settle();
    expect(rail.calls).toEqual(['sign 1']);
    finishSigning();
    expect(await result).toBe('Paid');
  });

  it('fails an attempt that the app did not live to sign', async () => {
    journal.start(paymentFor('1'));
    restartApp();
    expect(await resultOf(payer.lookUp('1'))).toBe('Failed');
    expect(await resultOf(pay('1'))).toBe('Failed');
    expect(rail.calls).toEqual([]);
  });

  it('sends the saved transaction when the app did not live to send it', async () => {
    journal.start(paymentFor('1'));
    journal.saveSigned('1', { id: 'tx-1', raw: 'raw-1' });
    restartApp();
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
    await settle();
    expect(rail.calls).toEqual(['progress tx-1', 'progress tx-1', 'broadcast raw-1']);
    rail.network = async () => PAID;
    expect(await resultOf(payer.lookUp('1'))).toBe('Paid');
    expect(rail.countOf('sign 1')).toBe(0);
  });

  it('sends nothing again once the payment is older than the longest completion', async () => {
    await leaveSigned('1');
    jest.setSystemTime(journal.find('1')!.startedAtMs + LONGEST_COMPLETION_MS - 1);
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
    await settle();
    expect(rail.countOf('broadcast raw-1')).toBe(1);
    jest.setSystemTime(journal.find('1')!.startedAtMs + LONGEST_COMPLETION_MS);
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
    await settle();
    expect(rail.countOf('broadcast raw-1')).toBe(1);
    rail.network = async () => PAID;
    expect(await resultOf(payer.lookUp('1'))).toBe('Paid');
  });

  it.each([
    ['the rail says no', async (): Promise<Progress> => ({ state: 'waiting', sendAgain: false })],
    ['the network cannot say', async () => Promise.reject(new Error('offline'))],
  ])('sends nothing again when %s', async (_, network) => {
    await leaveSigned('1');
    rail.network = network;
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
    await settle();
    expect(rail.countOf('broadcast raw-1')).toBe(0);
  });

  it('answers Pending when the network cannot be asked', async () => {
    await leaveSigned('1');
    rail.network = rail.broadcasting = async () => {
      throw new Error('offline');
    };
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
  });

  it('keeps a payment open that belongs to another network', async () => {
    await leaveSigned('1');
    payer = new Payer(journal, [new FakeRail('usdt-test')], () => wasRestored);
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
  });
});

describe('with a send from the Send screen', () => {
  it('waits for that send, and the next send waits for the payment', async () => {
    rail.network = async () => PAID;
    let finishSend = () => {};
    const send = inSpendingTurn('bitcoin', () => new Promise<void>((resolve) => (finishSend = resolve)));
    const result = resultOf(pay('1'));
    const nextSend = inSpendingTurn('bitcoin', async () => void rail.calls.push('next send'));
    await settle();
    expect(rail.calls).toEqual([]);
    finishSend();
    await Promise.all([send, nextSend]);
    expect(await result).toBe('Paid');
    expect(rail.calls.filter((call) => !call.startsWith('progress'))).toEqual(['sign 1', 'broadcast raw-1', 'next send']);
  });

  it('keeps its turn until the broadcast has ended, also after pay has answered', async () => {
    let finishBroadcast = () => {};
    rail.broadcasting = () => new Promise((resolve) => (finishBroadcast = resolve));
    const result = resultOf(pay('1'));
    await jest.advanceTimersByTimeAsync(20_000);
    expect(await result).toBe('Pending');
    const nextSend = inSpendingTurn('bitcoin', async () => void rail.calls.push('next send'));
    await settle();
    expect(rail.calls).not.toContain('next send');
    finishBroadcast();
    await nextSend;
    expect(rail.calls).toContain('next send');
  });

  it('does not send a payment again when that send took its coins', async () => {
    await leaveSigned('1');
    let finishSend = () => {};
    const send = inSpendingTurn('bitcoin', () => new Promise<void>((resolve) => (finishSend = resolve)));
    expect(await resultOf(payer.lookUp('1'))).toBe('Pending');
    await settle();
    expect(rail.countOf('broadcast raw-1')).toBe(0);
    rail.network = async () => ({ state: 'waiting', sendAgain: false });
    finishSend();
    await send;
    await settle();
    expect(rail.calls).toEqual(['progress tx-1', 'progress tx-1']);
  });

  it('gives up after 20 seconds, and does not pay when that send ends later', async () => {
    let finishSend = () => {};
    const send = inSpendingTurn('bitcoin', () => new Promise<void>((resolve) => (finishSend = resolve)));
    const refused = expect(pay('1')).rejects.toMatchObject({
      tag: 'NotSubmitted',
      inner: { reason: 'another payment is still being sent' },
    });
    await jest.advanceTimersByTimeAsync(20_000);
    await refused;
    finishSend();
    await send;
    await settle();
    expect(rail.calls).toEqual([]);
    expect(await resultOf(payer.lookUp('1'))).toBe('Failed');
  });
});

describe('time limits', () => {
  /** How long the call takes to answer, in steps of half a second. */
  async function timeOf(call: Promise<unknown>): Promise<number> {
    let done = false;
    void call.then(
      () => (done = true),
      () => (done = true),
    );
    let ms = 0;
    for (await settle(); !done; ms += 500) await jest.advanceTimersByTimeAsync(500);
    return ms;
  }

  it('pay gives up signing after 20 seconds, and sends nothing when it is signed later', async () => {
    let finishSigning = () => {};
    rail.signing = () => new Promise((resolve) => (finishSigning = resolve));
    const call = pay('1');
    const result = resultOf(call);
    expect(await timeOf(call)).toBe(20_000);
    expect(await result).toBe('NotSubmitted');
    finishSigning();
    await settle();
    expect(rail.calls).toEqual(['sign 1']);
  });

  it.each(['broadcasting', 'network'] as const)('pay answers within 20 seconds when %s hangs', async (step) => {
    let finish = (_: never) => {};
    rail[step] = () => new Promise<never>((resolve) => (finish = resolve));
    const call = pay('1');
    expect(await timeOf(call)).toBeLessThanOrEqual(20_000);
    expect(await resultOf(call)).toBe('Pending');
    // Or the broadcast would keep its turn in the tests after this one.
    finish(undefined as never);
  });

  it('a payment answers in time when the network cannot say how an earlier one stands', async () => {
    const first = resultOf(pay('1'));
    rail.network = never;
    const second = pay('2');
    const result = resultOf(second);
    expect(await timeOf(second)).toBe(8_000);
    expect(await result).toBe('NotSubmitted');
    await jest.advanceTimersByTimeAsync(12_000);
    expect(await first).toBe('Pending');
  });

  it('lookUp answers within 8 seconds when the network hangs', async () => {
    await leaveSigned('1');
    rail.network = never;
    const call = payer.lookUp('1');
    expect(await timeOf(call)).toBe(8_000);
    expect(await resultOf(call)).toBe('Pending');
  });

  it('lookUp does not wait for the transaction to be sent again', async () => {
    await leaveSigned('1');
    let finishBroadcast = () => {};
    rail.broadcasting = () => new Promise((resolve) => (finishBroadcast = resolve));
    const call = payer.lookUp('1');
    expect(await timeOf(call)).toBe(0);
    expect(await resultOf(call)).toBe('Pending');
    await settle();
    expect(rail.countOf('broadcast raw-1')).toBe(1);
    finishBroadcast();
  });
});
