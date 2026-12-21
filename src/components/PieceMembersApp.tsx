"use client";

import Link from "next/link";
import { useState } from "react";
import {
  compareMembersByInstrumentAndSection,
  getInstrumentLabel,
  normalizeSectionLabel,
  LocalStateStatusPanel,
  useLocalPracticeState
} from "@/components/LocalPracticeApp";

type InviteStatus = "idle" | "checking" | "previewed" | "sending" | "done" | "error";
type InviteCandidate = { memberId: string; name: string; slackUserId: string };
type InvitePreview = {
  channelId: string;
  candidates: InviteCandidate[];
  alreadyMemberCount: number;
  missingSlackUserIds: { memberId: string; name: string }[];
};
type OutsidersStatus = "idle" | "checking" | "done" | "error";
type Outsider = { memberId: string; name: string; slackUserId: string };

export function PieceMembersApp({ pieceId }: { pieceId: string }) {
  const localState = useLocalPracticeState();
  const { state, updateState, ready } = localState;
  const piece = state.pieces.find((item) => item.id === pieceId);
  const conductor = piece ? state.members.find((member) => member.id === piece.conductorId) : undefined;
  const memberSections = piece?.memberSections ?? {};
  const sortedMembers = [...state.members].sort((first, second) =>
    compareMembersByInstrumentAndSection(first, second, memberSections)
  );
  const sectionSuggestions = Array.from(new Set(Object.values(memberSections))).sort((a, b) =>
    a.localeCompare(b, "ja", { numeric: true })
  );

  const [inviteStatus, setInviteStatus] = useState<InviteStatus>("idle");
  const [inviteMessage, setInviteMessage] = useState("");
  const [invitePreview, setInvitePreview] = useState<InvitePreview | null>(null);
  const [selectedInviteIds, setSelectedInviteIds] = useState<Set<string>>(new Set());
  const [outsidersStatus, setOutsidersStatus] = useState<OutsidersStatus>("idle");
  const [outsidersMessage, setOutsidersMessage] = useState("");
  const [outsiders, setOutsiders] = useState<Outsider[]>([]);
  const [kickingMemberId, setKickingMemberId] = useState("");

  function updateChannelId(formData: FormData) {
    const slackChannelId = String(formData.get("slackChannelId") ?? "").trim();
    updateState({
      pieces: state.pieces.map((item) => (item.id === pieceId ? { ...item, slackChannelId } : item))
    });
  }

  async function previewInviteCandidates() {
    const trimmedChannelId = (piece?.slackChannelId ?? "").trim();
    if (!trimmedChannelId) return;

    setInviteStatus("checking");
    setInviteMessage("");
    setInvitePreview(null);

    try {
      const response = await fetch(`/api/local-state/pieces/${pieceId}/slack-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId: trimmedChannelId, dryRun: true })
      });
      const payload = await response.json();

      if (!response.ok || !payload.ok) {
        setInviteStatus("error");
        setInviteMessage(payload.error ?? "招待候補の取得に失敗しました。");
        return;
      }

      const memberOrder = new Map(sortedMembers.map((member, index) => [member.id, index]));
      const byMemberOrder = (first: { memberId: string }, second: { memberId: string }) =>
        (memberOrder.get(first.memberId) ?? Number.MAX_SAFE_INTEGER) -
        (memberOrder.get(second.memberId) ?? Number.MAX_SAFE_INTEGER);
      const candidates = [...((payload.candidates ?? []) as InviteCandidate[])].sort(byMemberOrder);
      const missingSlackUserIds = [
        ...((payload.missingSlackUserIds ?? []) as InvitePreview["missingSlackUserIds"])
      ].sort(byMemberOrder);

      setInvitePreview({
        channelId: trimmedChannelId,
        candidates,
        alreadyMemberCount: payload.alreadyMemberCount ?? 0,
        missingSlackUserIds
      });
      setSelectedInviteIds(new Set(candidates.map((candidate) => candidate.memberId)));
      setInviteStatus("previewed");
      if (candidates.length === 0) {
        setInviteMessage("招待が必要な人はいません（全員参加済みか、Slack ID未登録です）。");
      }
    } catch {
      setInviteStatus("error");
      setInviteMessage("招待候補の取得に失敗しました。");
    }
  }

  function toggleInviteCandidate(memberId: string) {
    setSelectedInviteIds((current) => {
      const next = new Set(current);
      if (next.has(memberId)) next.delete(memberId);
      else next.add(memberId);
      return next;
    });
  }

  async function inviteSelectedMembers() {
    if (!invitePreview) return;
    const memberIds = invitePreview.candidates
      .map((candidate) => candidate.memberId)
      .filter((memberId) => selectedInviteIds.has(memberId));
    if (memberIds.length === 0) return;
    if (!confirm(`チャンネル（${invitePreview.channelId}）に ${memberIds.length}人を招待しますか？`)) return;

    setInviteStatus("sending");
    setInviteMessage("");

    try {
      const response = await fetch(`/api/local-state/pieces/${pieceId}/slack-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId: invitePreview.channelId, memberIds })
      });
      const payload = await response.json();

      if (!response.ok || !payload.ok) {
        setInviteStatus("error");
        setInviteMessage(payload.error ?? "招待に失敗しました。");
        return;
      }

      setInviteStatus("done");
      setInvitePreview(null);
      const parts = [`招待 ${payload.invitedCount}人`, `既に参加済み ${payload.alreadyMemberCount}人`];
      if (payload.missingSlackUserIdCount > 0) parts.push(`Slack ID未登録 ${payload.missingSlackUserIdCount}人`);
      if (payload.failures?.length > 0) {
        parts.push(`失敗 ${payload.failures.length}人（${payload.failures.map((item: { name: string }) => item.name).join("、")}）`);
      }
      setInviteMessage(parts.join(" / "));
    } catch {
      setInviteStatus("error");
      setInviteMessage("招待に失敗しました。");
    }
  }

  async function checkOutsiders() {
    const trimmedChannelId = (piece?.slackChannelId ?? "").trim();
    if (!trimmedChannelId) return;

    setOutsidersStatus("checking");
    setOutsidersMessage("");

    try {
      const response = await fetch(`/api/local-state/pieces/${pieceId}/slack-outsiders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId: trimmedChannelId })
      });
      const payload = await response.json();

      if (!response.ok || !payload.ok) {
        setOutsidersStatus("error");
        setOutsidersMessage(payload.error ?? "退出候補の取得に失敗しました。");
        return;
      }

      setOutsiders(payload.outsiders ?? []);
      setOutsidersStatus("done");
      setOutsidersMessage(
        payload.outsiders?.length > 0 ? "" : "この曲のメンバーから外れた参加者はいませんでした。"
      );
    } catch {
      setOutsidersStatus("error");
      setOutsidersMessage("退出候補の取得に失敗しました。");
    }
  }

  async function kickOutsider(outsider: Outsider) {
    const trimmedChannelId = (piece?.slackChannelId ?? "").trim();
    if (!trimmedChannelId) return;
    if (!confirm(`${outsider.name} をチャンネル（${trimmedChannelId}）から退出させますか？`)) return;

    setKickingMemberId(outsider.memberId);
    setOutsidersMessage("");

    try {
      const response = await fetch(`/api/local-state/pieces/${pieceId}/slack-kick`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId: trimmedChannelId, slackUserId: outsider.slackUserId })
      });
      const payload = await response.json();

      if (!response.ok || !payload.ok) {
        setOutsidersMessage(payload.error ?? "退出処理に失敗しました。");
        return;
      }

      setOutsiders((current) => current.filter((item) => item.memberId !== outsider.memberId));
    } catch {
      setOutsidersMessage("退出処理に失敗しました。");
    } finally {
      setKickingMemberId("");
    }
  }

  async function toggleMember(memberId: string, checked: boolean) {
    await localState.savePieceMembership({
      pieceId,
      memberId,
      selected: checked,
      actor: "admin"
    });
  }

  async function updateSection(memberId: string, section: string) {
    if (!piece || !piece.memberIds.includes(memberId)) return;
    if (normalizeSectionLabel(section) === (piece.memberSections[memberId] ?? "")) return;

    await localState.savePieceMembership({
      pieceId,
      memberId,
      selected: true,
      actor: "admin",
      section
    });
  }

  if (ready && !piece) {
    return (
      <main className="stack setup-page">
        <section className="panel stack">
          <Link href="/admin/setup#pieces">← 曲の設定へ戻る</Link>
          <p>この曲が見つかりませんでした。削除された可能性があります。</p>
        </section>
      </main>
    );
  }

  return (
    <main className="stack setup-page">
      <section className="panel stack">
        <div className="row">
          <Link href="/admin/setup#pieces">← 曲の設定へ戻る</Link>
          <Link href="/admin/piece-members">乗り番表で一括編集 →</Link>
        </div>
        <p className="muted">参加メンバー選択</p>
        <h1>{piece ? piece.title : "読み込み中..."}</h1>
        {piece ? <p className="muted">指揮者: {conductor?.name ?? "未設定"}</p> : null}
      </section>

      <LocalStateStatusPanel {...localState} />

      {piece ? (
        <section className="panel stack">
          <div className="section-title">
            <h2>Slackチャンネルに招待</h2>
          </div>
          <p className="muted">
            この曲に乗るメンバーのうち、まだ参加していない人をパブリックチャンネルに招待します。まず招待候補を確認してから招待します。
          </p>
          <form
            className="row"
            onSubmit={(event) => {
              event.preventDefault();
              updateChannelId(new FormData(event.currentTarget));
            }}
          >
            <input name="slackChannelId" defaultValue={piece.slackChannelId ?? ""} placeholder={"チャンネルID（例: C0123456789）"} />
            <button className="secondary" type="submit">
              チャンネルID保存
            </button>
          </form>
          <div className="row">
            <button
              className="secondary"
              type="button"
              onClick={previewInviteCandidates}
              disabled={inviteStatus === "checking" || inviteStatus === "sending" || !(piece.slackChannelId ?? "").trim()}
            >
              {inviteStatus === "checking" ? "確認中..." : "招待候補を確認"}
            </button>
          </div>
          {inviteMessage ? <p className={inviteStatus === "error" ? "error" : "notice"}>{inviteMessage}</p> : null}
          {invitePreview ? (
            <div className="stack">
              {invitePreview.channelId !== (piece.slackChannelId ?? "").trim() ? (
                <p className="error">チャンネルIDが変更されました。もう一度「招待候補を確認」してください。</p>
              ) : null}
              <p className="muted">
                招待候補 {invitePreview.candidates.length}人 / 既に参加済み {invitePreview.alreadyMemberCount}人
                {invitePreview.missingSlackUserIds.length > 0
                  ? ` / Slack ID未登録 ${invitePreview.missingSlackUserIds.length}人（招待できません）`
                  : ""}
              </p>
              {invitePreview.candidates.map((candidate) => {
                const member = state.members.find((item) => item.id === candidate.memberId);
                const section = memberSections[candidate.memberId];
                return (
                  <label className="row" key={candidate.memberId}>
                    <input
                      type="checkbox"
                      checked={selectedInviteIds.has(candidate.memberId)}
                      onChange={() => toggleInviteCandidate(candidate.memberId)}
                    />
                    <span>
                      <strong>{candidate.name}</strong>
                      <span className="muted">
                        {" "}
                        {member ? getInstrumentLabel(member.instrument) : ""}
                        {section ? ` / ${section}` : ""}
                      </span>
                    </span>
                  </label>
                );
              })}
              {invitePreview.missingSlackUserIds.length > 0 ? (
                <p className="muted">
                  Slack ID未登録: {invitePreview.missingSlackUserIds.map((item) => item.name).join("、")}
                </p>
              ) : null}
              {invitePreview.candidates.length > 0 ? (
                <div className="row">
                  <button
                    type="button"
                    onClick={inviteSelectedMembers}
                    disabled={
                      inviteStatus === "sending" ||
                      selectedInviteIds.size === 0 ||
                      invitePreview.channelId !== (piece.slackChannelId ?? "").trim()
                    }
                  >
                    {inviteStatus === "sending" ? "招待中..." : `選択した ${selectedInviteIds.size}人を招待する`}
                  </button>
                  <button className="secondary" type="button" onClick={() => setInvitePreview(null)} disabled={inviteStatus === "sending"}>
                    キャンセル
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {piece ? (
        <section className="panel stack">
          <div className="section-title">
            <h2>チャンネルからの退出</h2>
          </div>
          <p className="muted">
            チャンネルに参加しているが、この曲のメンバーから外れた人を確認して退出させます。
          </p>
          <div className="row">
            <button
              className="secondary"
              type="button"
              onClick={checkOutsiders}
              disabled={outsidersStatus === "checking" || !(piece.slackChannelId ?? "").trim()}
            >
              {outsidersStatus === "checking" ? "確認中..." : "退出候補を確認"}
            </button>
          </div>
          {outsidersMessage ? <p className={outsidersStatus === "error" ? "error" : "notice"}>{outsidersMessage}</p> : null}
          {outsiders.length > 0 ? (
            <div className="stack">
              {outsiders.map((outsider) => (
                <div className="row" key={outsider.memberId}>
                  <div>
                    <strong>{outsider.name}</strong>
                    <div className="muted">Slack ID: {outsider.slackUserId}</div>
                  </div>
                  <button
                    className="danger"
                    type="button"
                    onClick={() => kickOutsider(outsider)}
                    disabled={kickingMemberId === outsider.memberId}
                  >
                    {kickingMemberId === outsider.memberId ? "退出中..." : "退出させる"}
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {piece ? (
        <section className="panel stack">
          <div className="section-title">
            <h2>この曲に乗るメンバー</h2>
            <span className="muted">{piece.memberIds.length}人</span>
          </div>
          <p className="muted">
            ここでのチェックは奏者本人が奏者ページで行うチェックと同じ項目です。どちらで操作しても同じ参加メンバーとして扱われます。
          </p>
          <p className="muted">
            セクション（例: Fl 2nd, Tb 1st）は乗っている人だけ入力できます。楽器名を先頭に書くと、パート内で楽器ごと・番号順に並びます。乗り番を外すとセクションも消えます。
          </p>
          <datalist id={`piece-sections-${pieceId}`}>
            {sectionSuggestions.map((section) => (
              <option key={section} value={section} />
            ))}
          </datalist>
          <div className="stack">
            {sortedMembers.length === 0 ? <p className="muted">まだ奏者が登録されていません。</p> : null}
            {sortedMembers.map((member) => {
              const isSelected = piece.memberIds.includes(member.id);
              const section = piece.memberSections[member.id] ?? "";

              return (
                <div className="row" key={member.id}>
                  <label className="row">
                    <input
                      style={{ width: "auto" }}
                      type="checkbox"
                      checked={isSelected}
                      onChange={(event) => toggleMember(member.id, event.target.checked)}
                    />
                    <div>
                      <strong>{member.name}</strong>
                      <div className="muted">{getInstrumentLabel(member.instrument)}</div>
                    </div>
                  </label>
                  <input
                    // サーバーから返った値で入力欄を作り直すため、値を key に含める
                    key={`${member.id}-${isSelected}-${section}`}
                    style={{ width: "10em" }}
                    defaultValue={section}
                    disabled={!isSelected}
                    list={`piece-sections-${pieceId}`}
                    placeholder={isSelected ? "セクション" : ""}
                    aria-label={`${member.name} のセクション`}
                    onBlur={(event) => updateSection(member.id, event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
                    }}
                  />
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </main>
  );
}
