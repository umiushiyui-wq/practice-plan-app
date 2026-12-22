"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  formatPracticeDateLabel,
  compareMembersByInstrument,
  getInstrumentLabel,
  getPlannedMinutesByPiece,
  getPracticeDayLabel,
  getSortedPracticeDays,
  INSTRUMENT_OPTIONS,
  ensureDefaultUtilitySlots,
  LocalStateStatusPanel,
  makeId,
  resolvePieceTargetRange,
  useLocalPracticeState
} from "@/components/LocalPracticeApp";
import {
  buildScheduleChangeNoticeText,
  hasScheduleTimeChanged,
  type ScheduleDetails
} from "@/lib/scheduleChangeNotice";


const SETUP_SECTIONS = [
  { id: "practice-days", label: "練習日の追加" },
  { id: "members", label: "奏者の追加" },
  { id: "pieces", label: "曲の追加" }
] as const;

type SetupSectionId = (typeof SETUP_SECTIONS)[number]["id"];

type PendingScheduleChangeNotice = {
  practiceDayId: string;
  previous: ScheduleDetails;
  next: ScheduleDetails;
  respondedMemberIds: string[];
  missingSlackUserIdCount: number;
};

function readSetupSectionFromHash(): SetupSectionId {
  if (typeof window === "undefined") return "practice-days";

  const sectionId = window.location.hash.replace("#", "");
  return SETUP_SECTIONS.some((section) => section.id === sectionId) ? (sectionId as SetupSectionId) : "practice-days";
}

function PrivateDayCheckbox({ defaultChecked }: { defaultChecked: boolean }) {
  return (
    <label className="row">
      <input name="isPrivate" type="checkbox" style={{ width: "auto" }} defaultChecked={defaultChecked} />
      <span>
        非公開にする
        <span className="muted">（奏者ページ・練習表・ホーム・Slackの/出欠には出さず、出欠の入力も求めません。出欠は管理画面の参加可能時間表で入力します）</span>
      </span>
    </label>
  );
}

export function MemberPieceManagerApp() {
  const localState = useLocalPracticeState();
  const { state, updateState } = localState;
  const sortedPracticeDays = getSortedPracticeDays(state.practiceDays);
  const [selectedPieceId, setSelectedPieceId] = useState("");
  const [editingPracticeDayId, setEditingPracticeDayId] = useState("");
  const [activeSetupSection, setActiveSetupSection] = useState<SetupSectionId>("practice-days");
  const [pendingScheduleChangeNotice, setPendingScheduleChangeNotice] = useState<PendingScheduleChangeNotice | null>(
    null
  );
  const [scheduleChangeNoticeStatus, setScheduleChangeNoticeStatus] = useState<"idle" | "sending" | "sent" | "error">(
    "idle"
  );
  const [scheduleChangeNoticeMessage, setScheduleChangeNoticeMessage] = useState("");
  const [shouldResetAttendance, setShouldResetAttendance] = useState(false);

  const selectedPiece =
    state.pieces.find((piece) => piece.id === selectedPieceId) ?? state.pieces[0] ?? null;

  useEffect(() => {
    if (selectedPiece && selectedPiece.id !== selectedPieceId) {
      setSelectedPieceId(selectedPiece.id);
    }
    if (!selectedPiece && selectedPieceId) {
      setSelectedPieceId("");
    }
  }, [selectedPiece, selectedPieceId]);

  useEffect(() => {
    const syncSectionFromHash = () => setActiveSetupSection(readSetupSectionFromHash());

    syncSectionFromHash();
    window.addEventListener("hashchange", syncSectionFromHash);
    return () => window.removeEventListener("hashchange", syncSectionFromHash);
  }, []);

  const selectedPieceSummary = useMemo(() => {
    if (!selectedPiece) return null;
    const targetRange = resolvePieceTargetRange(state, selectedPiece);
    const plannedMinutes =
      getPlannedMinutesByPiece(state, {
        practiceDayIds: targetRange.days.map((day) => day.id)
      }).get(selectedPiece.id) ?? 0;

    return {
      targetRange,
      plannedMinutes,
      remainingMinutes: Math.max(0, selectedPiece.targetMinutes - plannedMinutes)
    };
  }, [selectedPiece, state]);

  function addMember(formData: FormData) {
    const name = String(formData.get("name") ?? "").trim();
    if (!name) return;
    const slackUserId = String(formData.get("slackUserId") ?? "").trim();

    const member = {
      id: makeId("m"),
      name,
      instrument: String(formData.get("instrument") ?? ""),
      part: "",
      slackUserId,
      realName: String(formData.get("realName") ?? "").trim(),
      generation: String(formData.get("generation") ?? "").normalize("NFKC").trim()
    };

    updateState({
      members: [...state.members, member],
      practiceDays: state.practiceDays.map((day) => ({
        ...day
      }))
    });
  }

  function deleteMember(memberId: string) {
    const member = state.members.find((item) => item.id === memberId);
    if (!member || !confirm(`${member.name} を削除しますか？`)) return;

    updateState({
      members: state.members.filter((item) => item.id !== memberId),
      practiceDays: state.practiceDays.map((day) => ({
        ...day,
        availabilities: day.availabilities.filter((item) => item.memberId !== memberId),
        absentMemberIds: day.absentMemberIds.filter((id) => id !== memberId),
        respondedMemberIds: day.respondedMemberIds.filter((id) => id !== memberId)
      })),
      pieces: state.pieces.map((piece) => ({
        ...piece,
        conductorId: piece.conductorId === memberId ? "" : piece.conductorId,
        memberIds: piece.memberIds.filter((id) => id !== memberId),
        memberSections: Object.fromEntries(Object.entries(piece.memberSections).filter(([id]) => id !== memberId))
      }))
    });
  }

  function updateMemberDetails(memberId: string, formData: FormData) {
    const slackUserId = String(formData.get("slackUserId") ?? "").trim();
    const realName = String(formData.get("realName") ?? "").trim();
    const generation = String(formData.get("generation") ?? "").normalize("NFKC").trim();
    updateState({
      members: state.members.map((item) =>
        item.id === memberId ? { ...item, slackUserId, realName, generation } : item
      )
    });
  }

  // パスワードはサーバー側で別管理しているので、リセットも専用APIで行う
  async function resetMemberPassword(memberId: string) {
    const member = state.members.find((item) => item.id === memberId);
    if (!member || !confirm(`${member.name} のパスワードをリセットしますか？`)) return;

    const response = await fetch("/api/local-state/member-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reset", memberId })
    });
    const payload = (await response.json().catch(() => null)) as { ok?: boolean; error?: string; passwordMemberIds?: string[] } | null;
    if (!response.ok || !payload?.ok) {
      alert(payload?.error ?? "パスワードをリセットできませんでした。");
      return;
    }
    if (payload.passwordMemberIds) localState.setPasswordMemberIds(payload.passwordMemberIds);
  }

  function addPracticeDay(formData: FormData) {
    const practiceDate = String(formData.get("practiceDate") ?? "").trim();
    if (!practiceDate) return;

    const startTime = String(formData.get("startTime") ?? "18:00");
    const endTime = String(formData.get("endTime") ?? "21:00");
    const location = String(formData.get("location") ?? "").trim();
    const isPrivate = formData.get("isPrivate") === "on";
    const id = makeId("d");

    updateState({
      selectedPracticeDayId: id,
      practiceDays: [
        ...state.practiceDays,
        {
          id,
          practiceDate,
          location,
          startTime,
          endTime,
          availabilities: [],
          absentMemberIds: [],
          respondedMemberIds: [],
          isPlanPublished: false,
          isPrivate,
          actualAvailabilities: [],
          actualAbsentMemberIds: [],
          actualRespondedMemberIds: [],
          actualAttendanceSnapshotAt: null,
          plan: ensureDefaultUtilitySlots({
            id,
            practiceDate,
            location,
            startTime,
            endTime,
            availabilities: [],
            absentMemberIds: [],
            respondedMemberIds: [],
            isPlanPublished: false,
            isPrivate,
            actualAvailabilities: [],
            actualAbsentMemberIds: [],
            actualRespondedMemberIds: [],
            actualAttendanceSnapshotAt: null,
            plan: []
          }).plan
        }
      ]
    });
  }

  function updatePracticeDayDetails(dayId: string, formData: FormData) {
    const practiceDate = String(formData.get("practiceDate") ?? "").trim();
    if (!practiceDate) return;
    const day = state.practiceDays.find((item) => item.id === dayId);
    if (!day) return;

    const previous: ScheduleDetails = {
      practiceDate: day.practiceDate,
      startTime: day.startTime,
      endTime: day.endTime,
      location: day.location
    };
    const next: ScheduleDetails = {
      practiceDate,
      location: String(formData.get("location") ?? "").trim(),
      startTime: String(formData.get("startTime") ?? day.startTime),
      endTime: String(formData.get("endTime") ?? day.endTime)
    };

    const isPrivate = formData.get("isPrivate") === "on";
    updateState({
      practiceDays: state.practiceDays.map((item) => (item.id === dayId ? { ...item, ...next, isPrivate } : item))
    });
    setEditingPracticeDayId("");
    // 非公開の日は奏者に出欠を求めていないので、日時変更のDM通知も出さない
    if (isPrivate) return;

    const respondedMemberIdSet = new Set(day.respondedMemberIds);
    const respondedMembers = state.members.filter((member) => respondedMemberIdSet.has(member.id));
    if (respondedMembers.length === 0 || !hasScheduleTimeChanged(previous, next)) return;

    setScheduleChangeNoticeStatus("idle");
    setScheduleChangeNoticeMessage("");
    setShouldResetAttendance(false);
    setPendingScheduleChangeNotice({
      practiceDayId: dayId,
      previous,
      next,
      respondedMemberIds: respondedMembers.map((member) => member.id),
      missingSlackUserIdCount: respondedMembers.filter((member) => !member.slackUserId?.trim()).length
    });
  }

  // 出欠の回答だけを消して未回答に戻す。練習計画と出欠記録(actual*)は残す。
  function resetPracticeDayAttendance(dayId: string) {
    updateState({
      practiceDays: state.practiceDays.map((day) =>
        day.id === dayId ? { ...day, availabilities: [], absentMemberIds: [], respondedMemberIds: [] } : day
      )
    });
  }

  function closeScheduleChangeNoticeWithoutDm(notice: PendingScheduleChangeNotice) {
    setPendingScheduleChangeNotice(null);
    if (!shouldResetAttendance) return;

    resetPracticeDayAttendance(notice.practiceDayId);
    setScheduleChangeNoticeStatus("sent");
    setScheduleChangeNoticeMessage(`${notice.respondedMemberIds.length}人の出欠入力をリセットしました（DMは送信していません）。`);
  }

  async function sendScheduleChangeNotice(notice: PendingScheduleChangeNotice) {
    setScheduleChangeNoticeStatus("sending");
    setScheduleChangeNoticeMessage("");
    if (shouldResetAttendance) {
      resetPracticeDayAttendance(notice.practiceDayId);
    }

    try {
      const response = await fetch(`/api/local-state/practice-days/${notice.practiceDayId}/schedule-change-notice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          previous: notice.previous,
          next: notice.next,
          resetAttendance: shouldResetAttendance,
          targetMemberIds: notice.respondedMemberIds
        })
      });
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
        sentCount?: number;
        failedCount?: number;
        missingSlackUserIdCount?: number;
      } | null;

      if (!response.ok) {
        throw new Error(payload?.error ?? "Slack通知を送信できませんでした。");
      }

      setPendingScheduleChangeNotice(null);
      setScheduleChangeNoticeStatus("sent");
      setScheduleChangeNoticeMessage(
        `${shouldResetAttendance ? "出欠入力をリセットしました。" : ""}練習日時変更のSlack通知: 送信 ${payload?.sentCount ?? 0}人 / Slack ID未登録 ${payload?.missingSlackUserIdCount ?? 0}人 / 失敗 ${payload?.failedCount ?? 0}人`
      );
    } catch (error) {
      setScheduleChangeNoticeStatus("error");
      setScheduleChangeNoticeMessage(error instanceof Error ? error.message : "Slack通知を送信できませんでした。");
    }
  }

  function deletePracticeDay(dayId: string) {
    const day = state.practiceDays.find((item) => item.id === dayId);
    if (!day || !confirm(`${getPracticeDayLabel(day)} を削除しますか？この日の出欠と練習計画も削除されます。`)) return;

    const nextPracticeDays = state.practiceDays.filter((item) => item.id !== dayId);
    const sortedNextPracticeDays = getSortedPracticeDays(nextPracticeDays);
    const fallbackStartDayId = sortedNextPracticeDays[0]?.id ?? null;
    const fallbackEndDayId = sortedNextPracticeDays[sortedNextPracticeDays.length - 1]?.id ?? null;

    updateState({
      selectedPracticeDayId:
        state.selectedPracticeDayId === dayId ? fallbackStartDayId ?? "" : state.selectedPracticeDayId,
      practiceDays: nextPracticeDays,
      pieces: state.pieces.map((piece) => ({
        ...piece,
        targetRangeStartDayId: piece.targetRangeStartDayId === dayId ? fallbackStartDayId : piece.targetRangeStartDayId,
        targetRangeEndDayId: piece.targetRangeEndDayId === dayId ? fallbackEndDayId : piece.targetRangeEndDayId
      }))
    });

    if (editingPracticeDayId === dayId) {
      setEditingPracticeDayId("");
    }
  }

  function addPiece(formData: FormData) {
    const title = String(formData.get("title") ?? "").trim();
    if (!title) return;

    const conductorId = String(formData.get("conductorId") ?? "").trim();
    const pieceId = makeId("p");

    updateState({
      pieces: [
        ...state.pieces,
        {
          id: pieceId,
          title,
          conductorId,
          memberIds: [],
          memberSections: {},
          targetMinutes: 60,
          dailyMaxMinutes: 45,
          targetRangeStartDayId: sortedPracticeDays[0]?.id ?? null,
          targetRangeEndDayId: sortedPracticeDays[sortedPracticeDays.length - 1]?.id ?? null
        }
      ]
    });

    setSelectedPieceId(pieceId);
  }

  function updateSelectedPiece(formData: FormData) {
    if (!selectedPiece) return;
    const title = String(formData.get("title") ?? "").trim();
    if (!title) return;

    updateState({
      pieces: state.pieces.map((piece) =>
        piece.id === selectedPiece.id
          ? {
              ...piece,
              title,
              conductorId: String(formData.get("conductorId") ?? ""),
              targetMinutes: Number(formData.get("targetMinutes") ?? 60),
              dailyMaxMinutes: Number(formData.get("dailyMaxMinutes") ?? 45),
              targetRangeStartDayId: String(formData.get("targetRangeStartDayId") ?? "") || null,
              targetRangeEndDayId: String(formData.get("targetRangeEndDayId") ?? "") || null
            }
          : piece
      )
    });
  }

  function clearPieceSettings(pieceId: string) {
    const piece = state.pieces.find((item) => item.id === pieceId);
    if (!piece || !confirm(`${piece.title} の練習時間と期間設定を消去しますか？`)) return;

    updateState({
      pieces: state.pieces.map((item) =>
        item.id === pieceId
          ? {
              ...item,
              conductorId: "",
              memberIds: [],
              memberSections: {},
              targetMinutes: 60,
              dailyMaxMinutes: 45,
              targetRangeStartDayId: sortedPracticeDays[0]?.id ?? null,
              targetRangeEndDayId: sortedPracticeDays[sortedPracticeDays.length - 1]?.id ?? null
            }
          : item
      ),
      practiceDays: state.practiceDays.map((day) => ({
        ...day,
        plan: day.plan.filter((slot) => slot.pieceId !== pieceId)
      })),
      recentMinutes: Object.fromEntries(Object.entries(state.recentMinutes).filter(([id]) => id !== pieceId))
    });
  }

  function deletePiece(pieceId: string) {
    const piece = state.pieces.find((item) => item.id === pieceId);
    if (!piece || !confirm(`${piece.title} を曲一覧から削除しますか？`)) return;

    const nextPieces = state.pieces.filter((item) => item.id !== piece.id);
    updateState({
      pieces: nextPieces,
      practiceDays: state.practiceDays.map((day) => ({
        ...day,
        plan: day.plan.filter((slot) => slot.pieceId !== piece.id)
      })),
      recentMinutes: Object.fromEntries(Object.entries(state.recentMinutes).filter(([id]) => id !== piece.id))
    });

    if (selectedPieceId === piece.id) {
      setSelectedPieceId(nextPieces[0]?.id ?? "");
    }
  }

  const defaultStartDayId = sortedPracticeDays[0]?.id ?? "";
  const defaultEndDayId = sortedPracticeDays[sortedPracticeDays.length - 1]?.id ?? "";

  function selectSetupSection(sectionId: SetupSectionId) {
    setActiveSetupSection(sectionId);
    window.history.replaceState(null, "", `#${sectionId}`);
  }

  return (
    <main className="stack setup-page">
      <section className="panel stack">
        <p className="muted">準備ページ</p>
        <h1>メンバー・練習日・曲の追加</h1>
        <p>このページでは、計画を作る前の準備だけをまとめて進めます。上から順番に埋めれば迷わない流れにしています。</p>
        <div className="row">
          <Link className="button secondary" href="/admin">
            練習計画の画面へ
          </Link>
          <Link className="button secondary" href="/admin/piece-members">
            乗り番表で一括編集
          </Link>
        </div>
      </section>

      <LocalStateStatusPanel {...localState} />

      <nav className="setup-section-tabs" aria-label="追加項目">
        {SETUP_SECTIONS.map((section) => (
          <button
            className={`secondary setup-section-tab${activeSetupSection === section.id ? " is-active" : ""}`}
            key={section.id}
            type="button"
            onClick={() => selectSetupSection(section.id)}
          >
            {section.label}
          </button>
        ))}
      </nav>

      <div className="stack">
        {activeSetupSection === "members" ? (
        <section id="members" className="panel stack">
          <div className="section-title">
            <p className="muted">Step 1</p>
            <h2>奏者を追加</h2>
          </div>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              addMember(new FormData(event.currentTarget));
              event.currentTarget.reset();
            }}
          >
            <input name="name" placeholder="名前（ニックネーム可・画面に表示される名前）" required />
            <input name="realName" placeholder="本名（任意）" />
            <input name="generation" placeholder="期（任意・例: 45）" />
            <select name="instrument" defaultValue="" required>
              <option value="" disabled>
                楽器を選択
              </option>
              {INSTRUMENT_OPTIONS.map((instrument) => (
                <option key={instrument} value={instrument}>
                  {instrument}
                </option>
              ))}
            </select>
            <input name="slackUserId" placeholder={"Slack ID\uff08\u4f8b: U012ABCDEF\uff09"} />
            <button type="submit">奏者を追加</button>
          </form>
          <details className="fold-panel" open>
            <summary>
              現在の奏者
              <span className="muted">{state.members.length}人</span>
            </summary>
            <div className="fold-panel-body stack">
              {state.members.length === 0 ? <p className="muted">まだ奏者は登録されていません。</p> : null}
              {[...state.members].sort(compareMembersByInstrument).map((member) => (
                <div className="row" key={member.id}>
                  <div>
                    <strong>{member.name}</strong>
                    <div className="muted">
                      {getInstrumentLabel(member.instrument)}
                      {member.part ? ` / ${member.part}` : ""}
                    </div>
                    <div className="muted">{localState.passwordMemberIds.includes(member.id) ? "\u30d1\u30b9\u30ef\u30fc\u30c9\u8a2d\u5b9a\u6e08\u307f" : "\u521d\u56de\u30ed\u30b0\u30a4\u30f3\u6642\u306b\u8a2d\u5b9a"}</div>
                    <div className="muted">{member.slackUserId ? `Slack ID: ${member.slackUserId}` : "Slack ID\u672a\u767b\u9332"}</div>
                    <div className="muted">
                      {member.generation ? `${member.generation}${/^\d+$/.test(member.generation) ? "期" : ""}` : "期 未入力"}
                      {" / "}
                      {member.realName ? `本名: ${member.realName}` : "本名 未入力"}
                    </div>
                  </div>
                  <form
                    className="row member-slack-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      updateMemberDetails(member.id, new FormData(event.currentTarget));
                    }}
                  >
                    <input name="generation" defaultValue={member.generation ?? ""} placeholder="期" aria-label={`${member.name} の期`} />
                    <input name="realName" defaultValue={member.realName ?? ""} placeholder="本名" aria-label={`${member.name} の本名`} />
                    <input name="slackUserId" defaultValue={member.slackUserId ?? ""} placeholder="Slack ID" aria-label={`${member.name} のSlack ID`} />
                    <button className="secondary" type="submit">
                      保存
                    </button>
                  </form>
                  <div className="row">
                    <button className="secondary" type="button" onClick={() => resetMemberPassword(member.id)}>
                      パスワードリセット
                    </button>
                    <button className="danger" type="button" onClick={() => deleteMember(member.id)}>
                      削除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </details>
        </section>
        ) : null}

        {activeSetupSection === "practice-days" ? (
        <section id="practice-days" className="panel stack">
          <div className="section-title">
            <p className="muted">Step 2</p>
            <h2>練習日を追加</h2>
          </div>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              addPracticeDay(new FormData(event.currentTarget));
              event.currentTarget.reset();
            }}
          >
            <label>
              日付
              <input name="practiceDate" type="date" required />
            </label>
            <label>
              練習場所
              <input name="location" placeholder="例: 市民ホール" />
            </label>
            <div className="date-time-grid">
              <label>
                開始
                <input name="startTime" type="time" step="300" defaultValue="18:00" required />
              </label>
              <label>
                終了
                <input name="endTime" type="time" step="300" defaultValue="21:00" required />
              </label>
            </div>
            <PrivateDayCheckbox defaultChecked={false} />
            <button type="submit">練習日を追加</button>
          </form>
          {scheduleChangeNoticeStatus === "sent" && scheduleChangeNoticeMessage ? (
            <div className="notice">{scheduleChangeNoticeMessage}</div>
          ) : null}
          <details className="fold-panel" open>
            <summary>
              入力済みの練習日
              <span className="muted">{sortedPracticeDays.length}日</span>
            </summary>
            <div className="fold-panel-body stack">
              {sortedPracticeDays.length === 0 ? <p className="muted">まだ練習日はありません。</p> : null}
              {sortedPracticeDays.map((day) => {
                const isEditing = editingPracticeDayId === day.id;

                return (
                  <div className="stack setup-edit-form" key={day.id}>
                    <div className="row setup-practice-day-row">
                      <div className="setup-practice-day-summary">
                        <strong>{formatPracticeDateLabel(day.practiceDate)}</strong>
                        {day.isPrivate ? <span className="status-pill">🔒非公開</span> : null}
                        <span className="muted">{day.startTime} - {day.endTime}</span>
                        {day.location.trim() ? <span className="muted">＠{day.location.trim()}</span> : null}
                      </div>
                      <div className="row">
                        <button
                          className="secondary"
                          type="button"
                          onClick={() => setEditingPracticeDayId(isEditing ? "" : day.id)}
                        >
                          {isEditing ? "閉じる" : "編集する"}
                        </button>
                        <button className="danger" type="button" onClick={() => deletePracticeDay(day.id)}>
                          削除
                        </button>
                      </div>
                    </div>
                    {isEditing ? (
                      <form
                        className="stack"
                        onSubmit={(event) => {
                          event.preventDefault();
                          updatePracticeDayDetails(day.id, new FormData(event.currentTarget));
                        }}
                      >
                        <label>
                          日付
                          <input name="practiceDate" type="date" defaultValue={day.practiceDate} required />
                        </label>
                        <div className="date-time-grid">
                          <label>
                            開始
                            <input name="startTime" type="time" step="300" defaultValue={day.startTime} required />
                          </label>
                          <label>
                            終了
                            <input name="endTime" type="time" step="300" defaultValue={day.endTime} required />
                          </label>
                          <label>
                            練習場所
                            <input name="location" defaultValue={day.location} placeholder="例: 市民ホール" />
                          </label>
                        </div>
                        <PrivateDayCheckbox defaultChecked={day.isPrivate} />
                        <button type="submit">この練習日を保存</button>
                      </form>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </details>
        </section>
        ) : null}

        {pendingScheduleChangeNotice ? (
          <div
            className="modal-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="練習日時変更の通知確認"
            onClick={(event) => {
              if (event.target === event.currentTarget && scheduleChangeNoticeStatus !== "sending") {
                setPendingScheduleChangeNotice(null);
              }
            }}
          >
            <div className="modal-card stack">
              <h2>出欠入力済みの人にSlackで知らせますか？</h2>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={shouldResetAttendance}
                  disabled={scheduleChangeNoticeStatus === "sending"}
                  onChange={(event) => setShouldResetAttendance(event.target.checked)}
                />
                この練習日の出欠入力をリセットする（{pendingScheduleChangeNotice.respondedMemberIds.length}人を未回答に戻す）
              </label>
              <p className="muted">
                この練習日に出欠入力済みの {pendingScheduleChangeNotice.respondedMemberIds.length}人 に、Slack botから次のDMを送ります。
                {pendingScheduleChangeNotice.missingSlackUserIdCount > 0
                  ? `（うち ${pendingScheduleChangeNotice.missingSlackUserIdCount}人 はSlack ID未登録のため送信されません）`
                  : null}
              </p>
              <pre className="notice" style={{ whiteSpace: "pre-wrap", margin: 0, fontFamily: "inherit" }}>
                {buildScheduleChangeNoticeText(
                  pendingScheduleChangeNotice.practiceDayId,
                  pendingScheduleChangeNotice.previous,
                  pendingScheduleChangeNotice.next,
                  shouldResetAttendance
                )}
              </pre>
              {scheduleChangeNoticeStatus === "error" && scheduleChangeNoticeMessage ? (
                <div className="error">{scheduleChangeNoticeMessage}</div>
              ) : null}
              <div className="row">
                <button
                  type="button"
                  disabled={scheduleChangeNoticeStatus === "sending"}
                  onClick={() => sendScheduleChangeNotice(pendingScheduleChangeNotice)}
                >
                  {scheduleChangeNoticeStatus === "sending"
                    ? "送信中..."
                    : shouldResetAttendance
                      ? "リセットしてDMを送信"
                      : "DMを送信する"}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={scheduleChangeNoticeStatus === "sending"}
                  onClick={() => closeScheduleChangeNoticeWithoutDm(pendingScheduleChangeNotice)}
                >
                  {shouldResetAttendance ? "リセットのみ（DMは送らない）" : "送信しない"}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {activeSetupSection === "pieces" ? (
        <section id="pieces" className="panel stack">
          <div className="section-title">
            <p className="muted">Step 3</p>
            <h2>曲を追加して設定する</h2>
          </div>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              addPiece(new FormData(event.currentTarget));
              event.currentTarget.reset();
            }}
          >
            <input name="title" placeholder="曲名" required />
            <select name="conductorId" required defaultValue="">
              <option value="" disabled>
                指揮者を選択
              </option>
              {[...state.members].sort(compareMembersByInstrument).map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
            <button type="submit">曲を追加</button>
          </form>
          <details className="fold-panel" open>
            <summary>
              追加済みの曲
              <span className="muted">{state.pieces.length}曲</span>
            </summary>
            <div className="fold-panel-body stack">
              {state.pieces.length === 0 ? <p className="muted">まだ曲はありません。</p> : null}
              {state.pieces.map((piece) => (
                <button
                  key={piece.id}
                  type="button"
                  className={`piece-select-button${selectedPiece?.id === piece.id ? " is-active" : ""}`}
                  onClick={() => setSelectedPieceId(piece.id)}
                >
                  <span>{piece.title}</span>
                  <span className="muted">{state.members.find((member) => member.id === piece.conductorId)?.name ?? "指揮者未設定"}</span>
                </button>
              ))}
            </div>
          </details>

          {selectedPiece ? (
            <section className="panel subtle-panel stack" key={selectedPiece.id}>
              <div className="row">
                <div>
                  <p className="muted">選択中の曲</p>
                  <h3>{selectedPiece.title}</h3>
                </div>
                <div className="row">
                  <Link className="button secondary" href={`/admin/pieces/${selectedPiece.id}`}>
                    参加メンバーを選択（{selectedPiece.memberIds.length}人）
                  </Link>
                  <button className="secondary" type="button" onClick={() => clearPieceSettings(selectedPiece.id)}>
                    練習時間などの項目を消去
                  </button>
                  <button className="danger" type="button" onClick={() => deletePiece(selectedPiece.id)}>
                    曲を削除
                  </button>
                </div>
              </div>

              {selectedPieceSummary ? (
                <div className="plan-summary-grid setup-summary-grid">
                  <article className="plan-stat-card">
                    <span className="plan-stat-label">対象期間</span>
                    <strong>{selectedPieceSummary.targetRange.days.length}</strong>
                    <span className="muted">{selectedPieceSummary.targetRange.label}</span>
                  </article>
                  <article className="plan-stat-card">
                    <span className="plan-stat-label">期間目標</span>
                    <strong>{selectedPiece.targetMinutes}分</strong>
                    <span className="muted">期間全体で確保したい時間</span>
                  </article>
                  <article className="plan-stat-card">
                    <span className="plan-stat-label">現在</span>
                    <strong>{selectedPieceSummary.plannedMinutes}分</strong>
                    <span className="muted">計画に入っている時間</span>
                  </article>
                  <article className="plan-stat-card">
                    <span className="plan-stat-label">残り</span>
                    <strong>{selectedPieceSummary.remainingMinutes}分</strong>
                    <span className="muted">まだ必要な時間</span>
                  </article>
                </div>
              ) : null}

              <form
                className="stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  updateSelectedPiece(new FormData(event.currentTarget));
                }}
              >
                <label>
                  曲名
                  <input name="title" defaultValue={selectedPiece.title} required />
                </label>
                <label>
                  指揮者
                  <select name="conductorId" defaultValue={selectedPiece.conductorId}>
                    <option value="">指揮者を選択</option>
                    {[...state.members].sort(compareMembersByInstrument).map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="date-time-grid">
                  <label>
                    期間の開始日
                    <select
                      name="targetRangeStartDayId"
                      defaultValue={selectedPiece.targetRangeStartDayId ?? defaultStartDayId}
                      disabled={sortedPracticeDays.length === 0}
                    >
                      {sortedPracticeDays.map((day) => (
                        <option key={day.id} value={day.id}>
                          {getPracticeDayLabel(day)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    期間の終了日
                    <select
                      name="targetRangeEndDayId"
                      defaultValue={selectedPiece.targetRangeEndDayId ?? defaultEndDayId}
                      disabled={sortedPracticeDays.length === 0}
                    >
                      {sortedPracticeDays.map((day) => (
                        <option key={day.id} value={day.id}>
                          {getPracticeDayLabel(day)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label>
                  その期間で確保したい練習時間
                  <input name="targetMinutes" type="number" min="0" step="5" defaultValue={selectedPiece.targetMinutes} />
                </label>
                <label>
                  1日の最大練習時間
                  <input
                    name="dailyMaxMinutes"
                    type="number"
                    min="15"
                    step="5"
                    defaultValue={selectedPiece.dailyMaxMinutes}
                  />
                </label>
                <button type="submit">この曲の設定を保存</button>
              </form>
            </section>
          ) : (
            <div className="plan-empty-state">
              <strong>曲を選ぶと、ここに設定欄が出ます。</strong>
              <p className="muted">まず上の「追加済みの曲」から 1 曲選んでください。</p>
            </div>
          )}

          <div className="stack setup-piece-list">
            <strong>現在の曲</strong>
            {state.pieces.length === 0 ? <p className="muted">まだ曲はありません。</p> : null}
            {state.pieces.map((piece) => {
              const targetRange = resolvePieceTargetRange(state, piece);
              const plannedMinutes =
                getPlannedMinutesByPiece(state, {
                  practiceDayIds: targetRange.days.map((day) => day.id)
                }).get(piece.id) ?? 0;
              const remainingMinutes = Math.max(0, piece.targetMinutes - plannedMinutes);

              return (
                <div className="row setup-piece-row" key={piece.id}>
                  <div>
                    <strong>{piece.title}</strong>
                    <div className="muted">
                      指揮者: {state.members.find((member) => member.id === piece.conductorId)?.name ?? "未設定"}
                    </div>
                    <div className="muted">対象期間: {targetRange.label}</div>
                    <div className="muted">
                      期間目標 {piece.targetMinutes}分 / 現在 {plannedMinutes}分 / 残り {remainingMinutes}分
                    </div>
                    <div className="muted">参加メンバー: {piece.memberIds.length}人</div>
                  </div>
                  <div className="row">
                    <button className="secondary setup-piece-edit-button" type="button" onClick={() => setSelectedPieceId(piece.id)}>
                      この曲を編集
                    </button>
                    <Link className="button secondary setup-piece-edit-button" href={`/admin/pieces/${piece.id}`}>
                      参加メンバー
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
        ) : null}
      </div>
    </main>
  );
}

