import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { appendHistoryEntry } from "@/lib/history";
import { joinConversation, openSlackConversation, postSlackMessage } from "@/lib/slack";

export const runtime = "nodejs";

const STATE_KEY = process.env.LOCAL_STATE_KEY ?? "nagosui:local-practice-state";
const STORAGE_NOT_CONFIGURED_MESSAGE = "Redis/KV storage is not configured";
const MAX_TEXT_LENGTH = 3000;
const MAX_DM_RECIPIENTS = 150;

type StoredLocalState = {
  state: unknown;
  updatedAt: string;
};

type MemberLike = {
  id?: unknown;
  name?: unknown;
  slackUserId?: unknown;
};

function redisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

function canUseFileFallback() {
  return process.env.NODE_ENV !== "production";
}

function normalizeStoredState(value: unknown): { state: unknown | null; updatedAt: string | null } {
  if (!value || typeof value !== "object") {
    return { state: value ?? null, updatedAt: null };
  }

  const maybeStored = value as Partial<StoredLocalState>;
  if ("state" in maybeStored) {
    return {
      state: maybeStored.state ?? null,
      updatedAt: typeof maybeStored.updatedAt === "string" ? maybeStored.updatedAt : null
    };
  }

  return { state: value, updatedAt: null };
}

async function readFromRedis() {
  const redis = redisConfig();
  if (!redis) throw new Error(STORAGE_NOT_CONFIGURED_MESSAGE);

  const response = await fetch(`${redis.url}/get/${encodeURIComponent(STATE_KEY)}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${redis.token}`
    },
    cache: "no-store"
  });

  if (!response.ok) {
    throw new Error(`Upstash read failed: ${response.status}`);
  }

  const payload = (await response.json()) as { result?: string | null };
  return payload.result ? normalizeStoredState(JSON.parse(payload.result)) : { state: null, updatedAt: null };
}

async function localStatePath() {
  const path = await import("node:path");
  return path.join(process.cwd(), ".data", "local-practice-state.json");
}

async function readFromFile() {
  try {
    const fs = await import("node:fs/promises");
    const content = await fs.readFile(await localStatePath(), "utf8");
    return normalizeStoredState(JSON.parse(content));
  } catch {
    return { state: null, updatedAt: null };
  }
}

async function readCurrentState() {
  if (redisConfig()) return readFromRedis();
  if (canUseFileFallback()) return readFromFile();
  throw new Error(STORAGE_NOT_CONFIGURED_MESSAGE);
}

function getMembers(state: unknown) {
  if (!state || typeof state !== "object") return [];
  const members = (state as { members?: MemberLike[] }).members;
  if (!Array.isArray(members)) return [];
  return members
    .filter((member) => typeof member.id === "string")
    .map((member) => ({
      id: member.id as string,
      name: typeof member.name === "string" ? member.name : "",
      slackUserId: typeof member.slackUserId === "string" ? member.slackUserId.trim() : ""
    }));
}

// 管理画面から、なごまる（Bot）で任意のメッセージを送る。
// mode "channel": 指定チャンネルに投稿 / mode "dm": 選んだメンバーに一人ずつDM（Slack IDはサーバー側の名簿から引く）
export async function POST(request: Request) {
  try {
    if (!config.slackBotToken) {
      return NextResponse.json({ error: "SLACK_BOT_TOKEN が未設定です。" }, { status: 500 });
    }
    const botToken = config.slackBotToken;

    const body = (await request.json().catch(() => null)) as
      | { mode?: unknown; channelId?: unknown; memberIds?: unknown; text?: unknown }
      | null;
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) {
      return NextResponse.json({ error: "メッセージを入力してください。" }, { status: 400 });
    }
    if (text.length > MAX_TEXT_LENGTH) {
      return NextResponse.json({ error: `メッセージは${MAX_TEXT_LENGTH}文字以内にしてください。` }, { status: 400 });
    }

    if (body?.mode === "channel") {
      const channelId = typeof body.channelId === "string" ? body.channelId.trim() : "";
      if (!channelId) {
        return NextResponse.json({ error: "チャンネルIDを入力してください。" }, { status: 400 });
      }

      let posted = await postSlackMessage({ botToken, channel: channelId, text });
      if (!posted.ok && posted.error === "not_in_channel") {
        const joined = await joinConversation({ botToken, channel: channelId });
        if (joined.ok) posted = await postSlackMessage({ botToken, channel: channelId, text });
      }

      const summary = posted.ok ? `チャンネル ${channelId} に投稿` : `チャンネル ${channelId} への投稿に失敗（${posted.error ?? "post_failed"}）`;
      await appendHistoryEntry({
        category: "slack",
        kind: "custom-message",
        practiceDayId: "",
        practiceDateLabel: "-",
        success: Boolean(posted.ok),
        summary,
        detail: text.slice(0, 200)
      }).catch(() => null);

      if (!posted.ok) {
        return NextResponse.json(
          { error: `投稿に失敗しました（${posted.error ?? "post_failed"}）。Botがチャンネルに参加しているか確認してください。` },
          { status: 502 }
        );
      }
      return NextResponse.json({ ok: true, summary });
    }

    if (body?.mode === "dm") {
      const memberIds = Array.isArray(body.memberIds)
        ? Array.from(new Set(body.memberIds.filter((id): id is string => typeof id === "string")))
        : [];
      if (memberIds.length === 0) {
        return NextResponse.json({ error: "送り先のメンバーを選んでください。" }, { status: 400 });
      }
      if (memberIds.length > MAX_DM_RECIPIENTS) {
        return NextResponse.json({ error: `一度に送れるのは${MAX_DM_RECIPIENTS}人までです。` }, { status: 400 });
      }

      const current = await readCurrentState();
      const memberById = new Map(getMembers(current.state).map((member) => [member.id, member]));
      const failures: Array<{ memberId: string; name: string; error: string }> = [];
      let sentCount = 0;

      for (const memberId of memberIds) {
        const member = memberById.get(memberId);
        if (!member) {
          failures.push({ memberId, name: memberId, error: "member_not_found" });
          continue;
        }
        if (!member.slackUserId) {
          failures.push({ memberId, name: member.name, error: "Slack ID未登録" });
          continue;
        }
        const conversation = await openSlackConversation({ botToken, userId: member.slackUserId });
        const dmChannel = conversation.channel?.id;
        if (!conversation.ok || !dmChannel) {
          failures.push({ memberId, name: member.name, error: conversation.error ?? "dm_open_failed" });
          continue;
        }
        const posted = await postSlackMessage({ botToken, channel: dmChannel, text });
        if (posted.ok) sentCount += 1;
        else failures.push({ memberId, name: member.name, error: posted.error ?? "post_failed" });
      }

      const summary = `DM 送信 ${sentCount}人 / 失敗 ${failures.length}人`;
      await appendHistoryEntry({
        category: "slack",
        kind: "custom-message",
        practiceDayId: "",
        practiceDateLabel: "-",
        success: failures.length === 0,
        summary,
        detail: [
          failures.length > 0 ? `失敗: ${failures.map((failure) => `${failure.name}(${failure.error})`).join("、")}` : "",
          text.slice(0, 200)
        ]
          .filter(Boolean)
          .join(" / ")
      }).catch(() => null);

      return NextResponse.json({ ok: true, sentCount, failures, summary });
    }

    return NextResponse.json({ error: "送り先の種類が不正です。" }, { status: 400 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "メッセージを送信できませんでした。" },
      { status: 500 }
    );
  }
}
