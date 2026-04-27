export interface LoginPending {
  phoneNumber: string;
  phoneCodeHash: string;
  expiresAt: number;
}

let pending: LoginPending | null = null;

export function setPending(state: LoginPending): void {
  pending = state;
}

export function getPending(): LoginPending | null {
  if (pending && pending.expiresAt < Date.now()) {
    pending = null;
  }
  return pending;
}

export function clearPending(): void {
  pending = null;
}
