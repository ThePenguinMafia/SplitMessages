/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const FENCE_CLOSE = "\n```";

function trackFence(text: string, open: string | null) {
    for (const [, lang, newline] of text.matchAll(/```([\w+#.-]{0,20})(\n)?/g)) {
        open = open === null ? "```" + (newline ? lang : "") : null;
    }
    return open;
}

function findCut(text: string, max: number) {
    for (const separator of ["\n", " "]) {
        const index = text.lastIndexOf(separator, max);
        if (index > 0) return { end: index, next: index + 1 };
    }

    let end = max;
    const code = text.charCodeAt(end - 1);
    if (end > 1 && code >= 0xD800 && code <= 0xDBFF) end--;
    return { end, next: end };
}

export function splitMessage(content: string, limit: number) {
    const chunks: string[] = [];
    let rest = content;
    let open: string | null = null;

    while (rest.length) {
        const prefix = open === null ? "" : open + "\n";

        const take = (budget: number) => {
            budget = Math.max(1, budget);
            if (rest.length <= budget) return { body: rest, next: rest.length };

            const { end, next } = findCut(rest, budget);
            return { body: rest.slice(0, end), next };
        };

        let { body, next } = take(limit - prefix.length);
        let endOpen = trackFence(body, open);

        if (endOpen !== null && prefix.length + body.length + FENCE_CLOSE.length > limit) {
            ({ body, next } = take(limit - prefix.length - FENCE_CLOSE.length));
            endOpen = trackFence(body, open);
        }

        if (body.trim()) chunks.push(prefix + body + (endOpen === null ? "" : FENCE_CLOSE));

        rest = rest.slice(next);
        open = endOpen;
    }

    return chunks;
}
