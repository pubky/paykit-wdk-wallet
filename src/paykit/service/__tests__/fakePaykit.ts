// A small Paykit that keeps its state across app restarts, as the real one
// does in the database, at the Dispatch and on the homeserver. It refuses what
// the real one refuses (paykit-ffi/src/enrollment.rs and self_enroll.rs).
import { bytesToHex } from '@noble/hashes/utils';
import {
  StorageError,
  WalletError,
  type NativeWalletInterface,
  type WalletEnrollmentInterface,
  type WalletHostInterface,
  type WalletScopes,
} from '@synonymdev/react-native-paykit';

import type { EnrolmentSetup } from '../enrol';

type Enrolment = { appId: string; request?: string; claim?: string; joined: boolean };

const hex = (bytes: ArrayBuffer) => bytesToHex(new Uint8Array(bytes));
const textBytes = (text: string) => new Uint8Array(new TextEncoder().encode(text)).buffer;
const bytesText = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);

export class FakePaykit {
  /** In the phone's database, by reference. */
  enrolments = new Map<string, Enrolment>();
  private localSigner: string | undefined;

  /** At the Dispatch and on the homeserver. */
  identitySigner: string | undefined;
  readonly joinedApps: string[] = [];

  /** Every set of auth values that a call was given, as text. */
  readonly seenAuthValues = new Set<string>();
  readonly calls: string[] = [];
  /** Runs after a call took effect. Throw from it to lose the answer. */
  afterCall: (call: string) => void = () => {};

  private openWallets = 0;
  private lastId = 0;

  /** The app process ends. */
  restart(): void {
    this.openWallets = 0;
  }

  /** The database is gone. What the servers hold stays. */
  reinstall(): void {
    this.restart();
    this.enrolments = new Map();
    this.localSigner = undefined;
  }

  readonly enrollment: WalletEnrollmentInterface = {
    beginEnrollment: async (reference, scopes) => {
      const key = hex(reference);
      const enrolment = this.enrolments.get(key) ?? { appId: this.newId(), joined: false };
      this.enrolments.set(key, enrolment);
      return this.answer('beginEnrollment', {
        appId: idBytes(enrolment.appId),
        capabilities: capabilitiesOf(enrolment.appId, scopes),
      });
    },

    prepareEnrollment: async (reference, clientId, clientKey, capabilities, authSecret, scopes) => {
      const enrolment = this.enrolments.get(hex(reference));
      if (!enrolment || enrolment.joined) throw new WalletError.EnrollmentUnavailable();
      const auth = this.authText(clientId, clientKey, capabilities, authSecret);
      const request = JSON.stringify({ appId: enrolment.appId, auth, scopes });
      if (enrolment.request && enrolment.request !== request) throw new WalletError.EnrollmentConflict();
      if (capabilities !== capabilitiesOf(enrolment.appId, scopes)) {
        throw new WalletError.InvalidInput({ field: 'capabilities' });
      }
      enrolment.request = request;
      return this.answer('prepareEnrollment', {
        appId: idBytes(enrolment.appId),
        requestHash: new ArrayBuffer(32),
        signedRequest: textBytes(request),
      });
    },

    acceptApproval: async (reference, _identity, claim) => {
      const enrolment = this.enrolments.get(hex(reference));
      if (!enrolment?.request) throw new WalletError.EnrollmentUnavailable();
      const text = bytesText(claim);
      if (enrolment.claim && enrolment.claim !== text) throw new WalletError.EnrollmentConflict();
      enrolment.claim = text;
      this.answer('acceptApproval', undefined);
    },
  };

  readonly host: EnrolmentSetup['host'] & Pick<WalletHostInterface, 'restore'> = {
    approveOwnEnrollment: async (secret, _origin, signedRequest, clientId, clientKey, capabilities, authSecret) => {
      requireSecret(secret);
      const request = JSON.parse(bytesText(signedRequest)) as { appId: string; auth: string };
      if (request.auth !== this.authText(clientId, clientKey, capabilities, authSecret)) {
        throw new WalletError.ApprovalRefused();
      }
      if (!this.localSigner) {
        if (this.identitySigner) throw new WalletError.SignerRestoreRequired();
        this.becomeSigner();
      }
      if (this.localSigner !== this.identitySigner) throw new WalletError.NotSigner();
      return this.answer('approveOwnEnrollment', {
        identity: new ArrayBuffer(32),
        claim: textBytes(`approved ${request.appId}`),
        caps: capabilities,
        signerId: this.signerIdBytes(),
      });
    },

    completeEnrollment: async (reference) => {
      const enrolment = this.enrolments.get(hex(reference));
      if (!enrolment?.claim) throw new WalletError.EnrollmentUnavailable();
      if (!enrolment.joined) this.joinedApps.push(enrolment.appId);
      enrolment.joined = true;
      return this.answer('completeEnrollment', this.openWallet(enrolment.appId));
    },

    load: async (appId) => {
      if (!this.joinedApps.includes(hex(appId))) throw new WalletError.NotJoined();
      return this.answer('load', this.openWallet(hex(appId)));
    },

    restore: async (appId, bytes) => {
      if (!bytesText(bytes).startsWith('backup of ')) throw new WalletError.InvalidInput({ field: 'backup' });
      return this.answer('restore', this.openWallet(hex(appId)));
    },

    restoreOwnSigner: async (secret, signerId) => {
      requireSecret(secret);
      if (hex(signerId) !== this.identitySigner) throw new WalletError.NotSigner();
      this.becomeSigner();
      return this.answer('restoreOwnSigner', this.newSigner());
    },

    takeOverSigning: async (secret) => {
      requireSecret(secret);
      this.becomeSigner();
      return this.answer('takeOverSigning', this.newSigner());
    },

    resumeAppApprovals: async () =>
      this.answer('resumeAppApprovals', {
        signerId: this.signerIdBytes(),
        approvals: [],
        cutOff: [],
        periodicWorkError: undefined,
      }),
  };

  private openWallet(appId: string): NativeWalletInterface {
    if (this.openWallets > 0) throw new WalletError.Storage({ failure: new StorageError.InUse() });
    this.openWallets += 1;
    const wallet: Pick<NativeWalletInterface, 'appId' | 'shutdown'> = {
      appId: async () => idBytes(appId),
      shutdown: async () => void (this.openWallets -= 1),
    };
    return wallet as NativeWalletInterface;
  }

  private answer<Result>(call: string, result: Result): Result {
    this.calls.push(call);
    this.afterCall(call);
    return result;
  }

  private authText(clientId: string, clientKey: ArrayBuffer, capabilities: string, authSecret: ArrayBuffer): string {
    const text = [clientId, hex(clientKey), capabilities, hex(authSecret)].join(' ');
    this.seenAuthValues.add(text);
    return text;
  }

  private becomeSigner(): void {
    this.localSigner = this.identitySigner = this.newId();
  }

  private newSigner() {
    return { signerId: this.signerIdBytes(), cutOff: [], recordsReplaced: false };
  }

  private signerIdBytes(): ArrayBuffer {
    return idBytes(this.localSigner ?? '');
  }

  /** 16 bytes as hex. */
  private newId(): string {
    this.lastId += 1;
    return this.lastId.toString(16).padStart(32, '0');
  }
}

export function idBytes(id: string): ArrayBuffer {
  return new Uint8Array(Buffer.from(id, 'hex')).buffer;
}

function capabilitiesOf(appId: string, scopes: WalletScopes): string {
  const roles = Object.entries(scopes).filter(([, asked]) => asked === true);
  return [`/app/${appId}:rw`, ...roles.map(([role]) => `/${role}/:rw`)].join(',');
}

function requireSecret(secret: ArrayBuffer): void {
  if (secret.byteLength !== 32) throw new WalletError.InvalidInput({ field: 'identity secret' });
}
