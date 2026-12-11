/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarProps } from "@api/ChatButtons";
import { MessageObject, SendMessageOptions, SendMessageProps } from "@api/MessageEvents";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Channel } from "@vencord/discord-types";
import { ComponentDispatch, DraftType, FluxDispatcher, UploadAttachmentStore, UploadManager, UserStore } from "@webpack/common";

import { clearBatches, startBatch } from "./batches";
import { settings } from "./settings";
import { splitMessage } from "./split";
import { openPasteChoiceModal, SplitBatchButtons, UndoIcon } from "./ui";

const logger = new Logger("SplitLargeMessages");

interface PasteProps {
    channel: Channel;
    type?: ChatBarProps["type"];
    canPasteFiles?: boolean;
    promptToUpload?(files: File[], channel: Channel, draftType: number, options: { requireConfirm: boolean; origin: string; }): void;
    uploadPromptCharacterCount?: number;
    maxCharacterCount?: number;
}

function getMaxLength() {
    return UserStore.getCurrentUser()?.premiumType === 2 ? 4000 : 2000;
}

// Discord only does this after a successful send, which we cancel
function clearComposer(channelId: string, draftType: number, { uploads, reply }: { uploads: boolean; reply: boolean; }) {
    ComponentDispatch.dispatchToLastSubscribed("CLEAR_TEXT");
    if (uploads) UploadManager.clearAll(channelId, draftType);
    if (reply) FluxDispatcher.dispatch({ type: "DELETE_PENDING_REPLY", channelId });
}

export default definePlugin({
    name: "SplitLargeMessages",
    description: "Automatically splits messages exceeding Discord's character limit and sends them sequentially.",
    authors: [{ name: "thepenguinmafia", id: 958738598851670019n }],
    settings,

    patches: [
        {
            // The send validator blocks content over 2000/4000 chars. Let regular chat inputs through so onBeforeMessageSend can split it
            find: "userCanUsePremiumMessageLength",
            replacement: {
                match: /(?<=type:(\i),content:(\i),.+?userCanUsePremiumMessageLength:\i.+?if\()\2\.length>\i(?=\)\{if\()/,
                replace: "$&&&!$self.canBypassLimit($1)"
            }
        },
        {
            // Discord turns pasted text above uploadPromptCharacterCount into message.txt. Ask the user first
            find: "convertedStringToFile",
            replacement: {
                match: /handlePaste=(\i)=>\{(?=let \i,\i=\1\.target\?\.ownerDocument)/,
                replace: "$&if($self.interceptLongPaste($1,this.props))return!0;"
            }
        }
    ],

    canBypassLimit(type?: ChatBarProps["type"]) {
        return !!type?.submit?.clearOnSubmit && type.upsellLongMessages != null;
    },

    // Mirrors the conditions under which Discord's own paste handler would create message.txt
    interceptLongPaste(event: ClipboardEvent, props: PasteProps) {
        try {
            const { channel, type, canPasteFiles, promptToUpload } = props;
            if (!promptToUpload || !type?.uploadLongMessages) return false;
            if (channel.isPrivate() ? channel.isManaged() : !canPasteFiles) return false;

            const data = event.clipboardData;
            if (!data || [...data.items].some(item => item.kind === "file")) return false;

            const text = data.getData("text/plain");
            const threshold = props.uploadPromptCharacterCount ?? props.maxCharacterCount;
            if (threshold == null || text.length <= threshold) return false;

            event.preventDefault();
            event.stopPropagation();

            openPasteChoiceModal({
                text,
                parts: splitMessage(text, getMaxLength()).length,
                onConvertToFile: () => promptToUpload(
                    [new File([text], "message.txt", { type: "text/plain" })],
                    channel,
                    type.drafts.type,
                    { requireConfirm: true, origin: "clipboard" }
                )
            });

            return true;
        } catch (e) {
            logger.error("Failed to handle long paste", e);
            return false;
        }
    },

    onBeforeMessageSend(channelId: string, message: MessageObject, options: SendMessageOptions, props: SendMessageProps) {
        const limit = getMaxLength();
        if (message.content.length <= limit) return;

        const chunks = splitMessage(message.content, limit);
        if (!chunks.length) return;

        const type: ChatBarProps["type"] | undefined = props.type;
        const draftType = type?.drafts?.type ?? DraftType.ChannelMessage;
        const uploads = UploadAttachmentStore.getUploads(channelId, draftType);

        const firstOptions: SendMessageOptions = {
            ...options,
            attachmentsToUpload: [...(options.attachmentsToUpload ?? []), ...uploads]
        };

        clearComposer(channelId, draftType, { uploads: uploads.length > 0, reply: !!options.messageReference });

        startBatch(channelId, {
            chunks,
            message: { ...message },
            originalOptions: { ...options, attachmentsToUpload: undefined }
        }, firstOptions);

        return { cancel: true };
    },

    chatBarButton: {
        icon: UndoIcon,
        render: SplitBatchButtons
    },

    stop: clearBatches
});
