export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig?: string;
}

export interface DomainWarning {
  code: string;
  message: string;
  eventId?: string;
  pubkey?: string;
}

export interface PaneError {
  pane: string;
  message: string;
  operation: string;
}
