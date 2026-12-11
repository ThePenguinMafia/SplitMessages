# SplitMessages

A Vencord plugin that splits messages over Discord's character limit into several messages and sends them in order. When you paste a long text, it asks whether to paste it as raw text or convert it to `message.txt`. After a split send, chat bar buttons let you undo, redo or confirm the batch.

## Install

You need a Vencord source checkout (see the [Vencord docs](https://docs.vencord.dev/installing/))

1. Copy this folder into `src/userplugins/splitLargeMessages` inside your Vencord checkout
2. Run `pnpm build` and inject Vencord as usual
3. Enable `SplitLargeMessages` in Settings > Plugins

The delay between split messages can be changed in the plugin settings

<img width="5240" height="2944" alt="SplitMessages Thumbnail" src="https://github.com/user-attachments/assets/b5f71af4-4bf9-4ba6-b00d-da7b17d5d995" />
