import type { GameId } from '../config/games';

export type PushKind = 'flash' | 'digest' | 'followup' | 'reminder' | 'merged';

export interface PushMessage {
  kind: PushKind;
  gameId?: GameId;
  externalId?: string;
  text: string;
  url?: string;
}

export interface PushResult {
  ok: boolean;
  messageId?: string;
  error?: { code?: string; message: string; retryable: boolean };
}

export interface PushChannel {
  readonly name: 'qqbot' | 'wecom' | 'feishu' | 'bark';
  send(msg: PushMessage): Promise<PushResult>;
}

export interface QQTextPayload {
  msg_type: 0;
  content: string;
  msg_seq: number;
}

export type DispatchResult =
  | { status: 'sent'; messageId: string }
  | { status: 'dry-run'; payload: QQTextPayload }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; error: NonNullable<PushResult['error']> };
