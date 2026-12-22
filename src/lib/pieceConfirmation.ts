// 奏者の「乗り番を確認しました」チェック。画面とサーバーの両方で使う（React に依存しない）。

export type PieceConfirmation = {
  confirmedAt: string;
  // 確認した時点の乗り番（曲とセクション）。今の乗り番と違えば「要再確認」
  signature: string;
};

export type PieceConfirmationStatus = "confirmed" | "outdated" | "unconfirmed";

type PieceForSignature = {
  id?: unknown;
  memberIds?: unknown;
  memberSections?: unknown;
};

export function getPieceAssignmentSignature(pieces: readonly PieceForSignature[], memberId: string): string {
  return pieces
    .filter((piece) => typeof piece.id === "string" && Array.isArray(piece.memberIds) && piece.memberIds.includes(memberId))
    .map((piece) => {
      const sections =
        piece.memberSections && typeof piece.memberSections === "object"
          ? (piece.memberSections as Record<string, unknown>)
          : {};
      const section = typeof sections[memberId] === "string" ? (sections[memberId] as string) : "";
      return `${piece.id as string}=${section}`;
    })
    .sort()
    .join("|");
}

export function getPieceConfirmationStatus(
  confirmations: Record<string, PieceConfirmation>,
  pieces: readonly PieceForSignature[],
  memberId: string
): PieceConfirmationStatus {
  const confirmation = confirmations[memberId];
  if (!confirmation) return "unconfirmed";
  return confirmation.signature === getPieceAssignmentSignature(pieces, memberId) ? "confirmed" : "outdated";
}

export function normalizePieceConfirmations(value: unknown): Record<string, PieceConfirmation> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, PieceConfirmation> = {};
  for (const [memberId, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { confirmedAt, signature } = entry as Partial<PieceConfirmation>;
    if (typeof confirmedAt === "string" && typeof signature === "string") {
      result[memberId] = { confirmedAt, signature };
    }
  }
  return result;
}

export const PIECE_CONFIRMATION_STATUS_LABELS: Record<PieceConfirmationStatus, string> = {
  confirmed: "確認済み",
  outdated: "要再確認",
  unconfirmed: "未確認"
};
