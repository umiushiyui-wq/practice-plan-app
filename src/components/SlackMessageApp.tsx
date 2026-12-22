"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  compareMembersByInstrument,
  getInstrumentLabel,
  getSortedInstrumentOptions,
  useLocalPracticeState
} from "@/components/LocalPracticeApp";
import { getPieceConfirmationStatus } from "@/lib/pieceConfirmation";

type Mode = "channel" | "dm";
type Result = { kind: "notice" | "error"; text: string };

const ALL = "__all__";
const PIECE_UNCONFIRMED = "__piece-unconfirmed__";
const MAX_TEXT_LENGTH = 3000;

// なごまる（Bot）から任意のメッセージを送る。チャンネルへの投稿か、選んだメンバーへの個別DM。
export function SlackMessageApp() {
  const { state, ready } = useLocalPracticeState();
  const [mode, setMode] = useState<Mode>("dm");
  const [channelId, setChannelId] = useState("");
  const [pieceFilter, setPieceFilter] = useState(ALL);
  const [partFilter, setPartFilter] = useState(ALL);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [text, setText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const sortedMembers = useMemo(() => [...state.members].sort(compareMembersByInstrument), [state.members]);
  const partOptions = useMemo(
    () => getSortedInstrumentOptions(state.members.map((member) => member.instrument)),
    [state.members]
  );
  const channelOptions = useMemo(
    () => state.pieces.filter((piece) => (piece.slackChannelId ?? "").trim()),
    [state.pieces]
  );

  const visibleMembers = useMemo(() => {
    const piece = state.pieces.find((item) => item.id === pieceFilter);
    return sortedMembers.filter((member) => {
      if (partFilter !== ALL && getInstrumentLabel(member.instrument) !== partFilter) return false;
      if (pieceFilter === PIECE_UNCONFIRMED) {
        return getPieceConfirmationStatus(state.pieceConfirmations, state.pieces, member.id) !== "confirmed";
      }
      if (piece) return piece.memberIds.includes(member.id);
      return true;
    });
  }, [sortedMembers, partFilter, pieceFilter, state.pieces, state.pieceConfirmations]);

  const selectedMembers = sortedMembers.filter((member) => selectedIds.has(member.id));
  const trimmedText = text.trim();
  const canSend =
    !isSending &&
    trimmedText.length > 0 &&
    trimmedText.length <= MAX_TEXT_LENGTH &&
    (mode === "channel" ? channelId.trim().length > 0 : selectedMembers.length > 0);

  function toggle(memberId: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(memberId);
      else next.delete(memberId);
      return next;
    });
  }

  function selectVisible() {
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const member of visibleMembers) if (member.slackUserId) next.add(member.id);
      return next;
    });
  }

  async function send() {
    if (!canSend) return;
    const target =
      mode === "channel" ? `チャンネル（${channelId.trim()}）に投稿` : `${selectedMembers.length}人に個別DMで送信`;
    if (!confirm(`${target}します。よろしいですか？`)) return;

    setIsSending(true);
    setResult(null);
    try {
      const response = await fetch("/api/local-state/slack-message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          mode === "channel"
            ? { mode, channelId: channelId.trim(), text: trimmedText }
            : { mode, memberIds: selectedMembers.map((member) => member.id), text: trimmedText }
        )
      });
      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        summary?: string;
        failures?: Array<{ name: string; error: string }>;
      } | null;

      if (!response.ok || !payload?.ok) {
        setResult({ kind: "error", text: payload?.error ?? "送信できませんでした。" });
        return;
      }

      const failures = payload.failures ?? [];
      setResult({
        kind: failures.length > 0 ? "error" : "notice",
        text:
          failures.length > 0
            ? `${payload.summary}（失敗: ${failures.map((failure) => `${failure.name}: ${failure.error}`).join("、")}）`
            : (payload.summary ?? "送信しました。")
      });
      if (failures.length === 0) setText("");
    } catch {
      setResult({ kind: "error", text: "送信できませんでした。" });
    } finally {
      setIsSending(false);
    }
  }

  return (
    <main className="stack setup-page">
      <section className="panel stack">
        <Link href="/admin">← 管理画面へ戻る</Link>
        <p className="muted">管理者用</p>
        <h1>Slackメッセージ送信</h1>
        <p className="muted">
          なごまる（Bot）から任意のメッセージを送ります。送信した内容は変更履歴に残ります。試すときは、まず自分だけを選んでDMで送ってください。
        </p>
        <div className="row">
          <label className="row">
            <input style={{ width: "auto" }} type="radio" checked={mode === "dm"} onChange={() => setMode("dm")} />
            メンバーに個別DM
          </label>
          <label className="row">
            <input style={{ width: "auto" }} type="radio" checked={mode === "channel"} onChange={() => setMode("channel")} />
            チャンネルに投稿
          </label>
        </div>
      </section>

      {mode === "channel" ? (
        <section className="panel stack">
          <h2>投稿先チャンネル</h2>
          <input
            value={channelId}
            onChange={(event) => setChannelId(event.target.value)}
            placeholder="チャンネルID（例: C0123456789）"
            aria-label="チャンネルID"
          />
          {channelOptions.length > 0 ? (
            <div className="row">
              <span className="muted">曲のチャンネルから選ぶ:</span>
              {channelOptions.map((piece) => (
                <button
                  className="secondary"
                  type="button"
                  key={piece.id}
                  onClick={() => setChannelId((piece.slackChannelId ?? "").trim())}
                >
                  {piece.title}
                </button>
              ))}
            </div>
          ) : null}
          <p className="muted">Botが参加していないパブリックチャンネルには、自動で参加してから投稿します。</p>
        </section>
      ) : (
        <section className="panel stack">
          <h2>送り先メンバー（{selectedMembers.length}人選択中）</h2>
          <div className="row">
            <label>
              曲で絞り込む
              <select value={pieceFilter} onChange={(event) => setPieceFilter(event.target.value)}>
                <option value={ALL}>すべて</option>
                <option value={PIECE_UNCONFIRMED}>乗り番の確認がまだの人（未確認・要再確認）</option>
                {state.pieces.map((piece) => (
                  <option key={piece.id} value={piece.id}>
                    {piece.title || "(無題)"} に乗る人
                  </option>
                ))}
              </select>
            </label>
            <label>
              パートで絞り込む
              <select value={partFilter} onChange={(event) => setPartFilter(event.target.value)}>
                <option value={ALL}>すべて</option>
                {partOptions.map((part) => (
                  <option key={part} value={part}>
                    {part}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <button className="secondary" type="button" onClick={selectVisible} disabled={visibleMembers.length === 0}>
              表示中の人を全員選ぶ
            </button>
            <button className="secondary" type="button" onClick={() => setSelectedIds(new Set())} disabled={selectedIds.size === 0}>
              選択をすべて解除
            </button>
          </div>
          {!ready ? <p className="muted">読み込み中...</p> : null}
          {ready && visibleMembers.length === 0 ? <p className="muted">該当するメンバーがいません。</p> : null}
          <div className="slack-message-members">
            {visibleMembers.map((member) => (
              <label className="row" key={member.id}>
                <input
                  style={{ width: "auto" }}
                  type="checkbox"
                  checked={selectedIds.has(member.id)}
                  disabled={!member.slackUserId}
                  onChange={(event) => toggle(member.id, event.target.checked)}
                />
                <span>
                  {member.name}
                  <span className="muted">
                    {" "}
                    {getInstrumentLabel(member.instrument)}
                    {!member.slackUserId ? "（Slack ID未登録）" : ""}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </section>
      )}

      <section className="panel stack">
        <h2>メッセージ</h2>
        <textarea
          rows={8}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="送る内容を入力（*太字* や _斜体_ などSlackの書式が使えます）"
        />
        <p className={trimmedText.length > MAX_TEXT_LENGTH ? "error" : "muted"}>
          {trimmedText.length} / {MAX_TEXT_LENGTH}文字
        </p>
        {trimmedText ? (
          <div className="stack">
            <p className="muted">
              プレビュー（送り先:{" "}
              {mode === "channel"
                ? channelId.trim() || "未入力"
                : selectedMembers.length > 0
                  ? selectedMembers.map((member) => member.name).join("、")
                  : "未選択"}
              ）
            </p>
            <pre className="slack-message-preview">{trimmedText}</pre>
          </div>
        ) : null}
        <div className="row">
          <button type="button" onClick={send} disabled={!canSend}>
            {isSending
              ? "送信中..."
              : mode === "channel"
                ? "チャンネルに投稿する"
                : `${selectedMembers.length}人にDMを送る`}
          </button>
        </div>
        {result ? <p className={result.kind}>{result.text}</p> : null}
      </section>
    </main>
  );
}
