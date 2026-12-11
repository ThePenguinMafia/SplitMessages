/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { MessageObject, SendMessageOptions } from "@api/MessageEvents";
import { insertTextIntoChatInputBox } from "@utils/discord";
import { proxyLazy } from "@utils/lazy";
import { Logger } from "@utils/Logger";
import { sleep } from "@utils/misc";
import { MessageActions, showToast, zustandCreate } from "@webpack/common";

import { settings } from "./settings";

const logger = new Logger("SplitLargeMessages");

const UNDO_DELETE_DELAY = 300;

export type Phase = "sending" | "sent" | "undoing" | "undone" | "redoing";

export interface SplitBatch {
    id: number;
    phase: Phase;
    chunks: string[];
    sentMessageIds: string[];
    message: MessageObject;
    // Reply and sticker info reused on redo. Draft uploads are consumed by the first send, so they aren't kept
    originalOptions: SendMessageOptions;
}

type SplitBatchInput = Omit<SplitBatch, "id" | "phase" | "sentMessageIds">;

interface ChannelEntry {
    batch: SplitBatch;
    // Keeps parts of separate oversized messages in the same channel from interleaving
    tail: Promise<void>;
}

interface BatchesState {
    channels: Record<string, ChannelEntry>;
}

interface BatchesStore {
    <T>(selector: (state: BatchesState) => T): T;
    getState(): BatchesState;
    setState(update: (state: BatchesState) => BatchesState): void;
}

interface SendResponse {
    body?: { id?: string; };
}

interface RestError {
    status?: number;
}

const useBatchesStore = proxyLazy((): BatchesStore => zustandCreate((): BatchesState => ({ channels: {} })));

let nextBatchId = 0;

export const isBusy = (phase: Phase) => phase === "sending" || phase === "undoing" || phase === "redoing";

export function useBatch(channelId: string) {
    return useBatchesStore(state => state.channels[channelId]?.batch);
}

function getBatch(channelId: string, id: number) {
    const batch = useBatchesStore.getState().channels[channelId]?.batch;
    return batch?.id === id ? batch : undefined;
}

function updateBatch(channelId: string, id: number, update: Partial<SplitBatch> | ((batch: SplitBatch) => Partial<SplitBatch>)) {
    useBatchesStore.setState(state => {
        const entry = state.channels[channelId];
        if (entry?.batch.id !== id) return state;

        const patch = typeof update === "function" ? update(entry.batch) : update;
        return { channels: { ...state.channels, [channelId]: { ...entry, batch: { ...entry.batch, ...patch } } } };
    });
}

function removeBatch(channelId: string, id: number) {
    useBatchesStore.setState(state => {
        if (state.channels[channelId]?.batch.id !== id) return state;

        const { [channelId]: _, ...channels } = state.channels;
        return { channels };
    });
}

export function clearBatches() {
    useBatchesStore.setState(() => ({ channels: {} }));
}

interface Transition {
    during: Phase;
    // Where to land if the task throws, so the buttons are never left disabled
    fallback: Phase;
    failure: string;
}

async function runExclusive(channelId: string, id: number, { during, fallback, failure }: Transition, task: () => Promise<Phase>) {
    updateBatch(channelId, id, { phase: during });

    let next = fallback;
    try {
        next = await task();
    } catch (e) {
        logger.error(failure, e);
        showToast({ text: failure, variant: "critical" });
    } finally {
        updateBatch(channelId, id, { phase: next });
    }
}

async function sendParts(channelId: string, id: number, chunks: string[], message: MessageObject, firstOptions: SendMessageOptions) {
    const restOptions: SendMessageOptions = {
        ...firstOptions,
        messageReference: undefined,
        stickerIds: undefined,
        attachmentsToUpload: undefined
    };

    for (let i = 0; i < chunks.length; i++) {
        try {
            if (i > 0) await sleep(Math.round(settings.store.sendDelay));

            const res: SendResponse | undefined = await MessageActions.sendMessage(
                channelId,
                { ...message, content: chunks[i] },
                void 0,
                i === 0 ? firstOptions : restOptions
            );

            const messageId = res?.body?.id;
            if (messageId) updateBatch(channelId, id, b => ({ sentMessageIds: [...b.sentMessageIds, messageId] }));
            else logger.warn(`Part ${i + 1} was sent but no message ID was returned, it can't be undone`);
        } catch (e) {
            logger.error(`Failed to send part ${i + 1}/${chunks.length}`, e);
            return i;
        }
    }

    return chunks.length;
}

async function sendBatch(channelId: string, id: number, { chunks, message }: SplitBatchInput, firstOptions: SendMessageOptions) {
    await runExclusive(
        channelId,
        id,
        { during: "sending", fallback: "sent", failure: "Failed to send split message" },
        async () => {
            const sent = await sendParts(channelId, id, chunks, message, firstOptions);
            if (sent === chunks.length) return "sent";

            showToast({ text: `Failed to send part ${sent + 1} of ${chunks.length}. The remaining text was put back in the chat box`, variant: "critical" });
            insertTextIntoChatInputBox(chunks.slice(sent).join("\n"));

            if (sent) updateBatch(channelId, id, { chunks: chunks.slice(0, sent) });
            else removeBatch(channelId, id);

            return "sent";
        }
    );
}

export function startBatch(channelId: string, batch: SplitBatchInput, firstOptions: SendMessageOptions) {
    const id = nextBatchId++;
    const previousTail = useBatchesStore.getState().channels[channelId]?.tail ?? Promise.resolve();

    const tail = previousTail
        .then(() => sendBatch(channelId, id, batch, firstOptions))
        .catch(e => logger.error("Split send queue failed", e));

    useBatchesStore.setState(state => ({
        channels: {
            ...state.channels,
            [channelId]: { batch: { ...batch, id, phase: "sending", sentMessageIds: [] }, tail }
        }
    }));
}

export async function undoBatch(channelId: string, id: number) {
    if (getBatch(channelId, id)?.phase !== "sent") return;

    await runExclusive(
        channelId,
        id,
        { during: "undoing", fallback: "sent", failure: "Failed to delete some parts. Press Undo again to retry" },
        async () => {
            for (let first = true; ; first = false) {
                const messageId = getBatch(channelId, id)?.sentMessageIds[0];
                if (!messageId) return "undone";

                if (!first) await sleep(UNDO_DELETE_DELAY);

                try {
                    await MessageActions.deleteMessage(channelId, messageId);
                } catch (e) {
                    if ((e as RestError)?.status !== 404) throw e;
                }

                updateBatch(channelId, id, b => ({ sentMessageIds: b.sentMessageIds.slice(1) }));
            }
        }
    );
}

export async function redoBatch(channelId: string, id: number) {
    const batch = getBatch(channelId, id);
    if (batch?.phase !== "undone") return;

    const { chunks, message, originalOptions } = batch;

    await runExclusive(
        channelId,
        id,
        { during: "redoing", fallback: "undone", failure: "Failed to re-send split message" },
        async () => {
            updateBatch(channelId, id, { sentMessageIds: [] });
            const sent = await sendParts(channelId, id, chunks, message, originalOptions);

            if (sent < chunks.length) {
                showToast({ text: `Failed to re-send part ${sent + 1} of ${chunks.length}`, variant: "critical" });
            }

            return sent ? "sent" : "undone";
        }
    );
}

export function dismissBatch(channelId: string, id: number) {
    const batch = getBatch(channelId, id);
    if (batch && !isBusy(batch.phase)) removeBatch(channelId, id);
}
