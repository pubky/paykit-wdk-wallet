// An esplora server without a network: it answers the paths that a test sets,
// and 404 for every other path.
export type FakeTransaction = {
  txid: string;
  vout: { scriptpubkey: string; value: number }[];
  status: { confirmed: boolean; block_height?: number; block_time?: number };
};

export class FakeEsplora {
  /** Path → the JSON to answer, or the HTTP status of an error. */
  readonly answers = new Map<string, unknown>();
  readonly asked: string[] = [];
  reachable = true;
  tipHeight = 0;

  install(): void {
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = String(url).replace(/^https:\/\/[^/]+\/api/, '');
      this.asked.push(path);
      if (!this.reachable) throw new TypeError('Network request failed');
      if (path === '/blocks/tip/height') return Response.json(this.tipHeight);
      const answer = this.answers.get(path) ?? 404;
      return typeof answer === 'number' ? new Response(null, { status: answer }) : Response.json(answer);
    });
  }

  /** An address's transactions, newest first, in pages of 25 confirmed ones as esplora gives them. */
  setHistory(address: string, transactions: FakeTransaction[]): void {
    const unconfirmed = transactions.filter(({ status }) => !status.confirmed);
    const confirmed = transactions.filter(({ status }) => status.confirmed);
    this.answers.set(`/address/${address}`, {
      chain_stats: { tx_count: confirmed.length },
      mempool_stats: { tx_count: unconfirmed.length },
    });
    this.answers.set(`/address/${address}/txs`, [...unconfirmed, ...confirmed.slice(0, 25)]);
    for (let end = 25; end <= confirmed.length; end += 25) {
      this.answers.set(`/address/${address}/txs/chain/${confirmed[end - 1]!.txid}`, confirmed.slice(end, end + 25));
    }
  }
}
