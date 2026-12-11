/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { OptionType } from "@utils/types";

export const settings = definePluginSettings({
    sendDelay: {
        type: OptionType.SLIDER,
        description: "Delay between each sent part, in milliseconds. Lower is faster but risks rate limits or captchas",
        markers: [100, 250, 500, 750, 1000, 1500, 2000],
        default: 500,
        stickToMarkers: false
    }
});
