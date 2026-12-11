/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import ErrorBoundary from "@components/ErrorBoundary";
import { Paragraph } from "@components/Paragraph";
import { insertTextIntoChatInputBox } from "@utils/discord";
import { IconComponent } from "@utils/types";
import { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal, ReactDOM, useEffect, useLayoutEffect, useRef, useState } from "@webpack/common";
import { ReactNode, RefObject } from "react";

import { dismissBatch, isBusy, redoBatch, SplitBatch, undoBatch, useBatch } from "./batches";

const CONFIRM_TIMEOUT = 4000;
const DANGER_COLOR = "var(--status-danger)";

interface PasteChoiceModalProps {
    modalProps: RenderModalProps;
    text: string;
    parts: number;
    onConvertToFile(): void;
}

function PasteChoiceModal({ modalProps, text, parts, onConvertToFile }: PasteChoiceModalProps) {
    return (
        <Modal
            {...modalProps}
            title="Long Text Pasted"
            actions={[
                {
                    text: "Convert to message.txt",
                    variant: "secondary",
                    onClick() {
                        modalProps.onClose();
                        onConvertToFile();
                    }
                },
                {
                    text: "Paste as Raw Text",
                    variant: "primary",
                    onClick() {
                        modalProps.onClose();
                        insertTextIntoChatInputBox(text);
                    }
                }
            ]}
        >
            <Paragraph>
                You pasted {text.length.toLocaleString()} characters (~{parts} messages). How would you like to handle this?
            </Paragraph>
        </Modal>
    );
}

export function openPasteChoiceModal(props: Omit<PasteChoiceModalProps, "modalProps">) {
    openModal(modalProps => (
        <ErrorBoundary>
            <PasteChoiceModal modalProps={modalProps} {...props} />
        </ErrorBoundary>
    ));
}

const makeIcon = (path: string): IconComponent => ({ height = 20, width = 20, className, color = "currentColor" }) => (
    <svg width={width} height={height} className={className} viewBox="0 0 24 24">
        <path fill={color} d={path} />
    </svg>
);

export const UndoIcon = makeIcon("M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z");
const RedoIcon = makeIcon("M18.4 10.6C16.55 8.99 14.15 8 11.5 8c-4.65 0-8.58 3.03-9.96 7.22L3.9 16c1.05-3.19 4.05-5.5 7.6-5.5 1.95 0 3.73.72 5.12 1.88L13 16h9V7l-3.6 3.6z");
const ConfirmIcon = makeIcon("M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z");
const ConfirmAllIcon = makeIcon("M18 7l-1.41-1.41-6.34 6.34 1.41 1.41L18 7zm4.24-1.41L11.66 16.17 7.48 12l-1.41 1.41L11.66 19l12-12-1.42-1.41zM.41 13.41L6 19l1.41-1.41L1.83 12 .41 13.41z");

interface ActionButtonProps {
    tooltip: string | undefined;
    disabled: boolean;
    onClick(): void;
    children: ReactNode;
}

function ActionButton({ tooltip, disabled, onClick, children }: ActionButtonProps) {
    return (
        <ChatBarButton
            // Discord's Tooltip renders nothing for a nullish text, but ChatBarButton types it as required
            tooltip={tooltip as string}
            onClick={() => !disabled && onClick()}
            buttonProps={{
                "aria-disabled": disabled,
                style: disabled ? { opacity: 0.4, cursor: "not-allowed" } : undefined
            }}
        >
            {children}
        </ChatBarButton>
    );
}

// Rendered into document.body because the chat bar clips anything above its top edge
function ConfirmPill({ anchorRef }: { anchorRef: RefObject<HTMLDivElement | null>; }) {
    const [rect, setRect] = useState<DOMRect | null>(null);

    useLayoutEffect(() => {
        const update = () => setRect(anchorRef.current?.getBoundingClientRect() ?? null);

        update();
        window.addEventListener("resize", update);
        window.addEventListener("scroll", update, true);
        return () => {
            window.removeEventListener("resize", update);
            window.removeEventListener("scroll", update, true);
        };
    }, [anchorRef]);

    if (!rect) return null;

    return ReactDOM.createPortal(
        <div
            role="status"
            style={{
                position: "fixed",
                left: rect.left + rect.width / 2,
                top: rect.top - 8,
                transform: "translate(-50%, -100%)",
                padding: "2px 8px",
                borderRadius: 999,
                background: DANGER_COLOR,
                color: "#fff",
                fontSize: 12,
                fontWeight: 600,
                whiteSpace: "nowrap",
                pointerEvents: "none",
                zIndex: 10000
            }}
        >
            Are you sure?
        </div>,
        document.body
    );
}

function ConfirmButton({ channelId, batch }: { channelId: string; batch: SplitBatch; }) {
    const wrapperRef = useRef<HTMLDivElement>(null);
    const [armed, setArmed] = useState(false);

    useEffect(() => {
        if (!armed) return;

        const timer = setTimeout(() => setArmed(false), CONFIRM_TIMEOUT);
        return () => clearTimeout(timer);
    }, [armed]);

    useEffect(() => {
        setArmed(false);
    }, [batch.phase]);

    return (
        <div ref={wrapperRef} style={{ display: "flex" }}>
            {armed && <ConfirmPill anchorRef={wrapperRef} />}
            <ActionButton
                tooltip={armed ? undefined : "Confirm & dismiss"}
                disabled={isBusy(batch.phase)}
                onClick={() => armed ? dismissBatch(channelId, batch.id) : setArmed(true)}
            >
                {armed ? <ConfirmAllIcon color={DANGER_COLOR} /> : <ConfirmIcon />}
            </ActionButton>
        </div>
    );
}

export const SplitBatchButtons: ChatBarButtonFactory = ({ channel, isAnyChat }) => {
    const batch = useBatch(channel.id);
    if (!isAnyChat || !batch) return null;

    const count = batch.chunks.length;
    const label = `${count} message${count === 1 ? "" : "s"}`;
    const busy = isBusy(batch.phase);
    const canUndo = batch.phase === "sending" || batch.phase === "sent" || batch.phase === "undoing";

    return (
        <>
            {canUndo ? (
                <ActionButton tooltip={`Undo split send (${label})`} disabled={busy} onClick={() => undoBatch(channel.id, batch.id)}>
                    <UndoIcon />
                </ActionButton>
            ) : (
                <ActionButton tooltip={`Redo split send (${label})`} disabled={busy} onClick={() => redoBatch(channel.id, batch.id)}>
                    <RedoIcon />
                </ActionButton>
            )}
            <ConfirmButton key={batch.id} channelId={channel.id} batch={batch} />
        </>
    );
};
