# Accessibility

Cascade should be usable by everyone, also with a keyboard alone, with a screen reader, with large text or with reduced motion. We aim for [WCAG 2.2](https://www.w3.org/TR/WCAG22/), level AA, on the web and in the desktop app. We are not there everywhere yet, and this page says where not.

## What works today

- **Light and dark** follow your system, or your choice in the settings.
- **Reduced motion** in your system is respected: movement is left out, and what it told you is still there.
- **Speaking and listening:** you can dictate instead of typing (web on a computer, desktop app, terminal), and have answers read aloud with your device's own voices (web, desktop app).
- **Keyboard:** shortcuts are listed in the [docs](https://cascadeai.in/docs/keyboard-shortcuts).
- **The front page's tables and the spending chart** have text for screen readers.

## How we know

On 26 December 2026 we checked the front page, the docs and the empty chat page of the web app with [axe](https://github.com/dequelabs/axe-core) 4.14, in light and dark, and the front page and the chat at the width of a phone too, against the rules for WCAG 2.0 to 2.2, A and AA. The front page passed all of them. What failed elsewhere is listed below.

An automatic check finds only a part of all barriers. **Nobody has tested Cascade thoroughly with a screen reader yet**, and the desktop app, the settings and a chat with a run going on have not been checked in this way.

## Known barriers

- **Faint labels:** in the chat's sidebar, "Projects", "Recents" and "No chats yet" are too low in contrast (2.9:1 in light, 4.2:1 in dark, where 4.5:1 is needed). In the light docs, the headings of the sidebar and the "Ctrl K" hint are just below it (4.1 to 4.4:1).
- **Names of buttons:** "Search the docs", "Account" and "Options" have a name for assistive software that differs from the text they show. That gets in the way of voice control.
- **The terminal app** redraws parts of the screen while a run works, which screen readers don't handle well. `cascade run "<your request>"` answers one request and ends, without the full-screen interface.
- **Dictation** isn't there on phones and tablets. Use the microphone of your keyboard.

## Tell us about a barrier

Please [open an issue](https://github.com/Varun-SV/Cascade-AI/issues/new/choose) and say:

- where it is (web, desktop app, terminal, docs) and what you wanted to do,
- what got in the way,
- which browser, system and assistive technology you use.

You don't have to say anything about yourself in public: if you'd rather not, [start a discussion](https://github.com/Varun-SV/Cascade-AI/discussions) that only asks for a private channel, and we will give you one. Barriers count as bugs. This is a small project, so we can't promise a date, but we will answer.

## For contributors

- Everything that can be clicked can be reached and used with the keyboard, and shows where the focus is.
- Every field has a label, and every button a name that contains the text it shows.
- Text has a contrast of at least 4.5:1, in light and in dark. Colour is never the only sign.
- What changes by itself, such as progress or an error, is announced (`role="status"`, `role="alert"`).
- Movement stops with `prefers-reduced-motion`.
