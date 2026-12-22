import { NextRequest, NextResponse } from "next/server";
import { getPieceAssignmentSignature, normalizePieceConfirmations } from "@/lib/pieceConfirmation";

export const runtime = "nodejs";

const STATE_KEY = process.env.LOCAL_STATE_KEY ?? "nagosui:local-practice-state";
const STORAGE_NOT_CONFIGURED_MESSAGE = "Redis/KV storage is not configured";

type StoredLocalState = {
  state: unknown;
  updatedAt: string;
};

type AppStateLike = {
  pieces?: unknown[];
  members?: Array<{ id?: unknown }>;
  pieceConfirmations?: unknown;
  [key: string]: unknown;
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

function makeStoredState(state: unknown): StoredLocalState {
  return {
    state: state ?? null,
    updatedAt: new Date().toISOString()
  };
}

async function readFromRedis() {
  const config = redisConfig();
  if (!config) throw new Error(STORAGE_NOT_CONFIGURED_MESSAGE);

  const response = await fetch(`${config.url}/get/${encodeURIComponent(STATE_KEY)}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${config.token}`
    },
    cache: "no-store"
  });

  if (!response.ok) {
    throw new Error(`Upstash read failed: ${response.status}`);
  }

  const payload = (await response.json()) as { result?: string | null };
  return payload.result ? normalizeStoredState(JSON.parse(payload.result)) : { state: null, updatedAt: null };
}

async function writeToRedis(state: unknown) {
  const config = redisConfig();
  if (!config) throw new Error(STORAGE_NOT_CONFIGURED_MESSAGE);
  const stored = makeStoredState(state);

  const response = await fetch(`${config.url}/set/${encodeURIComponent(STATE_KEY)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.token}`,
      "Content-Type": "text/plain"
    },
    body: JSON.stringify(stored)
  });

  if (!response.ok) {
    throw new Error(`Upstash write failed: ${response.status}`);
  }

  return stored;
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

async function writeToFile(state: unknown) {
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const stored = makeStoredState(state);
  const statePath = await localStatePath();
  await fs.mkdir(path.dirname(statePath), { recursive: true });
  await fs.writeFile(statePath, JSON.stringify(stored, null, 2), "utf8");
  return stored;
}

function readCurrentStateAllowed() {
  return redisConfig() || canUseFileFallback();
}

async function readCurrentState() {
  return redisConfig() ? await readFromRedis() : await readFromFile();
}

async function writeCurrentState(state: unknown) {
  return redisConfig() ? await writeToRedis(state) : await writeToFile(state);
}

// 奏者が「乗り番を確認しました」をつける／外す。
// signature は奏者の画面に表示していた乗り番。サーバーの今の乗り番と違えば（確認中に管理者が変更した）409 を返す。
export async function POST(request: NextRequest) {
  try {
    if (!readCurrentStateAllowed()) {
      return NextResponse.json({ error: STORAGE_NOT_CONFIGURED_MESSAGE }, { status: 500 });
    }

    const body = (await request.json().catch(() => null)) as
      | { memberId?: unknown; confirmed?: unknown; signature?: unknown }
      | null;
    const memberId = typeof body?.memberId === "string" ? body.memberId : "";
    const confirmed = body?.confirmed;
    const signature = typeof body?.signature === "string" ? body.signature : null;
    if (!memberId || typeof confirmed !== "boolean" || (confirmed && signature === null)) {
      return NextResponse.json({ error: "Invalid piece confirmation" }, { status: 400 });
    }

    const current = await readCurrentState();
    if (!current.state || typeof current.state !== "object") {
      return NextResponse.json({ error: "State was not found" }, { status: 404 });
    }
    const appState = current.state as AppStateLike;
    const members = Array.isArray(appState.members) ? appState.members : [];
    if (!members.some((member) => member.id === memberId)) {
      return NextResponse.json({ error: "Member was not found" }, { status: 404 });
    }

    const pieces = Array.isArray(appState.pieces) ? (appState.pieces as Parameters<typeof getPieceAssignmentSignature>[0]) : [];
    const currentSignature = getPieceAssignmentSignature(pieces, memberId);
    if (confirmed && signature !== currentSignature) {
      return NextResponse.json(
        { error: "乗り番が更新されています。表示を更新してから、もう一度確認してください。", state: current.state, updatedAt: current.updatedAt },
        { status: 409 }
      );
    }

    const pieceConfirmations = normalizePieceConfirmations(appState.pieceConfirmations);
    if (confirmed) {
      pieceConfirmations[memberId] = { confirmedAt: new Date().toISOString(), signature: currentSignature };
    } else {
      delete pieceConfirmations[memberId];
    }

    const stored = await writeCurrentState({ ...appState, pieceConfirmations });
    return NextResponse.json({ ok: true, state: stored.state, updatedAt: stored.updatedAt });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update piece confirmation" },
      { status: 500 }
    );
  }
}
